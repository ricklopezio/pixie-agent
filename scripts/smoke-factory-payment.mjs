import './load-env.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
const base=process.env.PIXIE_SMOKE_URL??'https://ricklopezio.ngrok.app';
async function api(path,body,expected=200,token=process.env.GATEWAY_OWNER_TOKEN){const response=await fetch(base+path,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,'ngrok-skip-browser-warning':'true',...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(60000)});assert.equal(response.status,expected,`${path}: HTTP ${response.status}`);return response.json();}
async function wait(id){const deadline=Date.now()+420000;while(Date.now()<deadline){const run=await api(`/v1/personal/pge/runs/${id}`);if(run.state!=='running')return run;await new Promise(resolve=>setTimeout(resolve,1500));}throw Error('Browser job timed out');}
const accountId=process.env.PIXIE_SMOKE_ACCOUNT??`acct_factory_${Date.now().toString(36)}`;
const taskId=process.env.PIXIE_SMOKE_TASK;
if(!process.env.PIXIE_SMOKE_ACCOUNT)await api('/studio/accounts',{id:accountId,name:'Synthetic PG&E · Factory repair acceptance',portalOrigin:new URL(base).origin,provider:'local'},201);
if(taskId)await api(`/v1/personal/workspace/${taskId}/link`,{accountId});
const review=await api('/v1/personal/pge/runs',{accountId,scenario:'unpaid',confirmed:true},202);
const reviewed=await wait(review.id);assert.equal(reviewed.state,'completed');assert.equal(reviewed.result.decisionEngine,'live');assert.ok(reviewed.events.some(e=>e.type==='model_call'));
if(taskId)await api(`/v1/personal/workspace/${taskId}/link`,{accountId,reviewRunId:review.id});
console.log('Live Jev + Notte + smol review passed.');
const proposal=await api('/v1/personal/pge/payments',{taskId,reviewRunId:review.id,limitCents:20000,fundingId:'demo-business-card-1001'});
assert.equal(proposal.funding,'Demo Business card 1001');assert.equal(proposal.total_cents,19368);
if(taskId)await api(`/v1/personal/workspace/${taskId}/link`,{accountId,reviewRunId:review.id,paymentId:proposal.id});
await api(`/v1/personal/pge/payments/${proposal.id}/approve`,{amountCents:proposal.amount_cents,limitCents:proposal.limit_cents,funding:proposal.funding,fundingId:proposal.fundingId,feeCents:proposal.fee_cents,totalCents:proposal.total_cents,paymentDate:proposal.payment_date,confirmed:true},403,process.env.GATEWAY_CLIENT_TOKEN);
await api(`/v1/personal/pge/payments/${proposal.id}/approve`,{amountCents:proposal.amount_cents,limitCents:proposal.limit_cents,funding:proposal.funding,totalCents:proposal.total_cents,paymentDate:proposal.payment_date,confirmed:true});
const first=await api(`/v1/personal/pge/payments/${proposal.id}/test-regression`,{confirmed:true},202);
const failed=await wait(first.id);assert.equal(failed.state,'needs_review');assert.equal((await api(`/v1/personal/pge/payments/${proposal.id}`)).receipt,null);
console.log('Controlled old-label regression stopped before simulated debit.');
const repair=await api('/v1/personal/pge/improve',{failedRunId:first.id,confirmed:true},202);
const fixed=await wait(repair.id);assert.equal(fixed.state,'completed');
const paid=await api(`/v1/personal/pge/payments/${proposal.id}`);assert.equal(paid.state,'paid');assert.equal(paid.funding,'Demo Business card 1001');assert.equal(paid.improvements[0].model,'factory-droid');assert.equal(paid.improvements[0].state,'verified');assert.ok(Object.values(paid.improvements[0].evaluation.checks).every(Boolean));
await api(`/v1/personal/pge/payments/${proposal.id}/execute`,{confirmed:true},409);
await api('/v1/personal/board/sync',{});
const work=await api('/v1/personal/workspace');assert.ok(work.items.some(item=>item.paymentId===paid.id));
if(taskId){assert.equal(work.items.find(item=>item.id===taskId)?.status,'paid');await api(`/v1/personal/workspace/${taskId}/recurring`,{confirmed:true,timezone:'America/Los_Angeles'});}
mkdirSync('.pixie/checks',{recursive:true});writeFileSync('.pixie/checks/factory-payment-acceptance.json',JSON.stringify({at:new Date().toISOString(),base,accountId,taskId,paymentId:paid.id,reviewRunId:review.id,failedRunId:first.id,repairedRunId:repair.id,receiptId:paid.receipt.id,funding:paid.funding,totalCents:paid.total_cents,synthetic:true,modelRepair:'factory-droid',liveJevReview:true,evaluation:paid.improvements[0].evaluation,duplicateBlocked:true,clientCannotApprove:true,traceIds:[reviewed.trace_id,failed.trace_id,fixed.trace_id]},null,2));
console.log(JSON.stringify({factoryRepair:'verified',liveJevReview:true,businessCard:true,totalCents:paid.total_cents,synthetic:true,duplicateBlocked:true}));
