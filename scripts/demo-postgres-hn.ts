import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { hackerNewsFrontPageDefinition, canonicalJson, sha256Hex } from '@gateway/definition';
import { BrowserPool } from '../apps/api/src/browsers.js';
import { SubprocessRunner } from '../apps/api/src/worker.js';
import { PostgresExecutionStore } from '../apps/api/src/postgres-execution.js';
import { PostgresWorker } from '../apps/api/src/postgres-worker.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const url = new URL(process.env.PIXIE_TEST_DATABASE_URL ?? '');
assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'use a disposable local database');
assert.equal(url.pathname, '/pixie_test');
const db = new Pool({ connectionString: url.toString() });
const tenant = `hn-${randomUUID()}`;
const account = `acct_${randomUUID().replaceAll('-', '')}`;
const artifacts = resolve(root, '.pixie/postgres-hn', tenant);
const browsers = new BrowserPool({ root: resolve(artifacts, 'browser'), basePort: 9533, mode: 'headless' });
try {
  for (const file of ['001_execution.sql', '002_completion.sql', '003_admission.sql', '004_events.sql', '005_controls.sql', '006_reconciliation.sql']) {
    await db.query(await readFile(resolve(root, 'deploy/postgres', file), 'utf8'));
  }
  const active = await db.query("SELECT count(*)::integer AS count FROM pixie_execution.jobs WHERE state IN ('queued','running','verifying')");
  assert.equal(active.rows[0].count, 0, 'acceptance queue must be idle');
  await db.query('INSERT INTO pixie_execution.accounts VALUES ($1,$2,false)', [tenant, account]);
  const store = new PostgresExecutionStore(db);
  const definition = hackerNewsFrontPageDefinition();
  const submitted = await store.submit({ tenant_id: tenant, account_id: account, caller_id: 'demo-cli',
    automation_id: 'hacker-news', revision: 1, idempotency_key: 'first-run',
    request_hash: await sha256Hex(canonicalJson({ input: {}, revision: 1, accountId: account })),
    effect: 'read', input: {}, definition, selection: { engine: 'scripted', script: [] } });
  console.log(`Queued ${submitted.job.id} in Postgres; opening dedicated local Chrome.`);
  const runner = new SubprocessRunner({ workerDir: resolve(root, 'workers/jev'),
    cdpUrl: (id) => browsers.cdpUrlFor(id), env: { ...process.env, TYPESAFE_API_KEY: '', JEV_API_KEY: '' } });
  const worker = new PostgresWorker({ store, workerId: 'local-browser-demo', runner,
    evidenceRoot: resolve(artifacts, 'evidence'), prepare: async (_job, signal) => {
      signal.throwIfAborted();
      const cdpUrl = await browsers.cdpUrlFor(account);
      return { cdpUrl, secrets: {}, release: async () => { await browsers.closeAll(); } };
    } });
  assert.deepEqual(await worker.runOne(), { jobId: submitted.job.id, persisted: true });
  const result = await store.get(tenant, submitted.job.id);
  await mkdir(artifacts, { recursive: true });
  await writeFile(resolve(artifacts, 'result.json'), JSON.stringify(result, null, 2));
  assert.equal(result?.state, 'completed', JSON.stringify(result?.failure));
  const stories = (result?.result?.data as { stories: unknown[] }).stories;
  console.log(`Verified ${stories.length} live stories. Result: ${resolve(artifacts, 'result.json')}`);
} finally {
  await browsers.closeAll();
  await db.end();
}
