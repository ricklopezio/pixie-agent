import test from "node:test";
import assert from "node:assert/strict";
import { MockPlaidProvider } from "../src/finance.js";
import { PersonalWorkspace } from "../src/personal-workspace.js";
import { PgeDemo } from "../src/pge-demo.js";
import { randomUUID } from "node:crypto";
import { TOKENS,testApp,call } from "./helpers.js";
test("workspace links are explicit, isolated and recurrence is durable and idempotent",async()=>{
 const b=await testApp({}, {transactionsProvider:new MockPlaidProvider()});
 try{
  const track=await call(b.app,TOKENS.client,"POST","/v1/finance/track",{accountId:"mock-checking",merchant:"PG&E",confirmed:true});const id=track.json.task.id;
  assert.equal((await call(b.app,TOKENS.otherTenantClient,"GET","/v1/personal/workspace")).json.items.length,0);
  assert.equal((await call(b.app,TOKENS.client,"POST",`/v1/personal/workspace/${id}/link`,{accountId:"acct_demo"})).status,403);
  assert.equal((await call(b.app,TOKENS.developer,"POST",`/v1/personal/workspace/${id}/link`,{accountId:"acct_other"})).status,409);
  assert.equal((await call(b.app,TOKENS.developer,"POST",`/v1/personal/workspace/${id}/link`,{accountId:"acct_demo"})).status,200);
  const result=await call(b.app,TOKENS.developer,"POST",`/v1/personal/workspace/${id}/recurring`,{confirmed:true,timezone:"America/Los_Angeles"});assert.equal(result.status,200);assert.equal(result.json.paymentAuthorized,false);
  const workspace=new PersonalWorkspace(b.db);const next=new Date(result.json.nextAt);workspace.tick(next);workspace.tick(next);
  assert.equal(b.db.prepare("SELECT count(*) AS n FROM personal_tasks").get()!.n,2);
  b.db.prepare("UPDATE personal_recurrences SET next_at='2030-12-31T20:00:00.000Z',timezone='Pacific/Auckland'").run();
  workspace.tick(new Date('2030-12-31T20:00:00.000Z'));
  assert.ok(b.db.prepare("SELECT 1 FROM personal_tasks WHERE period='2031-01'").get());
  const other=await call(b.app,TOKENS.client,"POST","/v1/finance/track",{accountId:"mock-checking",merchant:"Netflix",confirmed:true});
  assert.equal((await call(b.app,TOKENS.developer,"POST",`/v1/personal/workspace/${other.json.task.id}/link`,{accountId:"acct_demo"})).status,409);
  assert.equal((await call(b.app,TOKENS.developer,"POST",`/v1/personal/workspace/${id}/recurring`,{confirmed:true,timezone:"Invalid/Test"})).status,404);
 }finally{await b.shutdown();b.db.close();}
});
test("an unverified posted payment never appears completed, linked or unlinked",async()=>{
 const b=await testApp({}, {transactionsProvider:new MockPlaidProvider()});
 const principal={tenantId:"tenant_demo",keyId:"test",role:"owner" as const,name:"Owner"};
 const service=new PgeDemo({db:b.db,baseUrl:"https://pixie.example",evidenceRoot:"/tmp",tracing:{configured:true,start:()=>undefined,flush:async()=>undefined}});
 try{
  const id=randomUUID();b.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,result,created_at) VALUES (?,'tenant_demo','acct_demo','unpaid','completed',?,?)").run(id,JSON.stringify({verified:true,synthetic:true,facts:{"Amount due":"$192.18","Due date":"2026-12-20",Autopay:"Disabled","Payment status":"Not scheduled"}}),new Date().toISOString());
  const payment=service.payments.prepare(principal,id,20000);b.db.prepare("UPDATE pge_payment_intents SET state='paid' WHERE id=?").run(payment.id);
  const workspace=new PersonalWorkspace(b.db,service);assert.equal(workspace.list(principal).items[0]!.status,"needs_review");
  const task=await call(b.app,TOKENS.client,"POST","/v1/finance/track",{accountId:"mock-checking",merchant:"PG&E",confirmed:true});workspace.link(principal,task.json.task.id,{accountId:"acct_demo",reviewRunId:id,paymentId:payment.id});
  assert.equal(workspace.list(principal).items.find(item=>item.id===task.json.task.id)!.status,"needs_review");
 }finally{await service.close();await b.shutdown();b.db.close();}
});
