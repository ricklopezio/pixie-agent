import './load-env.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const env = process.env;
const base = (env.PIXIE_SMOKE_URL ?? env.GATEWAY_URL ?? 'http://127.0.0.1:4192').replace(/\/$/, '');
async function api(path, method = 'GET', body, token = env.GATEWAY_DEV_TOKEN) {
  const response = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  assert.ok(response.ok, `${method} ${path}: HTTP ${response.status}`);
  return response.json();
}
const readyDeadline = Date.now() + 120000;
let ready = false;
while (Date.now() < readyDeadline) {
  try {
    const response = await fetch(base + '/ready', { signal: AbortSignal.timeout(10000) });
    if (response.ok && (await response.json()).ok) { ready = true; break; }
  } catch { /* Service may still be starting after deployment. */ }
  await new Promise(resolve => setTimeout(resolve, 2000));
}
assert.ok(ready, 'Service did not become ready within two minutes');
const unauthenticated = await fetch(base + '/v1/finance/discovery');
assert.equal(unauthenticated.status, 401);
const discovery = await api('/v1/finance/discovery');
assert.equal(discovery.synthetic, true);
assert.equal(discovery.bankConnected, false);
const pge = discovery.bills.find(bill => bill.merchant === 'PG&E');
assert.ok(pge, 'PG&E recurring bill must be discovered');
assert.equal(pge.evidence.length, 3);
const body = { accountId: pge.accountId, merchant: pge.merchant, confirmed: true };
const first = await api('/v1/finance/track', 'POST', body);
const repeated = await api('/v1/finance/track', 'POST', body);
assert.equal(first.task.id, repeated.task.id);
assert.equal(first.paymentInitiated, false);
const tasks = await api('/v1/personal/tasks');
assert.ok(tasks.tasks.some(task => task.id === first.task.id && task.list === 'Bills'));
const client = new Client({ name: 'pixie-personal-smoke', version: '1' });
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${env.GATEWAY_CLIENT_TOKEN}` } } }));
  const tools = await client.listTools();
  for (const name of ['discover_recurring_bills','track_recurring_bill','list_personal_tasks','invoke','get_run']) assert.ok(tools.tools.some(tool => tool.name === name));
  const result = await client.callTool({ name: 'list_personal_tasks', arguments: {} });
  assert.ok(JSON.parse(result.content[0].text).tasks.some(task => task.id === first.task.id));
} finally { await client.close(); }
const filename = 'Pixie synthetic smoke invoice.pdf';
let file = (await api('/v1/files')).files.find(row => row.name === filename);
if (!file) {
  const response = await fetch(base + '/v1/files?name=' + encodeURIComponent(filename), { method: 'POST', headers: { authorization: `Bearer ${env.GATEWAY_DEV_TOKEN}`, 'content-type': 'application/pdf' }, body: Buffer.from('%PDF-1.4\n% Synthetic Pixie smoke document; not a bill\n%%EOF'), signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 201); file = await response.json();
}
const link = await api(`/v1/files/${file.id}/access`, 'POST', {});
assert.equal(link.expiresIn, 60);
const download = await fetch(link.url);
assert.equal(download.status, 200);
assert.match(await download.text(), /Synthetic Pixie smoke document/);
const report = { base, checkedAt: new Date().toISOString(), discoveryMode: discovery.mode, recurringMerchants: discovery.bills.map(bill => bill.merchant), taskId: first.task.id, fileId: file.id,
  checks: ['readiness','unauthenticated rejection','Sandbox discovery','consented tracking','duplicate protection','MCP discovery and task retrieval','private upload and signed download'], paymentInitiated: false };
mkdirSync('.pixie/checks', { recursive: true });
writeFileSync('.pixie/checks/personal-smoke.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ url: base, discoveryMode: discovery.mode, checksPassed: report.checks.length, paymentInitiated: false }));
