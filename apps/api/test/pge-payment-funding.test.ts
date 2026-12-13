import type { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { validateDefinition, type AutomationDefinition } from "@gateway/definition";
import { PgeDemo } from "../src/pge-demo.js";
import { FUNDING_OPTIONS, isSandboxPaymentDefinition, paymentDefinition, receiptText } from "../src/pge-payment-definition.js";
import { TOKENS, testApp } from "./helpers.js";
import type { Principal } from "../src/auth.js";

const principal: Principal = {keyId: "owner-test", tenantId: "tenant_demo", role: "owner", name: "Owner"};
const client: Principal = {keyId: "client-test", tenantId: "tenant_demo", role: "client", name: "Client"};
const tracing = {configured: true, start: () => undefined, flush: async () => undefined};
const CHECKING = "Demo checking 0000"; const BUSINESS = "Demo Business card 1001";
const business = {amountCents: 19218, limitCents: 20000, funding: BUSINESS, totalCents: 19368, confirmed: true as const};
function seedReview(db: DatabaseSync, account = "acct_demo") {
  const id = randomUUID();
  db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,result,created_at) VALUES (?,'tenant_demo',?,'unpaid','completed',?,?)").run(id, account, JSON.stringify({verified: true, synthetic: true, facts: {"Amount due": "$192.18", "Due date": "2026-12-20", Autopay: "Disabled", "Payment status": "Not scheduled"}}), new Date().toISOString());
  return id;
}
async function withService(run: (service: PgeDemo, db: DatabaseSync) => Promise<void> | void) {
  const built = await testApp();
  const service = new PgeDemo({db: built.db, baseUrl: "https://pixie.example", evidenceRoot: tmpdir(), tracing});
  try { await run(service, built.db); } finally { await service.close(); await built.shutdown(); built.db.close(); }
}
const pageText = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#38;|&amp;/g, "&").replace(/\s+/g, " ");
const textChecks = (definition: AutomationDefinition) => definition.checkpoints[0]!.precondition!.filter(condition => condition.kind === "textPresent").map(condition => (condition as {text: string}).text);

test("the remote write gate accepts each whitelisted synthetic method and nothing else", () => {
  const id = randomUUID(); const token = "a".repeat(43);
  assert.equal(receiptText(id), `SIMULATED PG&E payment ${id} posted: $192.18 from Demo checking 0000`);
  assert.deepEqual(paymentDefinition("https://pixie.example", id, token, 2), paymentDefinition("https://pixie.example", id, token, 2, CHECKING));
  for (const option of FUNDING_OPTIONS) {
    const definition = paymentDefinition("https://pixie.example", id, token, 2, option.label);
    assert.equal(validateDefinition(definition).ok, true);
    assert.equal(isSandboxPaymentDefinition(definition), true);
  }
  assert.throws(() => paymentDefinition("https://pixie.example", id, token, 2, "Bank 4111111111111111"));
  assert.throws(() => receiptText(id, "Real Visa 4242"));
  const card = paymentDefinition("https://pixie.example", id, token, 2, BUSINESS);
  const forged = structuredClone(card);
  (forged.checkpoints[0]!.precondition![2] as {text: string}).text = "Funding: Real card 4111";
  assert.equal(isSandboxPaymentDefinition(forged), false);
});

