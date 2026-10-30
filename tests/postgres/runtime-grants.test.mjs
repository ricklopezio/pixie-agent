import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {Pool} from 'pg';
import {migrationBundle} from '../../scripts/postgres-migration-bundle.mjs';
import {runtimeGrants} from '../../scripts/postgres-runtime-grants.mjs';

test('dedicated runtime role executes jobs but cannot change schema, ledger, or delete audit evidence', {skip:!process.env.PIXIE_TEST_DATABASE_URL}, async()=>{
 const url=new URL(process.env.PIXIE_TEST_DATABASE_URL);
 assert.ok(['localhost','127.0.0.1'].includes(url.hostname) && url.pathname==='/pixie_test');
 const admin=new Pool({connectionString:url.href});
 const name=`pixie_role_${randomBytes(8).toString('hex')}`;
 let owner, worker;
 try {
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`CREATE ROLE ${name} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
  url.pathname=`/${name}`;owner=new Pool({connectionString:url.href});
  await owner.query(await migrationBundle());
  await owner.query(runtimeGrants(name));
  await owner.query(runtimeGrants(name));
  worker=new Pool({connectionString:url.href,options:`-c role=${name}`});
  await worker.query("INSERT INTO pixie_execution.accounts(tenant_id,account_id) VALUES ('fixture','fixture')");
  const request={tenant_id:'fixture',account_id:'fixture',caller_id:'fixture',automation_id:'fixture',revision:1,
    request_hash:'fixture',effect:'read',input:{},definition:{},selection:{}};
  const {rows:[submitted]}=await worker.query('SELECT * FROM pixie_execution.submit($1::jsonb)',[JSON.stringify(request)]);
  const {rows:[job]}=await worker.query("SELECT * FROM pixie_execution.claim('fixture',60)");
  assert.equal(job.id,submitted.job.id);
  assert.equal((await worker.query('SELECT pixie_execution.heartbeat($1,$2,60) AS ok',[job.id,job.lease_token])).rows[0].ok,true);
  await worker.query("SELECT pixie_execution.append_event($1,$2,'{\"type\":\"fixture\"}')",[job.id,job.lease_token]);
  await worker.query('SELECT pixie_execution.begin_verification($1,$2)',[job.id,job.lease_token]);
  assert.equal((await worker.query("SELECT pixie_execution.finish($1,$2,'completed','{}',NULL) AS ok",[job.id,job.lease_token])).rows[0].ok,true);
  assert.ok((await worker.query('SELECT * FROM pixie_execution.events')).rows.length>=4);
  for(const sql of [
    'DELETE FROM pixie_execution.jobs', 'DELETE FROM pixie_execution.events',
    "UPDATE pixie_execution.events SET event='{}'", 'DELETE FROM pixie_execution.reconciliations',
    "UPDATE pixie_execution.reconciliations SET actor_id='changed'", 'SELECT * FROM pixie_execution.schema_migrations',
    'DROP TABLE pixie_execution.jobs', 'CREATE TABLE pixie_execution.bad(id int)', 'TRUNCATE pixie_execution.events'
  ]) await assert.rejects(worker.query(sql),error=>['42501'].includes(error.code),sql);
  assert.throws(()=>runtimeGrants('bad; DROP ROLE x'),/identifier/);
 } finally {
  await worker?.end();await owner?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.query(`DROP ROLE IF EXISTS ${name}`);
  await admin.end();
 }
});
