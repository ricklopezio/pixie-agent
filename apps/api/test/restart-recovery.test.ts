import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunManager } from '../src/runs.js';
import { testApp, call, publishEligibility, TOKENS } from './helpers.js';

test('restart quarantines potentially applied writes and preserves request deduplication', async () => {
  const built = await testApp();
  try {
    const { id } = await publishEligibility(built.app, built.runs);
    const started = await call(built.app, TOKENS.client, 'POST', `/v1/automations/${id}/runs`, {
      revision: 1, accountId: 'acct_demo', input: { memberId: 'DEMO-1001' }
    });
    const runId = started.json.id!;
    await built.runs.waitForTerminal(runId);
    const row = built.db.prepare('SELECT definition FROM run_snapshots WHERE run_id = ?').get(runId) as { definition: string };
    const readDefinition = JSON.parse(row.definition);
    const cases = [
      { state: 'running', definition: JSON.stringify({ ...readDefinition, effect: 'write' }), expected: 'needs_review' },
      { state: 'verifying', definition: JSON.stringify({ ...readDefinition, effect: 'write' }), expected: 'needs_review' },
      { state: 'running', definition: '{corrupt', expected: 'needs_review' },
      { state: 'running', definition: null, expected: 'needs_review' },
      { state: 'running', definition: row.definition, expected: 'failed' },
      { state: 'queued', definition: JSON.stringify({ ...readDefinition, effect: 'write' }), expected: 'failed' }
    ];
    const commandsBefore = built.runner.commands.length;
    for (const scenario of cases) {
      built.db.prepare('UPDATE runs SET state = ?, finished_at = NULL WHERE id = ?').run(scenario.state, runId);
      if (scenario.definition === null) {
        built.db.prepare('DELETE FROM run_snapshots WHERE run_id = ?').run(runId);
      } else {
        built.db.prepare(`INSERT INTO run_snapshots (run_id, definition, selection) VALUES (?, ?, '{}')
          ON CONFLICT(run_id) DO UPDATE SET definition = excluded.definition`).run(runId, scenario.definition);
      }
      const replacement = new RunManager({ db: built.db, runner: built.runner, evidenceRoot: '/tmp/pixie-recovery-test', selectEngine: () => ({ engine: 'scripted' }) });
      const recovered = replacement.get(runId)!;
      assert.equal(recovered.state, scenario.expected);
      assert.equal(recovered.result, null, 'interrupted execution must not expose an accepted result');
      assert.equal(replacement.resume(runId, recovered.tenant_id).status, 409);
      const failure = JSON.parse(recovered.failure!);
      assert.equal(failure.previousState, scenario.state);
      if (scenario.expected === 'needs_review') {
        assert.equal(failure.outcome, 'unknown');
        assert.equal(failure.recovery, 'reconcile_remote_state');
      }
      // Existing request identity continues pointing to this quarantined run.
      built.db.prepare('UPDATE runs SET idempotency_key = ? WHERE id = ?').run('recovery-key', runId);
      const duplicate = await replacement.create({ tenantId: recovered.tenant_id, automationId: id,
        revision: 1, definition: readDefinition, accountId: recovered.account_id,
        callerId: recovered.caller_id, kind: 'endpoint', input: { memberId: 'DEMO-1001' }, idempotencyKey: 'recovery-key' });
      assert.equal(duplicate.ok, true);
      if (duplicate.ok) { assert.equal(duplicate.reused, true); assert.equal(duplicate.run.id, runId); }
    }
    assert.equal(built.runner.commands.length, commandsBefore, 'recovery and duplicate requests never replay browser actions');
  } finally { await built.shutdown(); built.db.close(); }
});