test("a selected card persists, binds its fixed fee into the cap, and wrong funding is refused at approval", () => withService(service => {
  const db = service.payments.db;
  assert.throws(() => service.payments.prepare(principal, seedReview(db), 20000, {fundingId: "acct-4111111111111111"}), /Unsupported/);
  const review = seedReview(db);
  const draft = service.payments.prepare(client, review, 20000);
  assert.equal(draft.funding, CHECKING); assert.equal(draft.fee_cents, 0); assert.equal(draft.total_cents, 19218);
  const chosen = service.payments.selectFunding(client, draft.id, "demo-business-card-1001");
  assert.equal(chosen.state, "awaiting_approval"); assert.equal(chosen.approved_by, null);
  assert.equal(service.payments.prepare(client, review, 20000).funding, BUSINESS, "re-preparing without a choice keeps the saved method");
  const saved = service.payments.get(principal, draft.id);
  assert.deepEqual([saved.funding, saved.fundingId, saved.fee_cents, saved.total_cents, saved.payment_date], [BUSINESS, "demo-business-card-1001", 150, 19368, new Date().toISOString().slice(0, 10)]);
  assert.throws(() => service.payments.approve(client, draft.id, business), /Studio/);
  assert.throws(() => service.payments.approve(principal, draft.id, {...business, funding: CHECKING}), /exact/);
  assert.throws(() => service.payments.approve(principal, draft.id, {...business, funding: "Demo Personal card 2002"}), /exact/);
  assert.throws(() => service.payments.approve(principal, draft.id, {...business, fundingId: "demo-checking-0000"}), /exact/);
  assert.throws(() => service.payments.approve(principal, draft.id, {amountCents: 19218, limitCents: 20000, funding: BUSINESS, confirmed: true}), /exact/, "a fee-bearing method must name the total");
  assert.throws(() => service.payments.approve(principal, draft.id, {...business, totalCents: 19218}), /exact/);
  assert.throws(() => service.payments.approve(principal, draft.id, {...business, feeCents: 0}), /exact/);
  assert.throws(() => service.payments.approve(principal, draft.id, {...business, paymentDate: "2026-12-20"}), /exact/);
  service.payments.prepare(principal, review, 19300);
  assert.throws(() => service.payments.approve(principal, draft.id, {...business, limitCents: 19300}), /Spending/, "the cap must cover amount plus fee");
  service.payments.prepare(principal, review, 20000);
  assert.equal(service.payments.get(principal, draft.id).state, "awaiting_approval");
  const approved = service.payments.approve(principal, draft.id, {...business, fundingId: "demo-business-card-1001", feeCents: 150, paymentDate: saved.payment_date!});
  assert.equal(approved.state, "approved"); assert.equal(approved.funding, BUSINESS);
}));

test("the funding choice cannot change once approved, executing, or posted, and tampering voids the approval", () => withService(service => {
  const db = service.payments.db; const review = seedReview(db);
  const draft = service.payments.prepare(principal, review, 20000, {fundingId: "demo-business-card-1001"});
  service.payments.approve(principal, draft.id, business);
  assert.throws(() => service.payments.selectFunding(client, draft.id, "demo-personal-card-2002"), /cannot change/);
  assert.throws(() => service.payments.prepare(client, review, 20000, {fundingId: "demo-checking-0000"}), /cannot change/);
  assert.equal(service.payments.selectFunding(client, draft.id, "demo-business-card-1001").state, "approved", "re-selecting the approved method is a no-op");
  for (const [column, value] of [["funding", CHECKING], ["fee_cents", 0], ["payment_date", "2026-12-12"], ["payment_date", null]] as const) {
    const original = db.prepare(`SELECT ${column} AS value FROM pge_payment_intents WHERE id=?`).get(draft.id) as {value: unknown};
    db.prepare(`UPDATE pge_payment_intents SET ${column}=? WHERE id=?`).run(value, draft.id);
    assert.throws(() => service.payments.begin(principal, draft.id, randomUUID()), `tampered ${column} must not execute`);
    db.prepare(`UPDATE pge_payment_intents SET ${column}=? WHERE id=?`).run(original.value as string | number, draft.id);
  }
  const execution = service.payments.begin(principal, draft.id, randomUUID());
  assert.throws(() => service.payments.selectFunding(principal, draft.id, "demo-checking-0000"), /cannot change/);
  const receipt = service.payments.submit(draft.id, execution.token);
  assert.deepEqual([receipt.funding, receipt.amount_cents, receipt.fee_cents, receipt.total_cents], [BUSINESS, 19218, 150, 19368]);
  assert.equal(service.payments.submit(draft.id, execution.token).id, receipt.id);
  const portal = pageText(service.payments.portal(draft.id, execution.token));
  assert.ok(portal.includes(receiptText(draft.id, BUSINESS)));
  assert.equal(service.payments.verifyReceipt(draft.id, [{text: receiptText(draft.id, BUSINESS), fields: {id: receipt.id}}]).verified, true);
  assert.throws(() => service.payments.verifyReceipt(draft.id, [{text: receiptText(draft.id), fields: {id: receipt.id}}]), /does not match/);
  service.payments.finish(draft.id);
  assert.throws(() => service.payments.selectFunding(principal, draft.id, "demo-checking-0000"), /cannot change/);
  assert.throws(() => service.payments.prepare(principal, seedReview(db), 20000, {fundingId: "demo-checking-0000"}), /cannot change/);
  assert.equal(service.payments.prepare(principal, seedReview(db), 20000).id, draft.id, "duplicate protection still returns the one paid intent");
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM pge_payment_receipts").get() as {count: number}).count, 1);
}));

