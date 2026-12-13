import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Routines} from '../src/routines.js';
import {listOperations,startRun} from '../src/operations.js';
import {testApp} from './helpers.js';

test('archived routines cannot run and routine account scope constrains invocation',async()=>{
  const built=await testApp();
  const owner={tenantId:'tenant_demo',keyId:'routine-owner',name:'Owner',role:'owner' as const};
  const routines=new Routines(built.db);
  try {
    const account=(built.db.prepare('SELECT id FROM accounts WHERE tenant_id=? LIMIT 1').get(owner.tenantId) as {id:string}).id;
    const other='acct-routine-other';
    built.db.prepare('INSERT INTO accounts(id,tenant_id,name,portal_origin,provider,created_at) VALUES (?,?,?,?,?,?)').run(other,owner.tenantId,'Other','https://example.com','local',new Date().toISOString());
    const draft=routines.create(owner,{name:'Scoped review',startUrl:'https://example.com/',accountIds:[account],confirmed:true});
    const definition=(built.db.prepare('SELECT definition FROM automations WHERE id=?').get(draft.id) as {definition:string}).definition;
    built.db.prepare("UPDATE automations SET state='published' WHERE id=?").run(draft.id);
    built.db.prepare("INSERT INTO revisions(automation_id,revision,checksum,definition,published_at,published_by) VALUES (?,1,'scope-check',?,?,?)").run(draft.id,definition,new Date().toISOString(),owner.keyId);
    const ctx={runs:built.runs,publicBaseUrl:'http://gateway.test',studioBaseUrl:'http://gateway.test'};
    const denied=await startRun(ctx,owner,{automationId:draft.id,revision:1,accountId:other,input:{}});
    assert.equal(denied.status,403);
    const current=routines.get(owner,draft.id);
    routines.archive(owner,draft.id,{expectedVersion:current.version,archived:true,confirmed:true});
    assert.equal(listOperations(built.db,owner.tenantId).some(row=>row.id===draft.id),false);
    const archived=await startRun(ctx,owner,{automationId:draft.id,revision:1,accountId:account,input:{}});
    assert.equal(archived.status,410);
    assert.equal(built.runner.commands.length,0);
    assert.ok(built.db.prepare('SELECT 1 FROM revisions WHERE automation_id=?').get(draft.id));
  } finally {await built.shutdown();built.db.close();}
});
