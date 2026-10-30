import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startPostgresService } from '../src/postgres-service.js';
import type { PostgresExecutionStore } from '../src/postgres-execution.js';
import type { PostgresWorker } from '../src/postgres-worker.js';

test('service stop waits for in-flight execution and does not claim another job', async () => {
  let finish!: () => void;
  let started!: () => void;
  let executions = 0;
  const active = new Promise<void>(resolve => { finish = resolve; });
  const claimed = new Promise<void>(resolve => { started = resolve; });
  const store = { recoverExpired: async () => 0 } as PostgresExecutionStore;
  const worker = { runOne: async () => { executions += 1; started(); await active; return { jobId: 'one', persisted: true }; } } as PostgresWorker;
  const service = startPostgresService(store, worker, () => assert.fail('unexpected error'));
  await claimed;
  let stopped = false;
  const stopping = service.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  finish(); await stopping;
  assert.equal(executions, 1);
});

test('an idle service can stop without waiting for its poll interval', async () => {
  let idle!: () => void;
  const reached = new Promise<void>(resolve => { idle = resolve; });
  const service = startPostgresService({ recoverExpired: async () => 0 } as PostgresExecutionStore,
    { runOne: async () => { idle(); return undefined; } } as PostgresWorker, () => assert.fail('unexpected error'), 60_000);
  await reached;
  await service.stop();
});
