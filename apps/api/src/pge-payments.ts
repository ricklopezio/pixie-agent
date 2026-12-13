import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Principal } from "./auth.js";
import { canAccessAccount } from "./auth.js";
import { PAYMENT_LABEL, receiptText } from "./pge-payment-definition.js";

export const PAYMENT_CEILING_CENTS = 20_000;
export const DAILY_CEILING_CENTS = 100_000;
const AMOUNT = 19_218;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const timestamp = () => new Date().toISOString();
export interface PaymentIntent {
  id: string; tenant_id: string; account_id: string; review_run_id: string; bill_key: string;
  amount_cents: number; limit_cents: number; currency: string; funding: string; state: string;
  approved_by: string | null; approved_at: string | null; expires_at: string | null; approval_hash: string | null;
  active_run_id: string | null; token_hash: string | null; token_expires_at: string | null; created_at: string;
}
function approvalHash(row: PaymentIntent) {
  return hash(JSON.stringify([row.id, row.tenant_id, row.account_id, row.bill_key, row.review_run_id, row.amount_cents, row.limit_cents, row.currency, row.funding, row.expires_at]));
}
export class PgePayments {
  constructor(readonly db: DatabaseSync, private readonly onEvent?: (id: string, event: string, auditId: string) => void) {
    db.exec(`CREATE TABLE IF NOT EXISTS pge_payment_intents (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, review_run_id TEXT NOT NULL, bill_key TEXT NOT NULL,
      amount_cents INTEGER NOT NULL, limit_cents INTEGER NOT NULL, currency TEXT NOT NULL, funding TEXT NOT NULL, state TEXT NOT NULL,
      approved_by TEXT, approved_at TEXT, expires_at TEXT, approval_hash TEXT, active_run_id TEXT, token_hash TEXT, token_expires_at TEXT, created_at TEXT NOT NULL,
      UNIQUE(tenant_id,account_id,bill_key));
      CREATE TABLE IF NOT EXISTS pge_payment_receipts (id TEXT PRIMARY KEY, intent_id TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL,
      bill_key TEXT NOT NULL, amount_cents INTEGER NOT NULL, funding TEXT NOT NULL, currency TEXT NOT NULL, posted_at TEXT NOT NULL, UNIQUE(tenant_id,account_id,bill_key));
      CREATE TABLE IF NOT EXISTS pge_payment_audit (intent_id TEXT NOT NULL, at TEXT NOT NULL, event TEXT NOT NULL, actor TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pge_payment_repairs (failed_run_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, intent_id TEXT NOT NULL, new_run_id TEXT, old_label TEXT NOT NULL, new_label TEXT NOT NULL, state TEXT NOT NULL, model TEXT NOT NULL, evaluation TEXT);
      CREATE TABLE IF NOT EXISTS pge_payment_skills (tenant_id TEXT PRIMARY KEY, version INTEGER NOT NULL, verified_run_id TEXT NOT NULL);`);
    db.prepare("UPDATE pge_payment_intents SET state=CASE WHEN EXISTS(SELECT 1 FROM pge_payment_receipts r WHERE r.intent_id=pge_payment_intents.id) THEN 'paid' ELSE 'needs_review' END,token_hash=NULL,active_run_id=NULL WHERE state='executing'").run();
  }
  private audit(id: string, event: string, actor: string) { const row = this.db.prepare("INSERT INTO pge_payment_audit VALUES (?,?,?,?)").run(id, timestamp(), event, actor); this.onEvent?.(id, event, String(row.lastInsertRowid)); }
  recordOutcome(id: string, event: "execution_verified" | "execution_needs_review" | "skill_improvement_verified") { this.audit(id, event, "pixie"); }
  raw(id: string) { return this.db.prepare("SELECT * FROM pge_payment_intents WHERE id=?").get(id) as unknown as PaymentIntent | undefined; }
  private owned(principal: Principal, id: string) {
    const row = this.raw(id);
    if (!row || row.tenant_id !== principal.tenantId || !canAccessAccount(principal, row.account_id)) throw new Error("Payment not found");
    return row;
  }
  receipt(id: string) { return this.db.prepare("SELECT id,intent_id,amount_cents,currency,funding,posted_at FROM pge_payment_receipts WHERE intent_id=?").get(id); }
  get(principal: Principal, id: string) {
    const row = this.owned(principal, id);
    const safe = Object.fromEntries(Object.entries(row).filter(([key]) => !["token_hash", "token_expires_at", "approval_hash"].includes(key))) as Omit<PaymentIntent, "token_hash" | "token_expires_at" | "approval_hash">;
    return {...safe, payee: "PG&E simulator", synthetic: true, realPaymentInitiated: false, hardLimitCents: PAYMENT_CEILING_CENTS, dailyLimitCents: DAILY_CEILING_CENTS, receipt: this.receipt(id) ?? null,
      attempts: this.db.prepare("SELECT r.id,r.state,r.result,r.trace_id,a.version FROM pge_payment_attempts a JOIN pge_partner_runs r ON r.id=a.run_id WHERE a.intent_id=? ORDER BY r.created_at").all(id).map(run => ({...run, result: run.result ? JSON.parse(run.result as string) : null})),
      improvements: this.db.prepare("SELECT failed_run_id,new_run_id,state,old_label,new_label,model,evaluation FROM pge_payment_repairs WHERE intent_id=?").all(id).map(row => ({...row, evaluation: row.evaluation ? JSON.parse(row.evaluation as string) : null})),
      audit: this.db.prepare("SELECT at,event FROM pge_payment_audit WHERE intent_id=? ORDER BY rowid").all(id)};
  }
  list(principal: Principal) {
    return (this.db.prepare("SELECT id,account_id FROM pge_payment_intents WHERE tenant_id=? ORDER BY created_at DESC").all(principal.tenantId) as {id: string; account_id: string}[]).filter(row => canAccessAccount(principal, row.account_id)).slice(0, 20).map(row => this.get(principal, row.id));
  }
  prepare(principal: Principal, reviewRunId: string, limitCents: number) {
    if (!Number.isSafeInteger(limitCents) || limitCents <= 0 || limitCents > PAYMENT_CEILING_CENTS) throw new Error("Limit must be between $0.01 and $200.00");
    const review = this.db.prepare("SELECT * FROM pge_partner_runs WHERE id=? AND tenant_id=? AND state='completed'").get(reviewRunId, principal.tenantId) as {account_id: string; scenario: string; result: string} | undefined;
    if (!review || !canAccessAccount(principal, review.account_id) || review.scenario !== "unpaid") throw new Error("A verified unpaid bill review is required");
    const result = JSON.parse(review.result);
    if (result.verified !== true || result.synthetic !== true || result.facts?.["Amount due"] !== "$192.18" || result.facts?.Autopay !== "Disabled" || result.facts?.["Payment status"] !== "Not scheduled" || result.facts?.["Due date"] !== "2026-12-20") throw new Error("Bill facts do not authorize a new payment");
    const billKey = "synthetic-PGE-2026-12";
    const existing = this.db.prepare("SELECT id FROM pge_payment_intents WHERE tenant_id=? AND account_id=? AND bill_key=?").get(principal.tenantId, review.account_id, billKey) as {id: string} | undefined;
    if (existing) {
      const row = this.owned(principal, existing.id);
      if (row.state === "awaiting_approval" && row.limit_cents !== limitCents) { this.db.prepare("UPDATE pge_payment_intents SET limit_cents=? WHERE id=?").run(limitCents, row.id); this.audit(row.id, "proposal_limit_revised", principal.keyId); }
      else if (row.limit_cents !== limitCents) throw new Error("An approved proposal cannot change its limit");
      return this.get(principal, existing.id);
    }
    const id = randomUUID();
    this.db.prepare("INSERT INTO pge_payment_intents (id,tenant_id,account_id,review_run_id,bill_key,amount_cents,limit_cents,currency,funding,state,created_at) VALUES (?,?,?,?,?,?,?,'USD','Demo checking 0000','awaiting_approval',?)").run(id, principal.tenantId, review.account_id, reviewRunId, billKey, AMOUNT, limitCents, timestamp());
    this.audit(id, "proposal_created", principal.keyId); return this.get(principal, id);
  }
  approve(principal: Principal, id: string, details: {amountCents: number; limitCents: number; funding: string; confirmed: true}) {
    if (!["owner", "developer"].includes(principal.role)) throw new Error("Approve in authenticated Studio");
    const row = this.owned(principal, id);
    if (!["awaiting_approval", "approved", "needs_review"].includes(row.state) || row.amount_cents !== details.amountCents || row.limit_cents !== details.limitCents || row.funding !== details.funding || details.confirmed !== true) throw new Error("Approval must match the exact proposal");
    if (row.amount_cents > row.limit_cents || row.limit_cents > PAYMENT_CEILING_CENTS || this.spent(row.tenant_id) + row.amount_cents > DAILY_CEILING_CENTS) throw new Error("Spending limit exceeded");
    row.expires_at = new Date(Date.now() + 10 * 60_000).toISOString();
    this.db.prepare("UPDATE pge_payment_intents SET state='approved',approved_by=?,approved_at=?,expires_at=?,approval_hash=? WHERE id=?").run(principal.keyId, timestamp(), row.expires_at, approvalHash(row), id);
    this.audit(id, "exact_payment_approved", principal.keyId); return this.get(principal, id);
  }
  cancel(principal: Principal, id: string) {
    if (!["owner", "developer"].includes(principal.role)) throw new Error("Requires owner or developer");
    const row = this.owned(principal, id);
    if (this.receipt(id)) throw new Error("A posted simulation cannot be canceled");
    this.db.prepare("UPDATE pge_payment_intents SET state='cancelled',token_hash=NULL,approval_hash=NULL WHERE id=?").run(row.id); this.audit(id, "approval_revoked", principal.keyId); return this.get(principal, id);
  }
  private spent(tenant: string) { return (this.db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM pge_payment_receipts WHERE tenant_id=? AND posted_at>=?").get(tenant, new Date(Date.now() - 86400000).toISOString()) as {total: number}).total; }
  private assertApproved(row: PaymentIntent) {
    if (!row.approved_by || !row.expires_at || row.expires_at <= timestamp() || row.approval_hash !== approvalHash(row) || row.amount_cents !== AMOUNT || row.currency !== "USD" || row.funding !== "Demo checking 0000" || row.amount_cents > row.limit_cents || row.limit_cents > PAYMENT_CEILING_CENTS || row.limit_cents <= 0) throw new Error("Approval expired or no longer matches the payment");
  }
  begin(principal: Principal, id: string, runId: string) {
    const row = this.owned(principal, id); this.assertApproved(row);
    if (row.state !== "approved" || this.receipt(id) || this.spent(row.tenant_id) + row.amount_cents > DAILY_CEILING_CENTS) throw new Error("Payment is not executable");
    const token = randomBytes(32).toString("base64url");
    const update = this.db.prepare("UPDATE pge_payment_intents SET state='executing',active_run_id=?,token_hash=?,token_expires_at=? WHERE id=? AND state='approved'").run(runId, hash(token), new Date(Math.min(Date.parse(row.expires_at!), Date.now() + 300_000)).toISOString(), id);
    if (update.changes !== 1) throw new Error("Payment already claimed");
    this.audit(id, "execution_started", principal.keyId); return {token, intent: row};
  }
  private byToken(id: string, token: string) {
    const row = this.raw(id);
    if (!row || !row.token_hash || hash(token) !== row.token_hash || !row.token_expires_at || row.token_expires_at <= timestamp() || !["executing", "paid"].includes(row.state)) throw new Error("Simulator link expired");
    return row;
  }
  submit(id: string, token: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.byToken(id, token);
      const existing = this.receipt(id);
      if (existing) { this.db.exec("COMMIT"); return existing; }
      this.assertApproved(row);
      if (row.state !== "executing" || this.spent(row.tenant_id) + row.amount_cents > DAILY_CEILING_CENTS) throw new Error("Spending limit exceeded");
      const receiptId = `sim-${randomUUID()}`;
      this.db.prepare("INSERT INTO pge_payment_receipts VALUES (?,?,?,?,?,?,?,?,?)").run(receiptId, id, row.tenant_id, row.account_id, row.bill_key, row.amount_cents, row.funding, row.currency, timestamp());
      this.db.prepare("UPDATE pge_payment_intents SET state='paid' WHERE id=?").run(id);
      this.audit(id, "simulated_payment_posted", "simulator");
      this.db.exec("COMMIT"); return this.receipt(id)!;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  finish(id: string) {
    const row = this.raw(id); if (!row) return;
    const state = this.receipt(id) ? "paid" : row.state === "cancelled" ? "cancelled" : row.expires_at && row.expires_at > timestamp() ? "approved" : "needs_review";
    this.db.prepare("UPDATE pge_payment_intents SET state=?,token_hash=NULL,token_expires_at=NULL,active_run_id=NULL WHERE id=?").run(state, id);
  }
  verifyReceipt(id: string, browserData: unknown) {
    const row = this.raw(id)!; const receipt = this.receipt(id);
    const data = browserData as {text: string; fields?: {id?: string}}[];
    if (!receipt || !Array.isArray(data) || data.length !== 1 || data[0]?.text !== receiptText(id) || data[0]?.fields?.id !== receipt.id || receipt.amount_cents !== row.amount_cents || receipt.funding !== row.funding || row.approval_hash !== approvalHash(row)) throw new Error("Browser receipt does not match the authorized ledger");
    return {synthetic: true, verified: true, realPaymentInitiated: false, simulatedPaymentPosted: true, receipt, approvalLimitCents: row.limit_cents, nextAction: "Simulated payment posted and independently verified. No real money moved."};
  }
  portal(id: string, token: string) {
    const row = this.byToken(id, token); const receipt = this.receipt(id);
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Pixie payment simulator</title><style>body{font:16px system-ui;max-width:680px;margin:48px auto;background:#f4f8f6;color:#18302a;padding:24px}main{background:white;border:1px solid #d2dfd9;border-radius:16px;padding:24px}button{padding:14px;border:0;border-radius:8px;background:#b8f778;color:#18302a;font:inherit}.receipt{padding:20px;background:#ecf9e9}</style></head><body><h1>PG&amp;E payment simulator</h1><p>SYNTHETIC TEST ACCOUNT · no real payment network</p><main><p>Approved amount $192.18</p><p>Funding: Demo checking 0000</p><p>Approved spending limit: $${(row.limit_cents / 100).toFixed(2)}</p><p>Hard per-payment limit: $200.00 · rolling 24-hour limit: $1,000.00</p>${receipt ? `<div class="receipt" data-receipt-id="${receipt.id}"><p class="receipt-text">${receiptText(id)}</p><p>Receipt ${receipt.id}</p></div>` : `<form method="post" enctype="text/plain" action="/demo/pge-payments/${id}/${token}/submit"><button type="submit">${PAYMENT_LABEL}</button></form>`}</main></body></html>`;
  }
}
