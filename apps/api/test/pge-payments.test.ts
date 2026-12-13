import type { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { validateDefinition } from "@gateway/definition";
import { PgeDemo } from "../src/pge-demo.js";
import { paymentDefinition, isSandboxPaymentDefinition, receiptText, PAYMENT_LABEL } from "../src/pge-payment-definition.js";
import { OpenAIRepair } from "../src/pge-repair.js";
import { testApp } from "./helpers.js";
import type { Principal } from "../src/auth.js";
import type { WorkerRunner } from "../src/worker.js";
const principal: Principal = {keyId: "owner-test", tenantId: "tenant_demo", role: "owner", name: "Owner"};
const tracing = {configured: true, start: () => undefined, flush: async () => undefined};
function seedReview(db: DatabaseSync, account = "acct_demo") {
  const id = randomUUID();
  db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,result,created_at) VALUES (?,'tenant_demo',?,'unpaid','completed',?,?)").run(id, account, JSON.stringify({verified: true, synthetic: true, facts: {"Amount due":"$192.18", "Due date":"2026-12-20", Autopay:"Disabled", "Payment status":"Not scheduled"}}), new Date().toISOString());
  return id;
}
function approve(service: PgeDemo, id: string, limitCents = 20000) { return service.payments.approve(principal, id, {amountCents: 19218, limitCents, funding: "Demo checking 0000", confirmed: true}); }
async function wait(service: PgeDemo, id: string) { for (let n=0;n<100;n++) { const run = service.get(principal,id) as {state: string; result: Record<string, unknown>}; if (run.state !== "running") return run; await new Promise(resolve=>setTimeout(resolve,5)); } throw new Error("Run did not finish"); }

test("only the exact reviewed simulator write contract passes the remote-worker gate", () => {
  const definition = paymentDefinition("https://pixie.example", randomUUID(), "a".repeat(43), 2);
  assert.equal(validateDefinition(definition).ok, true);
  assert.equal(isSandboxPaymentDefinition(definition), true);
  assert.equal(isSandboxPaymentDefinition({...definition, allowedOrigins: ["https://pge.com"]}), false);
  assert.equal(isSandboxPaymentDefinition({...definition, limits: {maxActions: 100, deadlineMs: 60000}}), false);
  assert.equal(isSandboxPaymentDefinition({...definition, startUrl: "https://pge.com/pay"}), false);
});

