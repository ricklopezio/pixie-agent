import assert from 'node:assert/strict';
import {test} from 'node:test';
import {testApp, call, publishEligibility, TOKENS} from './helpers.js';
import {RunManager} from '../src/runs.js';

test('auth resume preserves job and revision, rejects duplicates and other tenants, survives process replacement', async () => {
 const built = await testApp({delayMs:30});
 try {
  const {id} = await publishEligibility(built.app, built.runs);
  const original = built.runner.start.bind(built.runner);
  let login=true;
  built.runner.start=(command,event) => {
   if (!login) return original(command,event);
   return {finished: Promise.resolve({type:'finished',outcome:'auth_required',reason:'login',elapsedMs:0,modelCalls:0,actions:0}),cancel(){}};
  };
  const started=await call(built.app,TOKENS.client,'POST',`/v1/automations/${id}/runs`,{revision:1,accountId:'acct_demo',input:{memberId:'DEMO-1001'}});
  const runId=started.json.id!;
  assert.equal((await built.runs.waitForTerminal(runId)).state,'awaiting_auth');
  await new Promise(r=>setTimeout(r,5));
  const denied=await call(built.app,TOKENS.otherTenantClient,'POST',`/v1/automations/${id}/runs/${runId}/resume`);
  assert.equal(denied.status,404);
  login=false;
  // A newly constructed manager has no in-memory definitions; the durable snapshot supplies it.
  const replacement=new RunManager({db:built.db,runner:built.runner,evidenceRoot:'/tmp/pixie-resume-test',selectEngine:()=>{throw new Error('must use original engine');}});
  assert.equal(replacement.resume(runId,'tenant_other').status,404);
  assert.equal(replacement.resume(runId,'tenant_demo').status,202);
  assert.equal(replacement.resume(runId,'tenant_demo').status,409);
  const final=await replacement.waitForTerminal(runId);
  assert.equal(final.id,runId); assert.equal(final.revision,1); assert.equal(final.state,'completed');
  assert.equal(replacement.events(runId).filter(e=>e.event.type==='resumed').length,1);
 } finally {await built.shutdown();built.db.close();}
});
test('resume refuses to replay write workflows', async()=>{
 const built=await testApp();
 try {
  const {id}=await publishEligibility(built.app,built.runs);
  const started=await call(built.app,TOKENS.client,'POST',`/v1/automations/${id}/runs`,{revision:1,accountId:'acct_demo',input:{memberId:'DEMO-LOGIN'}});
  const runId=started.json.id!; await built.runs.waitForTerminal(runId); await new Promise(r=>setTimeout(r,5));
  const row=built.db.prepare('SELECT definition FROM run_snapshots WHERE run_id = ?').get(runId) as {definition:string};
  const def=JSON.parse(row.definition);def.effect='write';
  built.db.prepare('UPDATE run_snapshots SET definition = ? WHERE run_id = ?').run(JSON.stringify(def),runId);
  const response=await call(built.app,TOKENS.developer,'POST',`/studio/runs/${runId}/resume`);
  assert.equal(response.status,409); assert.match(String(response.json.error),/write workflows/);
 } finally {await built.shutdown();built.db.close();}
});
