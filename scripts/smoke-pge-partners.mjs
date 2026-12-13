import './load-env.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
const base = process.env.PIXIE_SMOKE_URL ?? process.env.PIXIE_WORKER_URL;
if (!base) throw new Error('Choose the deployed Pixie URL');
async function api(path, body) {
  const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${process.env.GATEWAY_DEV_TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Partner check failed: HTTP ${response.status}`);
  return response.json();
}
const status = await api('/v1/personal/pge/integrations');
for (const name of ['notte', 'smol', 'traceroot']) if (!status[name]) throw new Error(`${name} is not configured; no fallback is substituted`);
assert.equal(status.paymentEnabled, false);
const accounts = await api('/studio/accounts');
const accountId = accounts.find(account => account.id === 'acct_demo')?.id ?? accounts[0]?.id;
if (!accountId) throw new Error('An accessible account is required');
const reports = [];
for (const scenario of ['incomplete', 'unpaid', 'autopay', 'scheduled']) {
  const run = await api('/v1/personal/pge/runs', { accountId, scenario, confirmed: true });
  let result;
  const deadline = Date.now() + 420000;
  while (Date.now() < deadline) {
    result = await api(`/v1/personal/pge/runs/${run.id}`);
    if (result.state !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  assert.equal(result.state, scenario === 'incomplete' ? 'needs_review' : 'completed');
  assert.equal(result.result.paymentInitiated, false);
  assert.ok(result.trace_id);
  assert.ok(result.events.some(event => event.type === 'trace_export' && event.accepted === true));
  assert.ok(result.events.some(event => event.type === 'verification' && event.accepted === (scenario !== 'incomplete')));
  if (scenario !== 'incomplete') assert.equal(result.result.verified, true);
  if (scenario === 'autopay') assert.match(result.result.nextAction, /Autopay/);
  if (scenario === 'scheduled') assert.match(result.result.nextAction, /do not submit another/);
  reports.push({ id: run.id, scenario, state: result.state, traceId: result.trace_id, verificationEvents: result.events.filter(event => event.type === 'verification').map(event => ({ accepted: event.accepted })) });
  console.log(JSON.stringify({ scenario, state: result.state, synthetic: true }));
}
mkdirSync('.pixie/checks', { recursive: true });
writeFileSync('.pixie/checks/pge-partners.json', JSON.stringify({ base, synthetic: true, reports }, null, 2));
console.log('Notte + smol + Traceroot synthetic PG&E acceptance passed; no live merchant or payment was used.');
