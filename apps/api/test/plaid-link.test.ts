import assert from "node:assert/strict";
import Fastify from "fastify";
import { test } from "node:test";
import { AccountSecrets } from "../src/account-secrets.js";
import { PlaidSandboxLink, registerPlaidLinkRoutes } from "../src/plaid-link.js";
import { testApp, TOKENS } from "./helpers.js";
import { JevTaskClassifier } from "../src/jev-classifier.js";

const principal = { keyId: "owner-link", tenantId: "tenant_demo", role: "developer" as const, name: "Test" };
test("Sandbox Link binds owner/account, stores encrypted token, seeds real Sandbox API and scopes transactions", async () => {
  const built = await testApp();
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body)); calls.push({ path, body });
    const result = path === "/link/token/create" ? { link_token: "link-sandbox-test", expiration: new Date(Date.now() + 3600000).toISOString() }
      : path === "/item/public_token/exchange" ? { access_token: "access-sandbox-private" }
      : path === "/accounts/get" ? { accounts: [{ account_id: "bank-test", name: "Sandbox checking", mask: "0000", subtype: "checking" }] }
      : path === "/transactions/get" ? { total_transactions: 2, transactions: [{ transaction_id: "t1", account_id: "bank-test", merchant_name: "PG&E", name: "PG&E", amount: 100, date: "2026-11-08", iso_currency_code: "USD", pending: false }, { transaction_id: "t2", account_id: "other-bank", name: "Other", amount: 100, date: "2026-11-08", iso_currency_code: "USD", pending: false }] } : {};
    return new Response(JSON.stringify(result), { status: 200 });
  };
  const secrets = new AccountSecrets(built.db, "a".repeat(64), true);
  const service = new PlaidSandboxLink(built.db, { clientId: "test-client", secret: "test-secret" }, secrets, fetcher);
  try {
    const link = await service.create(principal, "acct_demo");
    await assert.rejects(service.exchange({ ...principal, tenantId: "tenant_other" }, { requestId: link.requestId, publicToken: "public-sandbox-test", bankAccountId: "bank-test" }));
    await assert.rejects(service.exchange(principal, { requestId: link.requestId, publicToken: "public-production-no", bankAccountId: "bank-test" }));
    const result = await service.exchange(principal, { requestId: link.requestId, publicToken: "public-sandbox-test", seedDemo: true });
    assert.equal(result.demoTransactionsSeeded, false);
    assert.equal(result.demoTransactionSeedRequestAccepted, true);
    assert.equal(result.demoTransactionsStatus, "pending");
    assert.equal(JSON.stringify(result).includes("access-sandbox-private"), false);
    const stored = built.db.prepare("SELECT value FROM service_secrets WHERE namespace='plaid-sandbox'").get() as { value: string };
    assert.ok(stored.value.startsWith("pixie:secret:v1:"));
    assert.equal(stored.value.includes("access-sandbox-private"), false);
    assert.deepEqual(secrets.load(principal.tenantId, "acct_demo"), {});
    const tx = await service.transactions(new Date(), principal);
    assert.equal(tx.length, 1); assert.equal(tx[0]!.accountId, "acct_demo");
    assert.equal(service.connections({ ...principal, tenantId: "tenant_other" }).length, 0);
    assert.equal(service.connections({ ...principal, accountIds: [] }).length, 0);
    assert.equal((calls.find(call => call.path === "/sandbox/transactions/create")!.body.transactions as unknown[]).length, 9);
    await assert.rejects(service.exchange(principal, { requestId: link.requestId, publicToken: "public-sandbox-test", bankAccountId: "bank-test" }));
    await assert.rejects(service.transactions(new Date()));
    await assert.rejects(service.create({ ...principal, accountIds: [] }, "acct_demo"));
  } finally { await built.shutdown(); built.db.close(); }
});

