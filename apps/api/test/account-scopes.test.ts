import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApiKey } from '../src/auth.js';
import { call, publishEligibility, testApp, TOKENS, PORTAL } from './helpers.js';

test('account-scoped client keys enforce the same boundary for REST and MCP', async () => {
  const built = await testApp();
  const { app, runs, db } = built;
  const base = await app.listen({host: '127.0.0.1', port: 0});
  let client: Client | undefined;
  try {
    db.prepare('INSERT INTO accounts (id,tenant_id,name,portal_origin,created_at) VALUES (?,?,?,?,?)')
      .run('acct_second', 'tenant_demo', 'Second synthetic account', PORTAL, new Date().toISOString());
    const scoped = createApiKey(db, 'tenant_demo', 'second-only', 'client', undefined, ['acct_second']);
    const none = createApiKey(db, 'tenant_demo', 'no-accounts', 'client', undefined, []);
    assert.throws(() => createApiKey(db, 'tenant_demo', 'foreign', 'client', undefined, ['acct_other']), /accountIds/);
    assert.throws(() => createApiKey(db, 'tenant_demo', 'wrong-role', 'operator', undefined, ['acct_demo']), /accountIds/);
    const { id, revision } = await publishEligibility(app, runs);
    const root = `/v1/automations/${id}/runs`;
    const input = { memberId: 'DEMO-1001' };
    const started = await call(app, TOKENS.client, 'POST', root, {revision, accountId: 'acct_demo', input});
    assert.equal(started.status, 202);
    const runId = started.json.id!;
    await runs.waitForTerminal(runId);
    assert.equal((await call(app, scoped.token, 'POST', root, {revision, accountId: 'acct_demo', input})).status, 403);
    for (const suffix of ['', '/result', '/evidence', '/evidence/screenshot.png']) {
      assert.equal((await call(app, scoped.token, 'GET', `${root}/${runId}${suffix}`)).status, 404, suffix);
    }
    for (const action of ['resume', 'cancel']) {
      assert.equal((await call(app, scoped.token, 'POST', `${root}/${runId}/${action}`)).status, 404, action);
    }
    for (const suffix of ['', '/result']) {
      assert.equal((await call(app, scoped.token, 'GET', `/v1/repositories/${id}/operations/get/runs/${runId}${suffix}`)).status, 404);
    }
    assert.equal((await call(app, scoped.token, 'POST', `/v1/repositories/${id}/operations/get/runs?version=1`, {accountId:'acct_demo', input})).status, 404);
    assert.equal((await call(app, none.token, 'POST', root, {revision, accountId:'acct_demo', input})).status, 403);
    const permitted = await call(app, scoped.token, 'POST', root, {revision, accountId:'acct_second', input});
    assert.equal(permitted.status, 202);
    await runs.waitForTerminal(permitted.json.id!);
    assert.equal((await call(app, scoped.token, 'GET', `${root}/${permitted.json.id}/result`)).status, 200);
    assert.equal((await call(app, scoped.token, 'GET', `${root}/${permitted.json.id}/evidence`)).status, 200);
    client = new Client({name:'scope-test', version:'1'});
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {requestInit:{headers:{authorization:`Bearer ${scoped.token}`}}}));
    for (const args of [
      {name:'invoke', arguments:{automationId:id, accountId:'acct_demo', input}},
      {name:'invoke', arguments:{repository:id, method:'get', version:1, accountId:'acct_demo', input}},
      {name:'get_run', arguments:{automationId:id, runId}},
      {name:'get_run', arguments:{repository:id, method:'get', runId}},
      {name:'resume_run', arguments:{runId}}
    ]) assert.equal((await client.callTool(args)).isError, true, args.name);
    const good = await client.callTool({name:'get_run',arguments:{automationId:id,runId:permitted.json.id}});
    assert.notEqual(good.isError, true);
    assert.equal((await call(app, TOKENS.developer, 'POST', '/studio/api-keys', {name:'bad',role:'client',accountIds:['acct_other']})).status, 400);
    assert.equal((await call(app, TOKENS.developer, 'POST', '/studio/api-keys', {name:'good',role:'client',accountIds:['acct_second']})).status, 201);
  } finally { await client?.close(); await built.shutdown(); db.close(); }
});
