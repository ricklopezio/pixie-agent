import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiKey } from "../src/auth.js";
import { applyPublishedUsageEstimate, assertUsageBudget, personalUsage, recordProviderUsage, registerPersonalUsage, setUsageBudget, usageTokenCounts } from "../src/personal-usage.js";
import type { UsageRecord } from "../src/personal-usage.js";
import { testApp, TOKENS } from "./helpers.js";
const owner = { keyId: "usage-owner", tenantId: "tenant_demo", role: "owner" as const, name: "Owner" };
const at = "2026-12-13T12:00:00.000Z";
const now = new Date(at);

test("usage reports actual recorded metrics, keeps unknowns null, separates estimates and deduplicates", async () => {
  const built = await testApp();
  try {
    const first = recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "jev-typesafe", sourceId: "actual:one", operation: "classify", kind: "model", at, inputTokens: 120, outputTokens: 0, durationMs: 33 });
    assert.deepEqual(recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "jev-typesafe", sourceId: "actual:one", operation: "classify", kind: "model", at, inputTokens: 99999 }), first);
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "smol", sourceId: "actual:two", operation: "worker", kind: "compute", at, durationMs: 5000, actualCostUsd: .2 });
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "openai", sourceId: "estimate:one", operation: "repair", kind: "model", at, estimatedCostUsd: .01, estimateSource: "configured test rate" });
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "notte", sourceId: "free:reported", operation: "session", kind: "browser", at, actualCostUsd: 0 });
    assert.throws(() => recordProviderUsage(built.db, { tenantId: owner.tenantId, provider: "fake", sourceId: "invalid", operation: "test", kind: "model", estimatedCostUsd: 1 }));
    assert.throws(() => recordProviderUsage(built.db, { tenantId: owner.tenantId, provider: "fake", sourceId: "invalid", operation: "test", kind: "model", inputTokens: -1 }));
    const usage = personalUsage(built.db, owner, now);
    assert.equal(usage.totals.inputTokens, 120); assert.equal(usage.totals.outputTokens, 0); assert.equal(usage.totals.actualCostUsd, .2); assert.equal(usage.totals.estimatedCostUsd, .01 + 120 / 1_000_000 * .042);
    assert.equal(usage.providers.find(row => row.provider === "jev-typesafe")!.actualCostUsd, null);
    assert.equal(usage.providers.find(row => row.provider === "notte")!.actualCostUsd, 0);
    assert.equal(usage.totals.missing.cost, 2); assert.equal(usage.budget.coverage, "incomplete");
    assert.equal(personalUsage(built.db, owner, new Date("2027-01-01T00:00:00Z")).recent.length, 0);
  } finally { await built.shutdown(); built.db.close(); }
});

test("usage isolates tenants and scoped accounts, including tenant-wide entries", async () => {
  const built = await testApp();
  try {
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "notte", sourceId: "account", operation: "session", kind: "browser", at, actualCostUsd: 1 });
    recordProviderUsage(built.db, { tenantId: owner.tenantId, provider: "notte", sourceId: "tenant", operation: "session", kind: "browser", at, actualCostUsd: 5 });
    setUsageBudget(built.db, owner, 10000);
    const scoped = personalUsage(built.db, { ...owner, accountIds: ["acct_demo"] }, now);
    assert.equal(scoped.recent.length, 1); assert.equal(scoped.totals.actualCostUsd, 1); assert.equal(scoped.budget.remainingKnownCents, null);
    assert.equal(personalUsage(built.db, { ...owner, accountIds: [] }, now).recent.length, 0);
    assert.equal(personalUsage(built.db, { ...owner, tenantId: "tenant_other" }, now).recent.length, 0);
    assert.throws(() => recordProviderUsage(built.db, { tenantId: "tenant_other", accountId: "acct_demo", provider: "notte", sourceId: "wrong", operation: "session", kind: "browser", at }));
  } finally { await built.shutdown(); built.db.close(); }
});

