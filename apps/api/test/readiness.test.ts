import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testApp } from './helpers.js';

test('readiness fails closed while liveness remains available and hides dependency errors', async () => {
  let state = 'healthy';
  const { app, shutdown, db } = await testApp({}, { readiness: async () => {
    if (state === 'error') throw new Error('postgres://private-credential');
    return state === 'healthy';
  } });
  try {
    assert.equal((await app.inject('/ready')).statusCode, 200);
    for (state of ['stopped', 'error']) {
      const response = await app.inject('/ready');
      assert.equal(response.statusCode, 503);
      assert.deepEqual(response.json(), { ok: false });
      assert.equal((await app.inject('/health')).statusCode, 200);
    }
    state = 'healthy';
    assert.equal((await app.inject('/ready')).statusCode, 200);
  } finally { await shutdown(); db.close(); }
});
