import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { publicWorkflow } from "../src/agent-activity.js";
import { paymentDefinition } from "../src/pge-payment-definition.js";
import { PgeDemo } from "../src/pge-demo.js";
import { TOKENS,testApp,call } from "./helpers.js";
test("typed workflow catalog omits runtime capabilities",()=>{
 const token="this-browser-capability-must-not-appear";
 const workflow=publicWorkflow(paymentDefinition("https://pixie.example",randomUUID(),token,2));
 assert.equal(JSON.stringify(workflow).includes(token),false);assert.equal("startUrl" in workflow,false);
 assert.equal(workflow.inputSchema.properties.receipt.type,"string");assert.equal(workflow.checkpoints[0]!.id,"submit-payment");
});
test("Activity and catalog counts use actual tenant-scoped persisted runs",async()=>{
 const b=await testApp();const service=new PgeDemo({db:b.db,baseUrl:"https://pixie.example",evidenceRoot:"/tmp",tracing:{configured:true,start:()=>undefined,flush:async()=>undefined}});
 try{
  const mine=randomUUID(),other=randomUUID();
  for(const [id,tenant,account] of [[mine,"tenant_demo","acct_demo"],[other,"tenant_other","acct_other"]]){
   b.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,created_at) VALUES (?,?,?,'unpaid','completed',?)").run(id!,tenant!,account!,new Date().toISOString());
   b.db.prepare("INSERT INTO pge_partner_events VALUES (?,?,?)").run(id!,new Date().toISOString(),JSON.stringify({type:"verification",accepted:true}));
  }
  const activity=await call(b.app,TOKENS.client,"GET","/v1/personal/activity");assert.equal(activity.status,200);assert.equal(activity.json.events.length,1);assert.equal(activity.json.events[0].runId,mine);
  const foreign=await call(b.app,TOKENS.otherTenantClient,"GET","/v1/personal/activity");assert.equal(foreign.json.events[0].runId,other);
  const catalog=await call(b.app,TOKENS.client,"GET","/v1/personal/automations");assert.equal(catalog.json.automations.length,4);assert.equal(catalog.json.automations[0].runCount,1);
  const principal={keyId:"test",tenantId:"tenant_demo",role:"client" as const,name:"Client"};assert.equal(service.get(principal,other),null);assert.equal(service.get(principal,mine)!.definitionSource,"reference_contract_not_historical_snapshot");
 }finally{await service.close();await b.shutdown();b.db.close();}
});