test("budget persists on disk and guards observed actual charges without counting estimates as invoices", () => {
  const dir = mkdtempSync(join(tmpdir(), "pixie-usage-"));
  const path = join(dir, "usage.sqlite"); let db = new DatabaseSync(path);
  try {
    setUsageBudget(db, owner, 100);
    recordProviderUsage(db, { tenantId: owner.tenantId, provider: "factory", sourceId: "estimate", operation: "repair", kind: "model", at, estimatedCostUsd: 5, estimateSource: "test configured rate" });
    assert.equal(assertUsageBudget(db, owner, now).allowed, true);
    recordProviderUsage(db, { tenantId: owner.tenantId, provider: "factory", sourceId: "actual", operation: "repair", kind: "model", at, actualCostUsd: 1 });
    assert.throws(() => assertUsageBudget(db, owner, now), /threshold/);
    db.close(); db = new DatabaseSync(path);
    assert.equal(personalUsage(db, owner, now).budget.monthlyBudgetCents, 100);
    assert.throws(() => assertUsageBudget(db, { ...owner, accountIds: [] }, now), /threshold/);
    setUsageBudget(db, owner, 0); assert.throws(() => assertUsageBudget(db, owner, new Date("2027-01-01Z")));
    setUsageBudget(db, owner, null); assert.equal(assertUsageBudget(db, owner, now).allowed, true);
    assert.throws(() => setUsageBudget(db, { ...owner, role: "client" }, 1));
    assert.throws(() => setUsageBudget(db, owner, -1));
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("historical events retain provenance, unknown metrics and exclude offline scripted model calls", async () => {
  const built = await testApp();
  try {
    built.db.exec("CREATE TABLE pge_partner_runs(id TEXT PRIMARY KEY,tenant_id TEXT,account_id TEXT); CREATE TABLE pge_partner_events(run_id TEXT,at TEXT,data TEXT)");
    built.db.prepare("INSERT INTO pge_partner_runs VALUES ('run-test','tenant_demo','acct_demo')").run();
    for (const data of [{ type: "model_call", model: "jev-test", usage: { input_tokens: 50, output_tokens: 0 }, latencyMs: 20 }, { type: "model_call", model: "scripted-offline", usage: {} }, { type: "stage", name: "smol.execute" }, { type: "finished", elapsedMs: 600 }, { type: "repair_proposal", model: "factory-droid" }, { type: "provider_usage", provider: "factory", usage: { input_tokens: 30, output_tokens: 10, factory_credits: .3 } }]) built.db.prepare("INSERT INTO pge_partner_events VALUES ('run-test',?,?)").run(at, JSON.stringify(data));
    const usage = personalUsage(built.db, owner, now);
    assert.equal(usage.providers.length, 3); assert.equal(usage.totals.inputTokens, 80);
    assert.equal(usage.providers.find(row => row.provider === "factory")!.credits, .3);
    assert.equal(usage.providers.find(row => row.provider === "factory")!.actualCostUsd, null);
    assert.equal(usage.providers.find(row => row.provider === "smol")!.durationMs, 600); assert.equal(usage.totals.actualCostUsd, null);
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "jev-typesafe", sourceId: "new:model", runId: "run-test", operation: "browser-decision", kind: "model", at, inputTokens: 50, outputTokens: 0 });
    assert.equal(personalUsage(built.db, owner, now).totals.inputTokens, 80);
  } finally { await built.shutdown(); built.db.close(); }
});

test("usage routes require auth and only owner can explicitly confirm budget updates", async () => {
  const built = await testApp(); const app = Fastify(); registerPersonalUsage(app, built.db);
  createApiKey(built.db, owner.tenantId, "Usage owner", "owner", "test-usage-owner");
  try {
    assert.equal((await app.inject({ method: "GET", url: "/v1/personal/usage" })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/v1/personal/usage", headers: { authorization: `Bearer ${TOKENS.client}` } })).statusCode, 200);
    for (const key of [TOKENS.client, TOKENS.developer]) assert.equal((await app.inject({ method: "POST", url: "/v1/personal/usage/budget", headers: { authorization: `Bearer ${key}` }, payload: { monthlyBudgetCents: 100, confirmed: true } })).statusCode, 403);
    const headers = { authorization: "Bearer test-usage-owner" };
    assert.equal((await app.inject({ method: "POST", url: "/v1/personal/usage/budget", headers, payload: { monthlyBudgetCents: 100 } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/v1/personal/usage/budget", headers, payload: { monthlyBudgetCents: 100, confirmed: true } })).json().budget.monthlyBudgetCents, 100);
    assert.equal((await app.inject({ method: "PUT", url: "/v1/personal/usage/budget", headers, payload: { monthlyBudgetCents: null, confirmed: true } })).statusCode, 200);
  } finally { await app.close(); await built.shutdown(); built.db.close(); }
});

test("token helper accepts only explicit finite nonnegative integer counts", () => {
  assert.deepEqual(usageTokenCounts({ input_tokens: 0, output_tokens: 20 }), { inputTokens: 0, outputTokens: 20 });
  assert.deepEqual(usageTokenCounts({ prompt_tokens: 12, completion_tokens: 3 }), { inputTokens: 12, outputTokens: 3 });
  assert.deepEqual(usageTokenCounts({ input_tokens: "20", output_tokens: -1, secret: "discard" }), { inputTokens: null, outputTokens: null });
});


test("published estimates require recorded units and keep browser/VM components explicitly partial", () => {
  const base: UsageRecord = { id: "r", sourceId: "r", runId: "run", accountId: "acct_demo", provider: "smol", operation: "worker-execution-attempt", kind: "compute", model: null, at, calls: 1, inputTokens: null, outputTokens: null, durationMs: 120000, actualCostUsd: null, estimatedCostUsd: null, credits: null, estimateSource: null, source: "test-metadata" };
  // Worker execution time alone does not establish machine lifetime or even successful creation.
  assert.equal(applyPublishedUsageEstimate(base).estimatedCostUsd, null);
  const minimum = applyPublishedUsageEstimate({ ...base, machineExecuted: true });
  assert.equal(minimum.estimatedCostUsd, .04 / 60);
  assert.equal(minimum.estimateDetails?.coverage, "minimum");
  assert.ok(minimum.estimateDetails?.exclusions.includes("Additional running time is unknown"));
  const lifecycle = applyPublishedUsageEstimate({ ...base, lifecycleDurationMs: 120000 });
  assert.equal(lifecycle.estimatedCostUsd, 120000 / 3600000 * .04);
  assert.equal(lifecycle.estimateDetails?.sourceUrl, "https://www.smolmachines.com/pricing");
  const short = applyPublishedUsageEstimate({ ...base, lifecycleDurationMs: 100 });
  assert.equal(short.estimatedCostUsd, .04 / 60);
  const browser = applyPublishedUsageEstimate({ ...base, provider: "notte", kind: "browser", observedDurationMs: 60000 });
  assert.equal(browser.estimatedCostUsd, 60000 / 3600000 * .01);
  assert.equal(browser.estimateDetails?.coverage, "component");
  assert.ok(browser.estimateDetails?.exclusions.includes("Proxies and bandwidth"));
  assert.equal(applyPublishedUsageEstimate({ ...base, provider: "notte" }).estimatedCostUsd, null);
  assert.equal(applyPublishedUsageEstimate({ ...base, provider: "notte", observedDurationMs: NaN }).estimatedCostUsd, null);
  assert.equal(applyPublishedUsageEstimate({ ...base, provider: "jev-typesafe", outputTokens: 0 }).estimatedCostUsd, null);
  assert.equal(applyPublishedUsageEstimate({ ...base, provider: "jev-typesafe", inputTokens: 1000000 }).estimatedCostUsd, .042);
  const openai = applyPublishedUsageEstimate({ ...base, provider: "openai", model: "gpt-5.4-mini", inputTokens: 1000000, outputTokens: 1000000 });
  assert.equal(openai.estimatedCostUsd, 5.25); assert.equal(openai.actualCostUsd, null);
  assert.equal(openai.estimateDetails?.rateUsd, null);
  assert.equal(applyPublishedUsageEstimate({ ...base, provider: "openai", model: "unknown", inputTokens: 100 }).estimatedCostUsd, null);
});

test("spend estimate uses actual-or-estimate per row without double counting and reports excluded coverage", async () => {
  const built = await testApp();
  try {
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "test-provider", sourceId: "actual-and-estimate", operation: "test", kind: "api", at, actualCostUsd: 2, estimatedCostUsd: 3, estimateSource: "test rate" });
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "jev-typesafe", sourceId: "token-rate", operation: "classify", kind: "model", at, inputTokens: 1000000 });
    recordProviderUsage(built.db, { tenantId: owner.tenantId, accountId: "acct_demo", provider: "factory", sourceId: "unpriced", operation: "repair", kind: "model", at, credits: 1 });
    setUsageBudget(built.db, owner, 1000);
    const report = personalUsage(built.db, owner, now);
    assert.equal(report.spend.amountUsd, 2.042);
    assert.equal(report.spend.actualComponentUsd, 2);
    assert.equal(report.spend.estimatedComponentUsd, .042);
    assert.equal(report.spend.coverage.pricedRecords, 2); assert.equal(report.spend.coverage.unpricedRecords, 1);
    assert.equal(report.budget.estimatedSpendUsd, 2.042); assert.equal(report.budget.remainingEstimatedCents, 796);
    assert.equal(report.providers.find(row => row.provider === "test-provider")!.spendUsd, 2);
    assert.equal(report.providers.find(row => row.provider === "factory")!.estimatedCostUsd, null);
    assert.ok(report.spend.rateSources.some(source => source.provider === "jev-typesafe"));
  } finally { await built.shutdown(); built.db.close(); }
});
