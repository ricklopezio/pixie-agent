import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {Pool} from 'pg';
import {migratePostgres} from '../../scripts/migrate-postgres.mjs';

// Runs pg_dump/pg_restore from the matching Postgres service image. No production
// endpoints, disk dumps, or customer credentials are used by this acceptance test.
test('execution backup restores snapshots, deduplication, holds, and reconciliation history', {
  skip: !process.env.PIXIE_TEST_DATABASE_URL || !process.env.PIXIE_TEST_POSTGRES_CONTAINER
}, async () => {
  const url=new URL(process.env.PIXIE_TEST_DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  assert.equal(url.pathname,'/pixie_test');
  const container=process.env.PIXIE_TEST_POSTGRES_CONTAINER;
  assert.match(container,/^[a-zA-Z0-9_-]+$/);
  const id=randomUUID().replaceAll('-','');
  const tenant=`restore-${id}`;
  const restoredName=`pixie_restore_${id}`;
  const source=new Pool({connectionString:url.toString()});
  let restored;
  let created=false;
  const command=(program,args,input)=>execFileSync('docker',['exec',...(input?['-i']:[]),container,program,...args],{
    ...(input?{input}:{}),maxBuffer:64*1024*1024,stdio:['pipe','pipe','pipe']
  });
  try {
    await migratePostgres(source);
    // Fail rather than claiming anyone else's pending acceptance work.
    assert.equal((await source.query("SELECT count(*)::int n FROM pixie_execution.jobs WHERE state IN ('queued','running','verifying')")).rows[0].n,0,'test requires an idle acceptance database');
    await source.query('INSERT INTO pixie_execution.accounts VALUES ($1,$2,false),($1,$3,false)',[tenant,'held','reviewed']);
    const request={tenant_id:tenant,account_id:'held',caller_id:'fixture-client',automation_id:'fixture-operation',revision:1,
      idempotency_key:'completed',request_hash:'fixture-hash',effect:'read',input:{record:'fixture-only'},
      definition:{effect:'read',fixture:true},selection:{engine:'scripted'}};
    const submit=async body=>(await source.query('SELECT * FROM pixie_execution.submit($1)',[JSON.stringify(body)])).rows[0].job;
    const claim=async ()=>(await source.query("SELECT * FROM pixie_execution.claim('restore-fixture',60)")).rows[0];
    const completed=await submit(request);
    const active=await claim();
    assert.equal(active.id,completed.id);
    await source.query('SELECT pixie_execution.begin_verification($1,$2)',[active.id,active.lease_token]);
    await source.query("SELECT pixie_execution.finish($1,$2,'completed',$3,NULL)",[active.id,active.lease_token,JSON.stringify({data:{record:'fixture-only'}})]);
    const uncertain=await submit({...request,idempotency_key:'uncertain',effect:'write',definition:{effect:'write',fixture:true}});
    await claim();
    await source.query("UPDATE pixie_execution.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[uncertain.id]);
    await source.query('SELECT pixie_execution.recover_expired()');
    const queued=await submit({...request,idempotency_key:'queued'});
    const reviewed=await submit({...request,account_id:'reviewed',idempotency_key:'reviewed',effect:'write',definition:{effect:'write',fixture:true}});
    const reviewing=await claim();
    assert.equal(reviewing.id,reviewed.id);
    await source.query("SELECT pixie_execution.finish($1,$2,'needs_review',NULL,'{\"outcome\":\"unknown\"}')",[reviewed.id,reviewing.lease_token]);
    await source.query("SELECT pixie_execution.reconcile($1,$2,'fixture-operator','not_applied','fixture: browser stopped','fixture: record unchanged')",[tenant,reviewed.id]);
    const dump=command('pg_dump',['-U','postgres','-d','pixie_test','--schema=pixie_execution','--format=custom']);
    command('createdb',['-U','postgres',restoredName]);created=true;
    command('pg_restore',['-U','postgres','--dbname',restoredName,'--exit-on-error','--no-owner'],dump);
    const restoredUrl=new URL(url);restoredUrl.pathname=`/${restoredName}`;
    restored=new Pool({connectionString:restoredUrl.toString()});
    assert.deepEqual(await migratePostgres(restored),[]);
    for (const table of ['accounts','jobs']) {
      const query=`SELECT * FROM pixie_execution.${table} WHERE tenant_id=$1 ORDER BY ${table==='jobs'?'id':'account_id'}`;
      assert.deepEqual((await restored.query(query,[tenant])).rows,(await source.query(query,[tenant])).rows);
    }
    for (const table of ['events','reconciliations']) {
      const query=`SELECT e.* FROM pixie_execution.${table} e JOIN pixie_execution.jobs j ON j.id=e.job_id WHERE j.tenant_id=$1 ORDER BY e.job_id${table==='events'?',e.id':''}`;
      assert.deepEqual((await restored.query(query,[tenant])).rows,(await source.query(query,[tenant])).rows);
    }
    const duplicate=(await restored.query('SELECT * FROM pixie_execution.submit($1)',[JSON.stringify(request)])).rows[0];
    assert.equal(duplicate.reused,true);assert.equal(duplicate.job.id,completed.id);
    assert.equal((await restored.query("SELECT * FROM pixie_execution.claim('after-restore',60)")).rows.length,0,'held queued job cannot run after restore');
    assert.equal((await restored.query('SELECT state FROM pixie_execution.jobs WHERE id=$1',[queued.id])).rows[0].state,'queued');
    assert.equal((await restored.query("SELECT has_schema_privilege('public','pixie_execution','USAGE') AS allowed")).rows[0].allowed,false);
  } finally {
    if(restored) await restored.end();
    if(created) command('dropdb',['-U','postgres',restoredName]);
    for(const table of ['events','reconciliations']) await source.query(`DELETE FROM pixie_execution.${table} WHERE job_id IN (SELECT id FROM pixie_execution.jobs WHERE tenant_id=$1)`,[tenant]);
    await source.query('DELETE FROM pixie_execution.jobs WHERE tenant_id=$1',[tenant]);
    await source.query('DELETE FROM pixie_execution.accounts WHERE tenant_id=$1',[tenant]);
    await source.end();
  }
});
