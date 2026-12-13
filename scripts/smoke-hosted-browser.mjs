import './load-env.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
const env = process.env;
const base = env.PIXIE_SMOKE_URL ?? env.PIXIE_WORKER_URL;
if (!base) throw new Error('Choose the deployed Pixie URL');
async function api(path, method = 'GET', body, token = env.GATEWAY_DEV_TOKEN) {
  const response = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`Browser smoke ${method} ${path}: HTTP ${response.status}`);
  return response.json();
}
async function wait(id) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const evidence = await api(`/studio/runs/${id}`);
    if (evidence.run.state === 'completed') return evidence;
    if (!['queued','running','verifying'].includes(evidence.run.state)) throw new Error(`Browser smoke ended in ${evidence.run.state}; inspect Studio evidence`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Browser smoke timed out');
}
const origin = new URL(base).origin;
const accountId = 'acct_studio_browserbase';
const accounts = await api('/studio/accounts');
if (!accounts.some(account => account.id === accountId)) await api('/studio/accounts', 'POST', { id: accountId, name: 'Public Pixie Studio browser smoke', portalOrigin: origin, provider: 'browserbase' });
const connection = await api('/studio/connections', 'POST', { accountId });
if (connection.state !== 'connected') {
  await api(`/studio/connections/${connection.id}/connect`, 'POST', {});
  assert.equal((await api(`/studio/connections/${connection.id}/resume`, 'POST', {})).state, 'connected');
}
console.log('Hosted Browserbase context is connected.');
const created = await api('/studio/automations', 'POST', { name: 'Hosted browser smoke (public Studio)', startUrl: origin, template: 'hn-front-page' });
const definition = created.definition;
definition.startUrl = origin + '/';
definition.allowedOrigins = [origin];
definition.repository = 'browser'; definition.method = 'studio-public-heading';
definition.keyFields = ['headings.fields.id'];
definition.checkpoints = [{ id: 'front-page', objective: 'Read the public Pixie Studio sign-in heading without entering credentials or taking actions.', precondition: [{ kind: 'itemPresent', list: 'headings', text: 'Pixie Studio' }], postcondition: [{ kind: 'urlMatches', pattern: '^' + origin.replaceAll('.', '\\.') + '/' }], allowedEffects: [], maxActions: 1 }];
definition.lists = { headings: { item: '#root', text: 'h2', fields: { id: { selector: 'h2' } } } };
definition.outputs = [{ name: 'headings', type: 'list', required: true, description: 'Visible public-page heading', extractor: { kind: 'listItems', checkpointId: 'front-page', list: 'headings' } }, { name: 'observedAt', type: 'date', required: true, extractor: { kind: 'observedAt' } }];
definition.assertions = [{ kind: 'listMinItems', output: 'headings', min: 1 }, { kind: 'listUniqueField', output: 'headings', field: 'id' }];
await api(`/studio/automations/${created.id}/definition`, 'PUT', definition);
const test = await api(`/studio/automations/${created.id}/test`, 'POST', { accountId, input: {} });
await wait(test.id); console.log('Hosted browser extraction and independent verification passed.');
const publication = await api(`/studio/automations/${created.id}/publish`, 'POST', {});
const run = await api(`/v1/automations/${created.id}/runs`, 'POST', { accountId, revision: publication.revision, input: {} }, env.GATEWAY_CLIENT_TOKEN);
await wait(run.id);
const result = await api(`/v1/automations/${created.id}/runs/${run.id}/result`, 'GET', undefined, env.GATEWAY_CLIENT_TOKEN);
assert.equal(result.accepted, true);
assert.ok(result.data.headings.some(heading => heading.text === 'Pixie Studio'));
mkdirSync('.pixie/checks', { recursive: true });
writeFileSync('.pixie/checks/hosted-browser.json', JSON.stringify({ base, automationId: created.id, runId: run.id, revision: publication.revision, accepted: result.accepted, source: origin + '/', mode: 'real Browserbase; scripted decisions; no model calls' }, null, 2));
console.log(JSON.stringify({ hostedBrowserExecution: 'passed', publication: 'passed', verifiedResult: true, source: origin + '/' }));
