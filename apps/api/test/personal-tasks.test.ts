import { test } from "node:test";
import assert from "node:assert/strict";
import { MockPlaidProvider } from "../src/finance.js";
import { TOKENS, testApp, call } from "./helpers.js";

test("tracking requires consent, deduplicates repeated requests, and persists isolated task evidence", async () => {
  const built = await testApp({}, { transactionsProvider: new MockPlaidProvider() });
  try {
    const body = { accountId: "mock-checking", merchant: "PG&E" };
    assert.equal((await call(built.app, TOKENS.client, "POST", "/v1/finance/track", body)).status, 400);
    const first = await call(built.app, TOKENS.client, "POST", "/v1/finance/track", { ...body, confirmed: true });
    assert.equal(first.status, 200);
    assert.equal(first.json.paymentInitiated, false);
    assert.equal((await call(built.app, TOKENS.client, "POST", "/v1/finance/track", { ...body, confirmed: true })).status, 200);
    const tasks = (await call(built.app, TOKENS.client, "GET", "/v1/personal/tasks")).json.tasks as { list: string; synthetic: boolean; evidence: unknown[] }[];
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.list, "Bills");
    assert.equal(tasks[0]!.synthetic, true);
    assert.equal(tasks[0]!.evidence.length, 3);
    assert.deepEqual((await call(built.app, TOKENS.otherTenantClient, "GET", "/v1/personal/tasks")).json.tasks, []);
    assert.equal(built.db.prepare("SELECT count(*) AS n FROM personal_tasks").get()!.n, 1);
  } finally { await built.shutdown(); built.db.close(); }
});
