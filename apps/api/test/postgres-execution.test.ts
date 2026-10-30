import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { hackerNewsFrontPageDefinition, eligibilityOverviewDefinition } from '@gateway/definition';
import { PostgresExecutionStore } from '../src/postgres-execution.js';
import { PostgresWorker } from '../src/postgres-worker.js';
import { FakeRunner } from './helpers.js';
import { PostgresRuns } from '../src/postgres-runs.js';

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
    for (const file of ['001_execution.sql', '002_completion.sql', '003_admission.sql']) {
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
    const bridge = new PostgresRuns(store, () => ({ engine: 'scripted', script: [] }));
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
    // Lose the lease while the worker is alive; no result may be published.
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
    await pool.query('DELETE FROM pixie_execution.events WHERE job_id IN (SELECT id FROM pixie_execution.jobs WHERE tenant_id=$1)', [tenant]);
    await pool.query('DELETE FROM pixie_execution.jobs WHERE tenant_id=$1', [tenant]);
    await pool.query('DELETE FROM pixie_execution.accounts WHERE tenant_id=$1', [tenant]);
    await pool.end();
  }
});
