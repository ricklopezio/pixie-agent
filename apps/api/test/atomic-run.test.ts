import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunManager, type CreateRunParams } from '../src/runs.js';
import { testApp, publishEligibility } from './helpers.js';

test('job, immutable snapshot, and queued event commit together before execution', async () => {
  const built = await testApp();
  try {
    const { id } = await publishEligibility(built.app, built.runs);
    const snapshot = built.db.prepare('SELECT definition FROM run_snapshots LIMIT 1').get() as { definition: string };
    const params: CreateRunParams = { tenantId: 'tenant_demo', automationId: id, revision: 1,
      definition: JSON.parse(snapshot.definition), accountId: 'acct_demo', callerId: 'atomic-test',
      kind: 'endpoint', input: { memberId: 'DEMO-1001' }, idempotencyKey: 'atomic-request' };
    let engineFails = true;
    const manager = new RunManager({ db: built.db, runner: built.runner,
      evidenceRoot: '/tmp/pixie-atomic-test', selectEngine: () => {
        if (engineFails) throw new Error('injected engine configuration failure');
        return { engine: 'scripted' };
      } });
    const count = (table: string) => (built.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const before = ['runs', 'run_snapshots', 'run_events'].map(count);
    const commandsBefore = built.runner.commands.length;
    await assert.rejects(manager.create(params), /engine configuration/);
    assert.deepEqual(['runs', 'run_snapshots', 'run_events'].map(count), before);
    engineFails = false;
    // Fail at both later writes; neither may leave a partially admitted request.
    for (const table of ['run_snapshots', 'run_events']) {
      built.db.exec(`CREATE TRIGGER fail_admission BEFORE INSERT ON ${table}
        BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END`);
      await assert.rejects(manager.create(params), /injected storage failure/);
      assert.deepEqual(['runs', 'run_snapshots', 'run_events'].map(count), before);
      assert.equal(built.runner.commands.length, commandsBefore);
      built.db.exec('DROP TRIGGER fail_admission');
    }
    const created = await manager.create(params);
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.reused, false, 'failed admission must not consume the key');
    assert.ok(built.db.prepare('SELECT run_id FROM run_snapshots WHERE run_id = ?').get(created.run.id));
    assert.equal(manager.events(created.run.id)[0]?.event.type, 'queued');
    assert.equal((await manager.waitForTerminal(created.run.id)).state, 'completed');
    const duplicate = await manager.create(params);
    assert.equal(duplicate.ok, true);
    if (duplicate.ok) assert.equal(duplicate.run.id, created.run.id);
    assert.equal(built.runner.commands.length, commandsBefore + 1);
  } finally { await built.shutdown(); built.db.close(); }
});