test("exact approval, expiry, scope, limits, revocation, and duplicate protection are enforced independently of the agent", async () => {
  const built = await testApp();
  const service = new PgeDemo({db: built.db, baseUrl:"https://pixie.example", evidenceRoot: tmpdir(), tracing});
  try {
    const review = seedReview(built.db);
    const draft = service.payments.prepare(principal, review, 10000);
    assert.throws(()=>approve(service,draft.id,10000), /Spending/);
    assert.throws(()=>service.payments.begin(principal,draft.id,randomUUID()));
    assert.throws(()=>service.payments.get({...principal,tenantId:"tenant_other"},draft.id));
    assert.throws(()=>service.payments.get({...principal,accountIds:[]},draft.id));
    const revised = service.payments.prepare(principal,review,20000);
    assert.equal(revised.id,draft.id);
    assert.throws(()=>service.payments.approve({...principal,role:"client"},draft.id,{amountCents:19218,limitCents:20000,funding:"Demo checking 0000",confirmed:true}));
    assert.throws(()=>service.payments.approve(principal,draft.id,{amountCents:19219,limitCents:20000,funding:"Demo checking 0000",confirmed:true}));
    approve(service,draft.id);
    built.db.prepare("UPDATE pge_payment_intents SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(draft.id);
    assert.throws(()=>service.payments.begin(principal,draft.id,randomUUID()));
    approve(service,draft.id);
    built.db.prepare("UPDATE pge_payment_intents SET limit_cents=19999 WHERE id=?").run(draft.id);
    assert.throws(()=>service.payments.begin(principal,draft.id,randomUUID()));
    built.db.prepare("UPDATE pge_payment_intents SET limit_cents=20000 WHERE id=?").run(draft.id);
    const execution = service.payments.begin(principal,draft.id,randomUUID());
    assert.throws(()=>service.payments.begin(principal,draft.id,randomUUID()));
    assert.throws(()=>service.payments.submit(draft.id,"invalid-token"));
    const first = service.payments.submit(draft.id,execution.token);
    const replay = service.payments.submit(draft.id,execution.token);
    assert.equal(first.id,replay.id);
    assert.equal((built.db.prepare("SELECT COUNT(*) AS count FROM pge_payment_receipts").get() as {count:number}).count,1);
    service.payments.finish(draft.id);
    assert.throws(()=>service.payments.submit(draft.id,execution.token));
    assert.throws(()=>service.payments.begin(principal,draft.id,randomUUID()));
    const anotherReview=seedReview(built.db);
    assert.equal(service.payments.prepare(principal,anotherReview,20000).id,draft.id);
    assert.equal(service.payments.get(principal,draft.id).state,"paid");
  } finally {await service.close();await built.shutdown();built.db.close();}
});

test("rolling daily spend and cancellation stop the server submission even with a previously issued capability", async()=>{
  const built=await testApp();const service=new PgeDemo({db:built.db,baseUrl:"https://pixie.example",evidenceRoot:tmpdir(),tracing});
  try{
    const draft=service.payments.prepare(principal,seedReview(built.db),20000);approve(service,draft.id);const execution=service.payments.begin(principal,draft.id,randomUUID());
    built.db.prepare("INSERT INTO pge_payment_receipts VALUES ('seed','other-intent','tenant_demo','other-account','previous-bill',95000,'Demo checking 0000','USD',?)").run(new Date().toISOString());
    assert.throws(()=>service.payments.submit(draft.id,execution.token),/Spending/);
    assert.equal(service.payments.receipt(draft.id),undefined);
    service.payments.cancel(principal,draft.id);
    assert.throws(()=>service.payments.submit(draft.id,execution.token));
    assert.equal(service.payments.get(principal,draft.id).state,"cancelled");
  }finally{await service.close();await built.shutdown();built.db.close();}
});

test("the agent repairs an observed label failure, verifies the same approval and receipt, and persists skill v2", async()=>{
  const built=await testApp();
  const worker: WorkerRunner={start(command,emit){
    const finished=(async()=>{
      const path=new URL(command.definition.startUrl).pathname.split("/");const id=path[3]!;const token=path[4]!;
      emit({type:"observation",url:command.definition.startUrl,actionCount:1,availableActions:[{kind:"click",label:PAYMENT_LABEL}],fingerprint:null,elapsedMs:1});
      if(command.definition.id.endsWith("v1"))return {type:"finished" as const,outcome:"blocked" as const,reason:"missing old label",elapsedMs:1,modelCalls:0,actions:0};
      const receipt=service.payments.submit(id,token);
      emit({type:"extraction",outputs:{receipts:{value:[{text:receiptText(id),completed:false,fields:{id:String(receipt.id)}}],source:"simulator",checkpointId:"submit-payment"},observedAt:{value:new Date().toISOString(),source:"clock"}},mutations:[{checkpointId:"submit-payment",kind:"create",ok:true,reason:null,before:0,after:1}],observedAt:new Date().toISOString(),finalUrl:command.definition.startUrl});
      return {type:"finished" as const,outcome:"extracted" as const,reason:null,elapsedMs:1,modelCalls:0,actions:1};
    })();return {finished,cancel(){}};
  }};
  let proposals=0;
  const service=new PgeDemo({db:built.db,baseUrl:"https://pixie.example",evidenceRoot:tmpdir(),tracing,browser:{acquire:async()=>({cdpUrl:"wss://session",stop:async()=>undefined})},worker,repairPlanner:{model:"test-only",propose:async labels=>{proposals++;assert.ok(labels.includes(PAYMENT_LABEL));return {buttonLabel:PAYMENT_LABEL,reason:"Observed renamed submission button"};}}});
  try{
    const draft=service.payments.prepare(principal,seedReview(built.db),20000);approve(service,draft.id);
    const beforeHash=service.payments.raw(draft.id)!.approval_hash;
    const failed=service.startPayment(principal,draft.id);assert.equal((await wait(service,failed.id)).state,"needs_review");assert.equal(service.payments.receipt(draft.id),undefined);
    const repaired=await service.improvePayment(principal,failed.id);const result=await wait(service,repaired.id);assert.equal(result.state,"completed");assert.equal(result.result.simulatedPaymentPosted,true);assert.equal(proposals,1);
    assert.equal(service.payments.raw(draft.id)!.approval_hash,beforeHash);
    const payment=service.payments.get(principal,draft.id);const improvement=payment.improvements[0]!;
    assert.equal(improvement.state,"verified");assert.equal(improvement.evaluation.before.rate,0);assert.equal(improvement.evaluation.after.rate,1);assert.ok(Object.values(improvement.evaluation.checks).every(Boolean));
    assert.equal((built.db.prepare("SELECT version FROM pge_payment_skills WHERE tenant_id='tenant_demo'").get() as {version:number}).version,2);
    assert.throws(()=>service.startPayment(principal,draft.id));
  }finally{await service.close();await built.shutdown();built.db.close();}
});

test("repair model receives only bounded synthetic action labels and cannot return an arbitrary action",async()=>{
  const calls: Record<string,unknown>[]=[];
  const planner=new OpenAIRepair("fixture-key","fixture-model",async(_url,init)=>{calls.push(JSON.parse(String(init!.body)));return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({buttonLabel:"Pay every account",reason:"unsafe"})}]}]});});
  await assert.rejects(()=>planner.propose([PAYMENT_LABEL,"Cancel","secret injected control"]));
  assert.equal(calls.length,1);assert.ok(!JSON.stringify(calls).includes("secret injected control"));assert.ok(!JSON.stringify(calls).includes("fixture-key"));
});
