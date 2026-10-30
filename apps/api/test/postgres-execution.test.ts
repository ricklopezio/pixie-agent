import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { hackerNewsFrontPageDefinition, eligibilityOverviewDefinition } from '@gateway/definition';
import { PostgresExecutionStore } from '../src/postgres-execution.js';
import { PostgresWorker } from '../src/postgres-worker.js';
import { FakeRunner, testApp, publishEligibility, call, TOKENS } from './helpers.js';
import { createApiKey } from '../src/auth.js';
import { PostgresRuns } from '../src/postgres-runs.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

test('Postgres adapter: concurrent admission, tenant scope, claims and fenced completion', {
  skip: !process.env.PIXIE_TEST_DATABASE_URL
}, async () => {
  const url = new URL(process.env.PIXIE_TEST_DATABASE_URL!);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'acceptance DB must be local');
  assert.equal(url.pathname, '/pixie_test', 'use a dedicated disposable database');
  const pool = new Pool({ connectionString: url.toString(), max: 12 });
  const tenant = `adapter-${randomUUID()}`;
  const store = new PostgresExecutionStore(pool);
  try {
    for (const file of ['001_execution.sql', '002_completion.sql', '003_admission.sql', '004_events.sql', '005_controls.sql', '006_reconciliation.sql']) {
      await pool.query(await readFile(new URL(`../../../deploy/postgres/${file}`, import.meta.url), 'utf8'));
    }
    await pool.query('INSERT INTO pixie_execution.accounts VALUES ($1,$2,false)', [tenant, 'account']);
    const request = { tenant_id: tenant, account_id: 'account', caller_id: 'caller', automation_id: 'hn',
      revision: 1, idempotency_key: 'concurrent', request_hash: 'test-hash', effect: 'read' as const,
      input: {}, definition: hackerNewsFrontPageDefinition(), selection: { engine: 'scripted' as const } };
    const admitted = await Promise.all(Array.from({ length: 12 }, () => store.submit(request)));
    assert.equal(new Set(admitted.map(({ job }) => job.id)).size, 1);
    assert.equal(admitted.filter(({ reused }) => !reused).length, 1);
    const id = admitted[0]!.job.id;
    assert.equal(await store.get('another-tenant', id), undefined);
    assert.equal((await store.get(tenant, id))?.state, 'queued');
    await assert.rejects(store.submit({ ...request, input: { changed: true } }), { code: '23505' });
    const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => store.claim(`worker-${i}`)));
    assert.equal(claims.filter(Boolean).length, 1);
    const job = claims.find(Boolean)!;
    assert.equal(job.id, id);
    assert.ok(job.lease_token);
    assert.equal(await store.heartbeat(id, randomUUID()), false);
    assert.equal(await store.heartbeat(id, job.lease_token!), true);
    assert.equal(await store.finish(id, job.lease_token!, 'completed', { accepted: true }), false);
    assert.equal(await store.beginVerification(id, job.lease_token!), true);
    assert.equal(await store.finish(id, job.lease_token!, 'completed', { accepted: true }), true);
    assert.equal(await store.finish(id, job.lease_token!, 'failed'), false);
    assert.deepEqual((await store.get(tenant, id))?.result, { accepted: true });
    assert.equal((await store.submit(request)).job.state, 'completed');
    assert.equal(await store.recoverExpired(), 0);
    let releases = 0;
    const runner = new FakeRunner();
    const worker = new PostgresWorker({ store, workerId: 'integration-worker', runner,
      evidenceRoot: '/tmp/pixie-pg-worker-test', prepare: async () => ({
        secrets: {}, release: async () => { releases += 1; }
      }) });
    for (const [memberId, expected] of [['DEMO-1001', 'completed'], ['DEMO-2001', 'needs_review'], ['DEMO-LOGIN', 'awaiting_auth']]) {
      const queued = await store.submit({ ...request, automation_id: 'eligibility', idempotency_key: memberId,
        input: { memberId }, definition: eligibilityOverviewDefinition() });
      assert.deepEqual(await worker.runOne(), { jobId: queued.job.id, persisted: true });
      const executed = await store.get(tenant, queued.job.id);
      assert.equal(executed?.state, expected);
      assert.equal(executed?.result !== null, expected === 'completed');
    }
    assert.equal(releases, 3);
    let loginReady = false;
    const bridge = new PostgresRuns(store, () => ({ engine: 'scripted', script: [] }), async () => loginReady);
    const params = { tenantId: tenant, accountId: 'account', callerId: 'client', automationId: 'eligibility',
      revision: 1, definition: eligibilityOverviewDefinition(), input: { memberId: 'DEMO-1001' },
      kind: 'endpoint' as const, idempotencyKey: 'bridge', operationVersionId: 'operation-v1', adapterRevisionId: 'adapter-v1' };
    assert.equal((await bridge.create({ ...params, input: {} })).ok, false);
    const bridgeRun = await bridge.create(params);
    assert.equal(bridgeRun.ok, true);
    if (!bridgeRun.ok) throw new Error('bridge failed');
    assert.equal(bridgeRun.run.operation_version_id, 'operation-v1');
    assert.equal(bridgeRun.run.adapter_revision_id, 'adapter-v1');
    assert.equal(await bridge.get(bridgeRun.run.id, 'other'), undefined);
    assert.deepEqual(await worker.runOne(), { jobId: bridgeRun.run.id, persisted: true });
    const bridgeResult = await bridge.get(bridgeRun.run.id, tenant);
    assert.equal(bridgeResult?.state, 'completed');
    assert.ok(bridgeResult?.started_at);
    assert.ok(bridgeResult?.finished_at);
    const reusedBridge = await bridge.create(params);
    assert.equal(reusedBridge.ok && reusedBridge.reused, true);
    const conflict = await bridge.create({ ...params, input: { memberId: 'DEMO-1002' } });
    assert.equal(conflict.ok, false);
    if (!conflict.ok) assert.equal(conflict.status, 409);
    const waiting = await bridge.create({ ...params, idempotencyKey: 'resume-control', input: { memberId: 'DEMO-LOGIN' } });
    if (!waiting.ok) throw new Error('failed to queue login job');
    await worker.runOne();
    assert.equal((await bridge.resume(waiting.run.id, 'other-tenant')).status, 404);
    assert.equal((await bridge.resume(waiting.run.id, tenant)).status, 409);
    loginReady = true;
    const resumed = await bridge.resume(waiting.run.id, tenant);
    assert.equal(resumed.status, 202);
    assert.equal(resumed.run?.id, waiting.run.id);
    assert.equal(resumed.run?.input, waiting.run.input);
    assert.equal((await bridge.resume(waiting.run.id, tenant)).status, 409);
    assert.equal((await bridge.cancel(waiting.run.id, 'other-tenant')).ok, false);
    assert.equal((await bridge.cancel(waiting.run.id, tenant)).state, 'cancelled');
    assert.equal((await bridge.cancel(waiting.run.id, tenant)).ok, false);
    assert.equal(await worker.runOne(), undefined, 'cancelled queued work must never execute');
    await store.ensureAccount(tenant, 'write-account');
    const write = await store.submit({ ...request, account_id: 'write-account', idempotency_key: 'write-control',
      effect: 'write', definition: { ...request.definition, effect: 'write' } });
    const claimedWrite = await store.claim('write-controller');
    assert.equal(claimedWrite?.id, write.job.id);
    assert.equal(await store.finish(write.job.id, claimedWrite!.lease_token!, 'awaiting_auth', null, { reason: 'login' }), true);
    assert.equal((await bridge.resume(write.job.id, tenant)).status, 409, 'write cannot be replayed after login');
    await pool.query("UPDATE pixie_execution.jobs SET state='needs_review',failure='{\"outcome\":\"unknown\"}' WHERE id=$1", [write.job.id]);
    assert.equal((await pool.query('SELECT recovery_required FROM pixie_execution.accounts WHERE tenant_id=$1 AND account_id=$2', [tenant, 'write-account'])).rows[0].recovery_required, true);
    // A mutation may already have happened even when its extracted result fails
    // verification. Keep subsequent account work fenced until reconciliation.
    await store.ensureAccount(tenant, 'rejected-write-account');
    const rejectedWrite = await store.submit({ ...request, account_id: 'rejected-write-account',
      idempotency_key: 'rejected-write', effect: 'write', input: { memberId: 'DEMO-2001' },
      definition: { ...eligibilityOverviewDefinition(), effect: 'write' } });
    const afterRejectedWrite = await store.submit({ ...request, account_id: 'rejected-write-account',
      idempotency_key: 'after-rejected-write' });
    assert.deepEqual(await worker.runOne(), { jobId: rejectedWrite.job.id, persisted: true });
    const rejectedMutation = await store.get(tenant, rejectedWrite.job.id);
    assert.equal(rejectedMutation?.state, 'needs_review');
    assert.equal(rejectedMutation?.failure?.outcome, 'unknown');
    assert.equal(rejectedMutation?.result, null);
    assert.equal(await worker.runOne(), undefined, 'unreconciled write must block the next account job');
    assert.equal((await store.get(tenant, afterRejectedWrite.job.id))?.state, 'queued');
    await pool.query("INSERT INTO pixie_execution.accounts VALUES ('tenant_demo','acct_demo',false)");
    const app = await testApp({}, { endpointExecution: bridge });
    const client = new Client({ name: 'postgres-integration', version: '1' });
    try {
      const publication = await publishEligibility(app.app, app.runs);
      const base = `/v1/automations/${publication.id}/runs`;
      const started = await call(app.app, TOKENS.client, 'POST', base,
        { revision: 1, accountId: 'acct_demo', input: { memberId: 'DEMO-1001' } });
      assert.equal(started.status, 202);
      const apiId = started.json.id!;
      const deniedKey = createApiKey(app.db, 'tenant_demo', 'no PG accounts', 'client', undefined, []).token;
      for (const suffix of ['', '/result', '/evidence', '/evidence/private.png']) {
        assert.equal((await call(app.app, deniedKey, 'GET', `${base}/${apiId}${suffix}`)).status, 404);
      }
      for (const action of ['resume', 'cancel']) {
        assert.equal((await call(app.app, deniedKey, 'POST', `${base}/${apiId}/${action}`)).status, 404);
      }

      assert.equal(app.runs.get(apiId), undefined, 'published execution must not silently use SQLite');
      assert.equal((await call(app.app, TOKENS.otherTenantClient, 'GET', `${base}/${apiId}`)).status, 404);
      assert.equal((await call(app.app, TOKENS.client, 'GET', `${base}/invalid-id`)).status, 404);
      assert.equal((await call(app.app, TOKENS.client, 'GET', `${base}/${apiId}/result`)).status, 202);
      await worker.runOne();
      const accepted = await call(app.app, TOKENS.client, 'GET', `${base}/${apiId}/result`);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.json.accepted, true);
      const evidence = await call(app.app, TOKENS.client, 'GET', `${base}/${apiId}/evidence`);
      assert.equal(evidence.status, 200);
      assert.equal(evidence.json.evidenceStorage, 'postgres-events');
      const studioRun = await call(app.app, TOKENS.developer, 'GET', `/studio/runs/${apiId}`);
      assert.equal(studioRun.status, 200);
      assert.equal(studioRun.json.evidenceStorage, 'postgres-events');
      const timeline = studioRun.json.timeline as { event: { type: string } }[];
      assert.ok(timeline.some(x => x.event.type === 'verification'));
      assert.ok(timeline.some(x => x.event.type === 'action'));
      const list = await app.app.inject({ method: 'GET', url: '/studio/runs', headers: { authorization: `Bearer ${TOKENS.developer}` } });
      assert.ok((list.json() as { id: string }[]).some(x => x.id === apiId));
      assert.equal(await store.appendEvent(apiId, randomUUID(), { type: 'late' }), false);
      assert.deepEqual(await store.events('other-tenant', apiId), []);
      const uncertain = await store.submit({ ...request, tenant_id: 'tenant_demo', account_id: 'acct_demo',
        idempotency_key: 'studio-recovery', effect: 'write', definition: { ...eligibilityOverviewDefinition(), effect: 'write' },
        input: { memberId: 'DEMO-2001' } });
      await worker.runOne();
      const recoveryPath = `/studio/runs/${uncertain.job.id}/reconcile`;
      const reviewBody = { outcome: 'not_applied', fencingEvidence: 'fixture: controller terminated',
        stateEvidence: 'fixture: unchanged record read back', controllerStopped: true, externalStateChecked: true };
      assert.equal((await call(app.app, TOKENS.client, 'POST', recoveryPath, reviewBody)).status, 403);
      const otherDeveloper = createApiKey(app.db, 'tenant_other', 'other owner', 'owner').token;
      const operator = createApiKey(app.db, 'tenant_demo', 'operator', 'operator').token;
      assert.equal((await call(app.app, TOKENS.developer, 'POST', recoveryPath, reviewBody)).status, 403);
      assert.equal((await call(app.app, otherDeveloper, 'POST', recoveryPath, reviewBody)).status, 404);
      assert.equal((await call(app.app, operator, 'POST', recoveryPath, { ...reviewBody, controllerStopped: false })).status, 400);
      assert.equal((await call(app.app, operator, 'POST', recoveryPath, { ...reviewBody, stateEvidence: '   ' })).status, 400);
      const heldView = await call(app.app, TOKENS.developer, 'GET', `/studio/runs/${uncertain.job.id}`);
      assert.equal((heldView.json.recovery as { held: boolean }).held, true);
      const reviewed = await call(app.app, operator, 'POST', recoveryPath, reviewBody);
      assert.equal(reviewed.status, 200);
      assert.equal((reviewed.json.recovery as { held: boolean }).held, false);
      assert.ok((reviewed.json.recovery as { actorId: string }).actorId);
      assert.equal((await call(app.app, operator, 'POST', recoveryPath, reviewBody)).status, 409);
      assert.equal((await store.get('tenant_demo', uncertain.job.id))?.state, 'needs_review');
      const address = await app.app.listen({ host: '127.0.0.1', port: 0 });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${TOKENS.client}` } }
      }));
      const invoked = await client.callTool({ name: 'invoke', arguments: {
        repository: publication.id, method: 'get', version: 1, accountId: 'acct_demo', input: { memberId: 'DEMO-1001' }
      } });
      const blocks = invoked.content as { type: string; text?: string }[];
      const mcpId = JSON.parse(blocks.find(x => x.type === 'text')!.text!).runId;
      assert.ok(mcpId);
      await worker.runOne();
      const fetched = await client.callTool({ name: 'get_run', arguments: { repository: publication.id, method: 'get', runId: mcpId } });
      const response = JSON.parse((fetched.content as { text: string }[])[0]!.text);
      assert.equal(response.state, 'completed');
      assert.equal(response.result.accepted, true);
    } finally {
      await client.close(); await app.shutdown(); app.db.close();
      await pool.query("DELETE FROM pixie_execution.reconciliations WHERE job_id IN (SELECT id FROM pixie_execution.jobs WHERE tenant_id='tenant_demo')");
      await pool.query("DELETE FROM pixie_execution.events WHERE job_id IN (SELECT id FROM pixie_execution.jobs WHERE tenant_id='tenant_demo')");
      await pool.query("DELETE FROM pixie_execution.jobs WHERE tenant_id='tenant_demo'");
      await pool.query("DELETE FROM pixie_execution.accounts WHERE tenant_id='tenant_demo'");
    }
    const review = { actorId: 'operator', outcome: 'not_applied' as const,
      fencingEvidence: 'fixture: browser controller released', stateEvidence: 'fixture: original record state observed' };
    // A legacy/recovered account can contain more than one unresolved job.
    const secondUnknown = await store.submit({ ...request, account_id: 'rejected-write-account',
      idempotency_key: 'historical-unknown', effect: 'write' });
    await pool.query("UPDATE pixie_execution.jobs SET state='needs_review',failure='{\"outcome\":\"unknown\"}' WHERE id=$1", [secondUnknown.job.id]);
    assert.equal(await store.reconcile('other-tenant', rejectedWrite.job.id, review), false);
    await assert.rejects(store.reconcile(tenant, rejectedWrite.job.id, { ...review, fencingEvidence: '' }));
    assert.equal(await store.reconcile(tenant, rejectedWrite.job.id, review), true);
    assert.equal(await store.reconcile(tenant, rejectedWrite.job.id, review), false, 'review is not overwritten');
    assert.equal(await worker.runOne(), undefined, 'all unknown outcomes must be reconciled before release');
    await assert.rejects(store.reconcile(tenant, secondUnknown.job.id, { ...review, outcome: 'read_interrupted' }));
    assert.equal(await store.reconcile(tenant, secondUnknown.job.id, review), true);
    assert.equal((await store.get(tenant, rejectedWrite.job.id))?.state, 'needs_review');
    assert.equal((await store.get(tenant, rejectedWrite.job.id))?.result, null);
    assert.deepEqual(await worker.runOne(), { jobId: afterRejectedWrite.job.id, persisted: true });
    assert.equal((await store.submit({ ...request, account_id: 'rejected-write-account',
      idempotency_key: 'rejected-write', effect: 'write', input: { memberId: 'DEMO-2001' },
      definition: { ...eligibilityOverviewDefinition(), effect: 'write' } })).job.id, rejectedWrite.job.id);
    // Lose the lease while the worker is alive; no result may be published.
    const cancelJob = await store.submit({ ...request, idempotency_key: 'active-cancel' });
    const cancelRunner = new FakeRunner({ delayMs: 700 });
    const startCancelable = cancelRunner.start.bind(cancelRunner);
    let cancelObserved = false;
    cancelRunner.start = (...args) => {
      const active = startCancelable(...args);
      const requested = store.cancel(tenant, cancelJob.job.id);
      return { finished: Promise.all([active.finished, requested]).then(([finished]) => finished),
        cancel: () => { cancelObserved = true; active.cancel(); } };
    };
    const cancellingWorker = new PostgresWorker({ store, workerId: 'cancel-worker', runner: cancelRunner,
      leaseSeconds: 1, evidenceRoot: '/tmp/pixie-pg-cancel-test',
      prepare: async () => ({ secrets: {}, release: async () => {} }) });
    assert.deepEqual(await cancellingWorker.runOne(), { jobId: cancelJob.job.id, persisted: true });
    assert.equal(cancelObserved, true);
    assert.equal((await store.get(tenant, cancelJob.job.id))?.state, 'cancelled');
    const expired = await store.submit({ ...request, idempotency_key: 'lost-lease' });
    const slow = new FakeRunner({ delayMs: 700 });
    let cancelled = false;
    const originalStart = slow.start.bind(slow);
    slow.start = (...args) => {
      const active = originalStart(...args);
      const invalidation = pool.query("UPDATE pixie_execution.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [expired.job.id]);
      return { finished: Promise.all([active.finished, invalidation]).then(([finished]) => finished), cancel: () => { cancelled = true; active.cancel(); } };
    };
    const fenced = new PostgresWorker({ store, workerId: 'expired-worker', runner: slow, leaseSeconds: 1,
      evidenceRoot: '/tmp/pixie-pg-worker-test', prepare: async () => {
        return { secrets: {}, release: async () => { releases += 1; } };
      } });
    assert.deepEqual(await fenced.runOne(), { jobId: expired.job.id, persisted: false });
    assert.equal(cancelled, true);
    assert.equal((await store.get(tenant, expired.job.id))?.result, null);
    assert.equal(await store.recoverExpired(), 1);
  } finally {
    await pool.query('DELETE FROM pixie_execution.reconciliations WHERE job_id IN (SELECT id FROM pixie_execution.jobs WHERE tenant_id=$1)', [tenant]);
    await pool.query('DELETE FROM pixie_execution.events WHERE job_id IN (SELECT id FROM pixie_execution.jobs WHERE tenant_id=$1)', [tenant]);
    await pool.query('DELETE FROM pixie_execution.jobs WHERE tenant_id=$1', [tenant]);
    await pool.query('DELETE FROM pixie_execution.accounts WHERE tenant_id=$1', [tenant]);
    await pool.end();
  }
});