test("changing method after an expired approval discards it; the browser definition for another method stops before clicking", () => withService(service => {
  const db = service.payments.db;
  const draft = service.payments.prepare(principal, seedReview(db), 20000);
  service.payments.approve(principal, draft.id, {amountCents: 19218, limitCents: 20000, funding: CHECKING, confirmed: true});
  db.prepare("UPDATE pge_payment_intents SET state='needs_review',expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(draft.id);
  const changed = service.payments.selectFunding(client, draft.id, "demo-personal-card-2002");
  assert.deepEqual([changed.state, changed.approved_by, changed.expires_at, service.payments.raw(draft.id)!.approval_hash], ["awaiting_approval", null, null, null]);
  assert.throws(() => service.payments.begin(principal, draft.id, randomUUID()));
  service.payments.approve(principal, draft.id, {amountCents: 19218, limitCents: 20000, funding: "Demo Personal card 2002", totalCents: 19368, confirmed: true});
  const execution = service.payments.begin(principal, draft.id, randomUUID());
  const page = pageText(service.payments.portal(draft.id, execution.token)).toLowerCase();
  const card = paymentDefinition("https://pixie.example", draft.id, execution.token, 2, "Demo Personal card 2002");
  const legacy = paymentDefinition("https://pixie.example", draft.id, execution.token, 2);
  assert.ok(textChecks(card).every(text => page.includes(text.toLowerCase())));
  assert.ok(!textChecks(legacy).every(text => page.includes(text.toLowerCase())), "a checking-only definition must not match a card-approved page");
}));

test("the rolling daily cap counts the synthetic fee, and a stale payment date must be re-reviewed", () => withService(service => {
  const db = service.payments.db;
  const draft = service.payments.prepare(principal, seedReview(db), 20000, {fundingId: "demo-business-card-1001"});
  db.prepare("UPDATE pge_payment_intents SET payment_date='2026-01-01' WHERE id=?").run(draft.id);
  assert.throws(() => service.payments.approve(principal, draft.id, business), /date changed/);
  assert.equal(service.payments.get(principal, draft.id).payment_date, new Date().toISOString().slice(0, 10));
  db.prepare("INSERT INTO pge_payment_receipts VALUES ('seed','other-intent','tenant_demo','other-account','previous-bill',80700,'Demo checking 0000','USD',?)").run(new Date().toISOString());
  assert.throws(() => service.payments.approve(principal, draft.id, business), /Spending/, "$807.00 + $193.68 exceeds $1,000 even though $192.18 alone fits");
  service.payments.selectFunding(principal, draft.id, "demo-checking-0000");
  assert.equal(service.payments.approve(principal, draft.id, {amountCents: 19218, limitCents: 20000, funding: CHECKING, confirmed: true}).state, "approved");
}));

test("HTTP routes list fixed methods, accept only whitelisted IDs, and keep the legacy approval body working", async () => {
  const data = await testApp();
  const service = new PgeDemo({db: data.db, baseUrl: "https://pixie.example", evidenceRoot: tmpdir(), tracing});
  const server = await testApp({}, {pgeDemo: service});
  const call = (method: "GET" | "POST", url: string, payload?: unknown, token = TOKENS.developer) => server.app.inject({method, url, payload: payload as object, headers: {authorization: `Bearer ${token}`}});
  try {
    const options = (await call("GET", "/v1/personal/pge/funding-options")).json().fundingOptions as {id: string; label: string; feeCents: number; totalCents: number}[];
    assert.deepEqual(options.map(option => [option.id, option.feeCents, option.totalCents]), [["demo-checking-0000", 0, 19218], ["demo-business-card-1001", 150, 19368], ["demo-personal-card-2002", 150, 19368]]);
    const review = seedReview(data.db);
    assert.equal((await call("POST", "/v1/personal/pge/payments", {reviewRunId: review, limitCents: 20000, fundingId: "4111111111111111"}, TOKENS.client)).statusCode, 400);
    assert.equal((await call("POST", "/v1/personal/pge/payments", {reviewRunId: review, limitCents: 20000, cardNumber: "4111111111111111"}, TOKENS.client)).statusCode, 400);
    const prepared = await call("POST", "/v1/personal/pge/payments", {reviewRunId: review, limitCents: 20000}, TOKENS.client);
    assert.equal(prepared.statusCode, 200); const id = prepared.json().id as string;
    assert.equal((await call("POST", `/v1/personal/pge/payments/${id}/funding`, {fundingId: "demo-business-card-1001", routing: "021000021"}, TOKENS.client)).statusCode, 400);
    assert.equal((await call("POST", `/v1/personal/pge/payments/${id}/funding`, {fundingId: "demo-business-card-1001"}, TOKENS.otherTenantClient)).statusCode, 409);
    const selected = await call("POST", `/v1/personal/pge/payments/${id}/funding`, {fundingId: "demo-business-card-1001"}, TOKENS.client);
    assert.equal(selected.json().funding, BUSINESS);
    assert.equal((await call("POST", `/v1/personal/pge/payments/${id}/approve`, business, TOKENS.client)).statusCode, 403);
    assert.equal((await call("POST", `/v1/personal/pge/payments/${id}/approve`, {...business, funding: "Visa 4111111111111111"})).statusCode, 400);
    assert.equal((await call("POST", `/v1/personal/pge/payments/${id}/approve`, {amountCents: 19218, limitCents: 20000, funding: CHECKING, confirmed: true})).statusCode, 409);
    assert.equal((await call("POST", `/v1/personal/pge/payments/${id}/approve`, business)).json().state, "approved");
    assert.equal((await call("POST", `/v1/personal/pge/payments/${id}/funding`, {fundingId: "demo-checking-0000"}, TOKENS.client)).statusCode, 409);
    const legacyReview = seedReview(data.db, "acct_legacy");
    const legacy = (await call("POST", "/v1/personal/pge/payments", {reviewRunId: legacyReview, limitCents: 20000}, TOKENS.client)).json();
    assert.equal((await call("POST", `/v1/personal/pge/payments/${legacy.id}/approve`, {amountCents: 19218, limitCents: 20000, funding: CHECKING, confirmed: true})).json().state, "approved");
  } finally { await service.close(); await server.shutdown(); server.db.close(); await data.shutdown(); data.db.close(); }
});
test("an approval stored before funding choices existed still executes under its original hash after the upgrade", async () => {
  const built = await testApp();
  const db = built.db; const id = randomUUID(); const expires = new Date(Date.now() + 600_000).toISOString();
  db.exec(`CREATE TABLE pge_payment_intents (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, review_run_id TEXT NOT NULL, bill_key TEXT NOT NULL,
    amount_cents INTEGER NOT NULL, limit_cents INTEGER NOT NULL, currency TEXT NOT NULL, funding TEXT NOT NULL, state TEXT NOT NULL,
    approved_by TEXT, approved_at TEXT, expires_at TEXT, approval_hash TEXT, active_run_id TEXT, token_hash TEXT, token_expires_at TEXT, created_at TEXT NOT NULL, UNIQUE(tenant_id,account_id,bill_key))`);
  const legacyHash = createHash("sha256").update(JSON.stringify([id, "tenant_demo", "acct_demo", "synthetic-PGE-2026-12", "review", 19218, 20000, "USD", CHECKING, expires])).digest("hex");
  db.prepare("INSERT INTO pge_payment_intents (id,tenant_id,account_id,review_run_id,bill_key,amount_cents,limit_cents,currency,funding,state,approved_by,approved_at,expires_at,approval_hash,created_at) VALUES (?,'tenant_demo','acct_demo','review','synthetic-PGE-2026-12',19218,20000,'USD',?,'approved','owner-test',?,?,?,?)").run(id, CHECKING, new Date().toISOString(), expires, legacyHash, new Date().toISOString());
  const service = new PgeDemo({db, baseUrl: "https://pixie.example", evidenceRoot: tmpdir(), tracing});
  try {
    const row = service.payments.raw(id)!;
    assert.deepEqual([row.fee_cents, row.payment_date], [0, null]);
    const execution = service.payments.begin(principal, id, randomUUID());
    const receipt = service.payments.submit(id, execution.token);
    assert.equal(service.payments.verifyReceipt(id, [{text: receiptText(id), fields: {id: receipt.id}}]).verified, true);
  } finally { await service.close(); await built.shutdown(); db.close(); }
});
