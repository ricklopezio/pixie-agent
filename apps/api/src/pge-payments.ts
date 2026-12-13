import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Principal } from "./auth.js";
import { canAccessAccount } from "./auth.js";
import { BILL_AMOUNT_CENTS, DEFAULT_FUNDING, FUNDING_OPTIONS, PAYMENT_LABEL, fundingById, fundingByLabel, receiptText } from "./pge-payment-definition.js";

export const PAYMENT_CEILING_CENTS = 20_000;
export const DAILY_CEILING_CENTS = 100_000;
const AMOUNT = BILL_AMOUNT_CENTS;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const timestamp = () => new Date().toISOString();
/** The simulator posts immediately, so the only payable date is the current UTC day. */
const today = () => timestamp().slice(0, 10);
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
export interface PaymentIntent {
  id: string; tenant_id: string; account_id: string; review_run_id: string; bill_key: string;
  amount_cents: number; limit_cents: number; currency: string; funding: string; state: string;
  approved_by: string | null; approved_at: string | null; expires_at: string | null; approval_hash: string | null;
  active_run_id: string | null; token_hash: string | null; token_expires_at: string | null; created_at: string;
  fee_cents: number; payment_date: string | null;
}
export interface ApprovalDetails {
  amountCents: number; limitCents: number; funding: string; confirmed: true;
  fundingId?: string; feeCents?: number; totalCents?: number; paymentDate?: string;
}
const totalCents = (row: PaymentIntent) => row.amount_cents + row.fee_cents;
function approvalHash(row: PaymentIntent) {
  const legacy = [row.id, row.tenant_id, row.account_id, row.bill_key, row.review_run_id, row.amount_cents, row.limit_cents, row.currency, row.funding, row.expires_at];
  // Approvals granted before fees and dates existed keep their original hash; every newer approval binds both.
  return hash(JSON.stringify(row.payment_date === null && row.fee_cents === 0 ? legacy : [...legacy, row.fee_cents, row.payment_date]));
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
      CREATE TABLE IF NOT EXISTS pge_payment_receipt_charges (receipt_id TEXT PRIMARY KEY, fee_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL, payment_date TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pge_payment_audit (intent_id TEXT NOT NULL, at TEXT NOT NULL, event TEXT NOT NULL, actor TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pge_payment_repairs (failed_run_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, intent_id TEXT NOT NULL, new_run_id TEXT, old_label TEXT NOT NULL, new_label TEXT NOT NULL, state TEXT NOT NULL, model TEXT NOT NULL, evaluation TEXT);
      CREATE TABLE IF NOT EXISTS pge_payment_skills (tenant_id TEXT PRIMARY KEY, version INTEGER NOT NULL, verified_run_id TEXT NOT NULL);`);
    const columns = new Set((db.prepare("PRAGMA table_info(pge_payment_intents)").all() as {name: string}[]).map(column => column.name));
    if (!columns.has("fee_cents")) db.exec("ALTER TABLE pge_payment_intents ADD COLUMN fee_cents INTEGER NOT NULL DEFAULT 0");
    if (!columns.has("payment_date")) db.exec("ALTER TABLE pge_payment_intents ADD COLUMN payment_date TEXT");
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
  receipt(id: string) {
    return this.db.prepare("SELECT r.id,r.intent_id,r.amount_cents,r.currency,r.funding,r.posted_at,COALESCE(c.fee_cents,0) AS fee_cents,COALESCE(c.total_cents,r.amount_cents) AS total_cents,c.payment_date FROM pge_payment_receipts r LEFT JOIN pge_payment_receipt_charges c ON c.receipt_id=r.id WHERE r.intent_id=?").get(id) as
      {id: string; intent_id: string; amount_cents: number; currency: string; funding: string; posted_at: string; fee_cents: number; total_cents: number; payment_date: string | null} | undefined;
  }
  fundingOptions() { return FUNDING_OPTIONS.map(option => ({...option, totalCents: AMOUNT + option.feeCents, synthetic: true})); }
  get(principal: Principal, id: string) {
    const row = this.owned(principal, id);
    const safe = Object.fromEntries(Object.entries(row).filter(([key]) => !["token_hash", "token_expires_at", "approval_hash"].includes(key))) as Omit<PaymentIntent, "token_hash" | "token_expires_at" | "approval_hash">;
    const funding = fundingByLabel(row.funding);
    return {...safe, total_cents: totalCents(row), fundingId: funding?.id ?? null, fundingKind: funding?.kind ?? null, fundingOptions: this.fundingOptions(),
      fundingChangeAllowed: ["awaiting_approval", "needs_review"].includes(row.state) && !this.receipt(id) && !row.active_run_id,
      payee: "PG&E simulator", synthetic: true, realPaymentInitiated: false, hardLimitCents: PAYMENT_CEILING_CENTS, dailyLimitCents: DAILY_CEILING_CENTS, receipt: this.receipt(id) ?? null,
      attempts: this.db.prepare("SELECT r.id,r.state,r.result,r.trace_id,a.version FROM pge_payment_attempts a JOIN pge_partner_runs r ON r.id=a.run_id WHERE a.intent_id=? ORDER BY r.created_at").all(id).map(run => ({...run, result: run.result ? JSON.parse(run.result as string) : null})),
      improvements: this.db.prepare("SELECT failed_run_id,new_run_id,state,old_label,new_label,model,evaluation FROM pge_payment_repairs WHERE intent_id=?").all(id).map(row => ({...row, evaluation: row.evaluation ? JSON.parse(row.evaluation as string) : null})),
      audit: this.db.prepare("SELECT at,event FROM pge_payment_audit WHERE intent_id=? ORDER BY rowid").all(id)};
  }
  list(principal: Principal) {
    return (this.db.prepare("SELECT id,account_id FROM pge_payment_intents WHERE tenant_id=? ORDER BY created_at DESC").all(principal.tenantId) as {id: string; account_id: string}[]).filter(row => canAccessAccount(principal, row.account_id)).slice(0, 20).map(row => this.get(principal, row.id));
  }
  prepare(principal: Principal, reviewRunId: string, limitCents: number, choice: {fundingId?: string} = {}) {
    if (!Number.isSafeInteger(limitCents) || limitCents <= 0 || limitCents > PAYMENT_CEILING_CENTS) throw new Error("Limit must be between $0.01 and $200.00");
    const funding = choice.fundingId === undefined ? undefined : fundingById(choice.fundingId);
    if (choice.fundingId !== undefined && !funding) throw new Error("Unsupported synthetic funding method");
    const review = this.db.prepare("SELECT * FROM pge_partner_runs WHERE id=? AND tenant_id=? AND state='completed'").get(reviewRunId, principal.tenantId) as {account_id: string; scenario: string; result: string} | undefined;
    if (!review || !canAccessAccount(principal, review.account_id) || review.scenario !== "unpaid") throw new Error("A verified unpaid bill review is required");
    const result = JSON.parse(review.result);
    if (result.verified !== true || result.synthetic !== true || result.facts?.["Amount due"] !== "$192.18" || result.facts?.Autopay !== "Disabled" || result.facts?.["Payment status"] !== "Not scheduled" || result.facts?.["Due date"] !== "2026-12-20") throw new Error("Bill facts do not authorize a new payment");
    const billKey = "synthetic-PGE-2026-12";
    const existing = this.db.prepare("SELECT id FROM pge_payment_intents WHERE tenant_id=? AND account_id=? AND bill_key=?").get(principal.tenantId, review.account_id, billKey) as {id: string} | undefined;
    if (existing) {
      const row = this.owned(principal, existing.id);
      if (funding && funding.label !== row.funding && !this.fundingChangeable(row)) throw new Error("An approved, executing, posted, or cancelled payment cannot change its funding");
      if (row.state === "awaiting_approval" && row.limit_cents !== limitCents) { this.db.prepare("UPDATE pge_payment_intents SET limit_cents=? WHERE id=?").run(limitCents, row.id); this.audit(row.id, "proposal_limit_revised", principal.keyId); }
      else if (row.limit_cents !== limitCents) throw new Error("An approved proposal cannot change its limit");
      if (funding) return this.selectFunding(principal, row.id, funding.id);
      return this.get(principal, existing.id);
    }
    const id = randomUUID(); const selected = funding ?? DEFAULT_FUNDING;
    this.db.prepare("INSERT INTO pge_payment_intents (id,tenant_id,account_id,review_run_id,bill_key,amount_cents,limit_cents,currency,funding,state,created_at,fee_cents,payment_date) VALUES (?,?,?,?,?,?,?,'USD',?,'awaiting_approval',?,?,?)").run(id, principal.tenantId, review.account_id, reviewRunId, billKey, AMOUNT, limitCents, selected.label, timestamp(), selected.feeCents, today());
    this.audit(id, "proposal_created", principal.keyId); return this.get(principal, id);
  }
  private fundingChangeable(row: PaymentIntent) { return ["awaiting_approval", "needs_review"].includes(row.state) && !row.active_run_id && !this.receipt(row.id); }
  /** Choosing a method never authorizes payment; any earlier, now-expired approval is discarded so the owner must approve the new total. */
  selectFunding(principal: Principal, id: string, fundingId: string) {
    const option = fundingById(fundingId);
    if (!option) throw new Error("Unsupported synthetic funding method");
    const row = this.owned(principal, id);
    if (row.funding === option.label && row.fee_cents === option.feeCents) return this.get(principal, id);
    if (!this.fundingChangeable(row)) throw new Error("An approved, executing, posted, or cancelled payment cannot change its funding");
    const update = this.db.prepare("UPDATE pge_payment_intents SET funding=?,fee_cents=?,payment_date=?,state='awaiting_approval',approved_by=NULL,approved_at=NULL,expires_at=NULL,approval_hash=NULL WHERE id=? AND state IN ('awaiting_approval','needs_review') AND active_run_id IS NULL AND NOT EXISTS(SELECT 1 FROM pge_payment_receipts r WHERE r.intent_id=pge_payment_intents.id)").run(option.label, option.feeCents, today(), id);
    if (update.changes !== 1) throw new Error("An approved, executing, posted, or cancelled payment cannot change its funding");
    this.audit(id, "funding_selected", principal.keyId); return this.get(principal, id);
  }
  approve(principal: Principal, id: string, details: ApprovalDetails) {
    if (!["owner", "developer"].includes(principal.role)) throw new Error("Approve in authenticated Studio");
    const row = this.owned(principal, id);
    const option = fundingByLabel(row.funding);
    if (!option || !["awaiting_approval", "approved", "needs_review"].includes(row.state) || row.amount_cents !== details.amountCents || row.limit_cents !== details.limitCents || row.funding !== details.funding || details.confirmed !== true
      || (details.fundingId !== undefined && details.fundingId !== option.id) || (details.feeCents !== undefined && details.feeCents !== row.fee_cents)
      || (details.totalCents !== undefined && details.totalCents !== totalCents(row)) || (row.fee_cents > 0 && details.totalCents === undefined)
      || (details.paymentDate !== undefined && details.paymentDate !== row.payment_date)) throw new Error("Approval must match the exact proposal");
    if (row.fee_cents !== option.feeCents) throw new Error("Approval must match the exact proposal");
    if (row.payment_date !== today()) {
      this.db.prepare("UPDATE pge_payment_intents SET payment_date=? WHERE id=?").run(today(), id); this.audit(id, "proposal_date_refreshed", principal.keyId);
      throw new Error("Payment date changed; review the refreshed proposal");
    }
    if (totalCents(row) > row.limit_cents || row.limit_cents > PAYMENT_CEILING_CENTS || this.spent(row.tenant_id) + totalCents(row) > DAILY_CEILING_CENTS) throw new Error("Spending limit exceeded");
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
  private spent(tenant: string) { return (this.db.prepare("SELECT COALESCE(SUM(r.amount_cents+COALESCE(c.fee_cents,0)),0) AS total FROM pge_payment_receipts r LEFT JOIN pge_payment_receipt_charges c ON c.receipt_id=r.id WHERE r.tenant_id=? AND r.posted_at>=?").get(tenant, new Date(Date.now() - 86400000).toISOString()) as {total: number}).total; }
  private assertApproved(row: PaymentIntent) {
    const option = fundingByLabel(row.funding);
    if (!option || row.fee_cents !== option.feeCents || (row.payment_date !== null && row.payment_date !== today())
      || !row.approved_by || !row.expires_at || row.expires_at <= timestamp() || row.approval_hash !== approvalHash(row) || row.amount_cents !== AMOUNT || row.currency !== "USD" || totalCents(row) > row.limit_cents || row.limit_cents > PAYMENT_CEILING_CENTS || row.limit_cents <= 0) throw new Error("Approval expired or no longer matches the payment");
  }
  begin(principal: Principal, id: string, runId: string) {
    const row = this.owned(principal, id); this.assertApproved(row);
    if (row.state !== "approved" || this.receipt(id) || this.spent(row.tenant_id) + totalCents(row) > DAILY_CEILING_CENTS) throw new Error("Payment is not executable");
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
      if (row.state !== "executing" || this.spent(row.tenant_id) + totalCents(row) > DAILY_CEILING_CENTS) throw new Error("Spending limit exceeded");
      const receiptId = `sim-${randomUUID()}`;
      this.db.prepare("INSERT INTO pge_payment_receipts VALUES (?,?,?,?,?,?,?,?,?)").run(receiptId, id, row.tenant_id, row.account_id, row.bill_key, row.amount_cents, row.funding, row.currency, timestamp());
      this.db.prepare("INSERT INTO pge_payment_receipt_charges VALUES (?,?,?,?)").run(receiptId, row.fee_cents, totalCents(row), row.payment_date ?? today());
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
    if (!receipt || !fundingByLabel(row.funding) || !Array.isArray(data) || data.length !== 1 || data[0]?.text !== receiptText(id, row.funding) || data[0]?.fields?.id !== receipt.id || receipt.amount_cents !== row.amount_cents || receipt.funding !== row.funding || receipt.fee_cents !== row.fee_cents || receipt.total_cents !== totalCents(row) || row.approval_hash !== approvalHash(row)) throw new Error("Browser receipt does not match the authorized ledger");
    return {synthetic: true, verified: true, realPaymentInitiated: false, simulatedPaymentPosted: true, receipt, approvalLimitCents: row.limit_cents, nextAction: "Simulated payment posted and independently verified. No real money moved."};
  }
  portal(id: string, token: string) {
    const row = this.byToken(id, token); const receipt = this.receipt(id);
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Pixie payment simulator</title><style>body{font:16px system-ui;max-width:680px;margin:48px auto;background:#f4f8f6;color:#18302a;padding:24px}main{background:white;border:1px solid #d2dfd9;border-radius:16px;padding:24px}button{padding:14px;border:0;border-radius:8px;background:#b8f778;color:#18302a;font:inherit}.receipt{padding:20px;background:#ecf9e9}</style></head><body><h1>PG&amp;E payment simulator</h1><p>SYNTHETIC TEST ACCOUNT · no real payment network</p><main><p>Approved amount ${money(row.amount_cents)}</p><p>Funding: ${escapeHtml(row.funding)}</p><p>Synthetic fee ${money(row.fee_cents)}</p><p>Approved total ${money(totalCents(row))}</p><p>Payment date ${escapeHtml(row.payment_date ?? today())}</p><p>Approved spending limit: ${money(row.limit_cents)}</p><p>Hard per-payment limit: $200.00 · rolling 24-hour limit: $1,000.00</p>${receipt ? `<div class="receipt" data-receipt-id="${escapeHtml(receipt.id)}"><p class="receipt-text">${escapeHtml(receiptText(id, row.funding))}</p><p>Receipt ${escapeHtml(receipt.id)}</p></div>` : `<form method="post" enctype="text/plain" action="/demo/pge-payments/${id}/${token}/submit"><button type="submit">${PAYMENT_LABEL}</button></form>`}</main></body></html>`;
  }
}