test("Plaid Link routes reject client role and require auth", async () => {
  const built = await testApp();
  const app = Fastify();
  registerPlaidLinkRoutes(app, built.db);
  try {
    assert.equal((await app.inject({ method: "POST", url: "/v1/finance/plaid/link", payload: { accountId: "acct_demo" } })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/v1/finance/plaid/link", headers: { authorization: `Bearer ${TOKENS.client}` }, payload: { accountId: "acct_demo" } })).statusCode, 403);
  } finally { await app.close(); await built.shutdown(); built.db.close(); }
});

test("Jev classifier validates choice/probabilities, bounds shared metadata and falls back on uncertain or invalid output", async () => {
  let captured = "";
  const response = (choice = "Bills", confidence = .95) => ({ model: "jev-test", answers: { list: { choice, confidence, probabilities: { Bills: .95, Work: .02, Travel: .01, "Needs review": .02 } } } });
  const classifier = new JevTaskClassifier("private-key", "jev-test", async (_url, init) => { captured = String(init?.body); return new Response(JSON.stringify(response())); });
  assert.equal((await classifier.classify({ merchant: "PG&E", frequency: "monthly" })).list, "Bills");
  assert.equal(captured.includes("private-key"), false);
  assert.equal(captured.includes("accountId"), false);
  for (const invalid of [response("Bills", .3), response("Not permitted"), { answers: {} }]) {
    const classifier = new JevTaskClassifier("test", "jev-test", async () => new Response(JSON.stringify(invalid)));
    assert.equal((await classifier.classify({ merchant: "Ambiguous" })).list, "Needs review");
  }
  const offline = new JevTaskClassifier("test", "jev-test", async () => { throw new Error("provider down"); });
  assert.equal((await offline.classify({ merchant: "PG&E" })).needsReview, true);
});

test("uncertain Jev suggestion is persisted as review with provenance and never authorizes payment", async () => {
  const { MockPlaidProvider } = await import("../src/finance.js");
  const { initializePersonalTasks, trackBill } = await import("../src/personal-tasks.js");
  const built = await testApp();
  const provider = new MockPlaidProvider() as import("../src/finance.js").TransactionsProvider;
  provider.classifier = { async classify() { return { list: "Needs review", confidence: .4, source: "jev", model: "test", needsReview: true }; } };
  try {
    initializePersonalTasks(built.db);
    await assert.rejects(trackBill(built.db, provider, principal, { accountId: "mock-checking", merchant: "PG&E", confirmed: false }));
    const result = await trackBill(built.db, provider, principal, { accountId: "mock-checking", merchant: "PG&E", confirmed: true });
    assert.equal(result.task?.list, "Needs review");
    assert.equal(result.task?.classification.needsReview, true);
    assert.equal(result.task?.evidence.length, 3);
    assert.equal(result.paymentInitiated, false);
  } finally { await built.shutdown(); built.db.close(); }
});


test("Sandbox exchange refuses implicit multi-account selection", async () => {
  const built = await testApp();
  const service = new PlaidSandboxLink(built.db, { clientId: "test", secret: "test" }, new AccountSecrets(built.db, "c".repeat(64), true), async url => {
    const path = new URL(String(url)).pathname;
    const result = path === "/link/token/create" ? { link_token: "link-sandbox-test", expiration: new Date(Date.now() + 3600000).toISOString() }
      : path === "/item/public_token/exchange" ? { access_token: "access-sandbox-test" }
      : { accounts: ["one", "two"].map(id => ({ account_id: id, name: id, mask: "0000", subtype: "checking" })) };
    return new Response(JSON.stringify(result));
  });
  try {
    const link = await service.create(principal, "acct_demo");
    await assert.rejects(service.exchange(principal, { requestId: link.requestId, publicToken: "public-sandbox-test" }));
    assert.equal(service.connections(principal).length, 0);
    assert.equal(built.db.prepare("SELECT 1 FROM account_secrets WHERE ref='plaidSandboxAccessToken'").get(), undefined);
  } finally { await built.shutdown(); built.db.close(); }
});

test("owner disconnect calls provider revocation before removing scoped secrets and preserves tasks", async () => {
  const built = await testApp();
  const owner = { ...principal, role: "owner" as const };
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const secrets = new AccountSecrets(built.db, "d".repeat(64), true);
  const service = new PlaidSandboxLink(built.db, { clientId: "test", secret: "test" }, secrets, async (url, init) => {
    const path = new URL(String(url)).pathname; const body = JSON.parse(String(init?.body)); calls.push({ path, body });
    const data = path === "/link/token/create" ? { link_token: "link-sandbox-test", expiration: new Date(Date.now() + 3600000).toISOString() }
      : path === "/item/public_token/exchange" ? { access_token: "access-sandbox-revoke" }
      : path === "/accounts/get" ? { accounts: [{ account_id: "bank-test", name: "Test", mask: "0000", subtype: "checking" }] }
      : { request_id: "removed-test" };
    return new Response(JSON.stringify(data));
  });
  try {
    const link = await service.create(owner, "acct_demo");
    await service.exchange(owner, { requestId: link.requestId, publicToken: "public-sandbox-test" });
    const { initializePersonalTasks } = await import("../src/personal-tasks.js"); initializePersonalTasks(built.db);
    built.db.prepare("INSERT INTO personal_responsibilities VALUES ('preserved-responsibility','tenant_demo','acct_demo','PG&E','USD','Bills','monthly',1,?)").run(new Date().toISOString());
    built.db.prepare("INSERT INTO personal_tasks VALUES ('preserved-task','tenant_demo','preserved-responsibility','2026-12','Check bill','next_action','[]',?)").run(new Date().toISOString());
    secrets.storeService(owner.tenantId, "acct_demo", "unrelated-service", "keep-this");
    const pending = await service.create(owner, "acct_demo");
    await assert.rejects(service.disconnect(principal, "acct_demo", true));
    await assert.rejects(service.disconnect(owner, "acct_demo", false));
    await assert.rejects(service.disconnect({ ...owner, tenantId: "tenant_other" }, "acct_demo", true));
    await assert.rejects(service.disconnect({ ...owner, accountIds: [] }, "acct_demo", true));
    assert.equal(calls.filter(call => call.path === "/item/remove").length, 0);
    const result = await service.disconnect(owner, "acct_demo", true);
    assert.equal(result.disconnected, true); assert.equal(result.preservedTasks, true);
    assert.equal(calls.filter(call => call.path === "/item/remove").length, 1);
    assert.equal(calls.at(-1)!.body.access_token, "access-sandbox-revoke");
    assert.equal(service.connections(owner).length, 0);
    assert.equal(secrets.loadService(owner.tenantId, "acct_demo", "plaid-sandbox"), undefined);
    assert.equal(secrets.loadService(owner.tenantId, "acct_demo", "unrelated-service"), "keep-this");
    assert.ok(built.db.prepare("SELECT 1 FROM personal_tasks WHERE id='preserved-task'").get());
    await assert.rejects(service.exchange(owner, { requestId: pending.requestId, publicToken: "public-sandbox-replay" }));
    assert.equal((await service.disconnect(owner, "acct_demo", true)).alreadyDisconnected, true);
    assert.equal(calls.filter(call => call.path === "/item/remove").length, 1);
  } finally { await built.shutdown(); built.db.close(); }
});

test("failed Plaid revocation retains local connection and encrypted token and can be retried", async () => {
  const built = await testApp(); const owner = { ...principal, role: "owner" as const }; let fail = true;
  const secrets = new AccountSecrets(built.db, "e".repeat(64), true);
  const service = new PlaidSandboxLink(built.db, { clientId: "test", secret: "test" }, secrets, async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/item/remove") return new Response(JSON.stringify(fail ? { error_code: "API_ERROR" } : { error_code: "ITEM_NOT_FOUND" }), { status: fail ? 500 : 400 });
    const data = path === "/link/token/create" ? { link_token: "link-sandbox-test", expiration: new Date(Date.now() + 3600000).toISOString() }
      : path === "/item/public_token/exchange" ? { access_token: "access-sandbox-retry" }
      : { accounts: [{ account_id: "bank-test", name: "Test", mask: "0000", subtype: "checking" }] };
    return new Response(JSON.stringify(data));
  });
  try {
    const link = await service.create(owner, "acct_demo"); await service.exchange(owner, { requestId: link.requestId, publicToken: "public-sandbox-test" });
    await assert.rejects(service.disconnect(owner, "acct_demo", true));
    assert.equal(service.connections(owner).length, 1);
    assert.equal(secrets.loadService(owner.tenantId, "acct_demo", "plaid-sandbox"), "access-sandbox-retry");
    fail = false; assert.equal((await service.disconnect(owner, "acct_demo", true)).disconnected, true);
  } finally { await built.shutdown(); built.db.close(); }
});

test("disconnect endpoint requires an owner and explicit confirmation", async () => {
  const built = await testApp(); const app = Fastify(); registerPlaidLinkRoutes(app, built.db);
  const { createApiKey } = await import("../src/auth.js"); createApiKey(built.db, "tenant_demo", "Disconnect owner", "owner", "test-disconnect-owner");
  try {
    for (const key of [TOKENS.client, TOKENS.developer]) assert.equal((await app.inject({ method: "POST", url: "/v1/finance/plaid/disconnect", headers: { authorization: `Bearer ${key}` }, payload: { accountId: "acct_demo", confirmed: true } })).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/v1/finance/plaid/disconnect", headers: { authorization: "Bearer test-disconnect-owner" }, payload: { accountId: "acct_demo" } })).statusCode, 400);
  } finally { await app.close(); await built.shutdown(); built.db.close(); }
});
