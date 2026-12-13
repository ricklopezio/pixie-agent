import './load-env.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { board } = await import(require.resolve('@vercel/board'));
const base = process.env.PIXIE_SMOKE_URL ?? 'http://127.0.0.1:4180';
if (!process.env.VERCEL_TEAM_ID) throw new Error('Set the intended Board team');
const channel = process.env.PIXIE_BOARD_CHANNEL ?? 'pixie-personal-demo';
const handle = board({team:process.env.VERCEL_TEAM_ID}).as('pixie',{can:{[channel+'/']:['read','post','react','label']}});
const client = new Client({name:'codex-board-acceptance',version:'1'});
async function api(path, body, expected=200) {
  const r=await fetch(base+path,{method:body?'POST':'GET',headers:{authorization:`Bearer ${process.env.GATEWAY_OWNER_TOKEN}`,'ngrok-skip-browser-warning':'true',...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
  assert.equal(r.status,expected,`Acceptance HTTP ${r.status} for ${path}`);return r.json();
}
async function tool(name,args,refused=false) {const result=await client.callTool({name,arguments:args});if(refused){assert.equal(result.isError,true);return;}assert.notEqual(result.isError,true,`${name} failed`);return JSON.parse(result.content[0].text);}
async function waitRun(id) {for(let n=0;n<280;n++){const run=await api(`/v1/personal/pge/runs/${id}`);if(run.state!=='running')return run;await new Promise(resolve=>setTimeout(resolve,1500));}throw new Error('Run timeout');}
async function taskState(id,expected) {for(let n=0;n<60;n++){const thread=await handle.thread(id);if(thread.message.task?.state===expected)return thread;await new Promise(resolve=>setTimeout(resolve,1000));}throw new Error(`Board did not reach ${expected}`);}
try {
  await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./mcp-local-bridge.mjs',import.meta.url)),base+'/mcp'],stderr:'pipe'}));
  const accountId=`acct_board_${Date.now().toString(36)}`;
  await api('/studio/accounts',{id:accountId,name:'Synthetic PG&E Board acceptance',portalOrigin:new URL(base).origin,provider:'local'},201);
  const review=await tool('review_pge_demo',{accountId,scenario:'unpaid',confirmed:true});assert.equal((await waitRun(review.id)).state,'completed');
  const proposal=await tool('prepare_pge_payment',{reviewRunId:review.id,limitCents:20000});
  let work;
  for(let n=0;n<60;n++){const list=await tool('list_pixie_work',{});work=list.tasks.find(task=>task.paymentId===proposal.id);if(work)break;await new Promise(resolve=>setTimeout(resolve,1000));}
  assert.ok(work);await taskState(work.taskId,'blocked');await tool('run_pixie_work',{taskId:work.taskId,confirmed:true},true);
  console.log('Live Board intake is blocked until exact owner approval.');
  await api(`/v1/personal/pge/payments/${proposal.id}/approve`,{amountCents:19218,limitCents:20000,funding:'Demo checking 0000',confirmed:true});
  await taskState(work.taskId,'ready');
  const run=await tool('run_pixie_work',{taskId:work.taskId,confirmed:true});
  const claimed=await taskState(work.taskId,'claimed');assert.ok(claimed.message.task.claim);console.log('Pixie claimed the Board task before remote execution.');
  const result=await waitRun(run.id);assert.equal(result.state,'completed');assert.equal(result.result.simulatedPaymentPosted,true);
  const completed=await taskState(work.taskId,'completed');assert.match(completed.message.task.result,/Verified simulated receipt/);
  const payment=await tool('get_pge_payment',{paymentId:proposal.id});assert.equal(payment.state,'paid');assert.equal(payment.receipt.amount_cents,19218);assert.equal(payment.attempts.at(-1).version,2);
  await tool('run_pixie_work',{taskId:work.taskId,confirmed:true},true);
  mkdirSync('.pixie/checks',{recursive:true});writeFileSync('.pixie/checks/board-acceptance.json',JSON.stringify({base,synthetic:true,channel,paymentId:proposal.id,taskId:work.taskId,runId:run.id,receiptId:payment.receipt.id,traceId:result.trace_id,approvalRequired:true,claimBeforeExecution:true,checkedResult:true,persistedSkillReused:2,duplicateBlocked:true},null,2));
  console.log(JSON.stringify({boardLifecycle:'intake -> approval -> claimed -> completed',checkedReceipt:true,skillV2Reuse:true,duplicateBlocked:true,taskId:work.taskId}));
} finally {await client.close();}
