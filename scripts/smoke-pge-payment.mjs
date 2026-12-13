import './load-env.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const base = process.env.PIXIE_SMOKE_URL ?? 'https://ricklopezio.ngrok.app';
async function api(path, body, token = process.env.GATEWAY_OWNER_TOKEN, expected = 200) {
  const response = await fetch(base + path, {method: body ? 'POST' : 'GET', headers: {authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true', ...(body ? {'content-type':'application/json'} : {})}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000)});
  assert.equal(response.status, expected, `Payment acceptance ${path}: HTTP ${response.status}`);
  return response.json();
}
async function wait(id) {
  const end = Date.now() + 420000;
  while (Date.now() < end) { const run = await api(`/v1/personal/pge/runs/${id}`); if (run.state !== 'running') return run; await new Promise(resolve => setTimeout(resolve, 1500)); }
  throw new Error('Payment worker timed out');
}
if (process.argv.includes('--verify-existing')) {
  const report = JSON.parse(readFileSync('.pixie/checks/payment-acceptance.json', 'utf8'));
  const payment = await api(`/v1/personal/pge/payments/${report.paymentId}`);
  assert.equal(payment.receipt.id, report.receiptId); assert.equal(payment.state, 'paid'); assert.equal(payment.improvements[0].state, 'verified');
  console.log(JSON.stringify({paymentPersistence:'passed', receiptId:payment.receipt.id}));
} else {
  const client = new Client({name:'codex-payment-acceptance',version:'1'});
  async function tool(name, args, fail = false) {
    const result = await client.callTool({name, arguments: args});
    if (fail) { assert.equal(result.isError, true, `${name} should be refused`); return; }
    assert.notEqual(result.isError, true, `${name} failed`); return JSON.parse(result.content[0].text);
  }
  try {
    await client.connect(new StdioClientTransport({command:process.execPath, args:[fileURLToPath(new URL('./mcp-local-bridge.mjs', import.meta.url)), base+'/mcp'], stderr:'pipe'}));
    const suffix = Date.now().toString(36);
    const accountId = `acct_payment_${suffix}`;
    await api('/studio/accounts', {id:accountId,name:`Synthetic PG&E payment test ${suffix}`,portalOrigin:new URL(base).origin,provider:'local'}, process.env.GATEWAY_OWNER_TOKEN,201);
    const review = await tool('review_pge_demo',{accountId,scenario:'unpaid',confirmed:true});
    assert.equal((await wait(review.id)).state,'completed'); console.log('Real Notte/smol bill review verified.');
    let draft = await tool('prepare_pge_payment',{reviewRunId:review.id,limitCents:19000});
    await tool('execute_pge_payment',{paymentId:draft.id,confirmed:true},true);
    await api(`/v1/personal/pge/payments/${draft.id}/approve`,{amountCents:19218,limitCents:19000,funding:'Demo checking 0000',confirmed:true},process.env.GATEWAY_OWNER_TOKEN,409);
    draft = await tool('prepare_pge_payment',{reviewRunId:review.id,limitCents:20000});
    await api(`/v1/personal/pge/payments/${draft.id}/approve`,{amountCents:19218,limitCents:20000,funding:'Demo checking 0000',confirmed:true},process.env.GATEWAY_CLIENT_TOKEN,403);
    const approved = await api(`/v1/personal/pge/payments/${draft.id}/approve`,{amountCents:19218,limitCents:20000,funding:'Demo checking 0000',confirmed:true});
    assert.equal(approved.state,'approved'); console.log('Exact owner approval and hard cap verified; MCP cannot self-approve.');
    const first = await tool('execute_pge_payment',{paymentId:draft.id,confirmed:true});
    const failed = await wait(first.id);
    assert.equal(failed.state,'needs_review');
    assert.ok(failed.events.some(event=>event.type==='observed_actions' && event.labels.includes('Submit simulated payment')));
    assert.equal((await tool('get_pge_payment',{paymentId:draft.id})).receipt,null);
    console.log('Skill v1 failed safely on the changed button; no simulated debit.');
    const repair = await tool('improve_pge_payment',{failedRunId:first.id,confirmed:true});
    const fixed = await wait(repair.id); assert.equal(fixed.state,'completed');
    const paid = await tool('get_pge_payment',{paymentId:draft.id});
    assert.equal(paid.state,'paid');assert.equal(paid.receipt.amount_cents,19218);assert.equal(paid.approved_at,approved.approved_at);assert.equal(paid.expires_at,approved.expires_at);
    assert.equal(paid.improvements[0].state,'verified');assert.equal(paid.improvements[0].evaluation.before.rate,0);assert.equal(paid.improvements[0].evaluation.after.rate,1);assert.ok(Object.values(paid.improvements[0].evaluation.checks).every(Boolean));
    await tool('execute_pge_payment',{paymentId:draft.id,confirmed:true},true);
    mkdirSync('.pixie/checks',{recursive:true});
    writeFileSync('.pixie/checks/payment-acceptance.json',JSON.stringify({base,synthetic:true,accountId,paymentId:paid.id,reviewRunId:review.id,failedRunId:first.id,repairedRunId:repair.id,receiptId:paid.receipt.id,amountCents:19218,capCents:20000,approvalRequired:true,clientCannotApprove:true,overCapBlocked:true,duplicateBlocked:true,improvement:paid.improvements[0].evaluation,traceIds:[failed.trace_id,fixed.trace_id]},null,2));
    console.log(JSON.stringify({simulatedPayment:'posted_and_verified',modelRepair:'passed',sameApproval:true,capEnforced:true,duplicateBlocked:true,controlledCase:'0/1 -> 1/1',receiptId:paid.receipt.id}));
  } finally { await client.close(); }
}
