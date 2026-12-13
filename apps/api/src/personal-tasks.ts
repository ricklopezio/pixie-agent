import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { canAccessAccount, type Principal } from "./auth.js";
import { discoverBills, type TransactionsProvider } from "./finance.js";

export function initializePersonalTasks(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_responsibilities (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), account_id TEXT NOT NULL,
    merchant TEXT NOT NULL, currency TEXT NOT NULL, list_name TEXT NOT NULL, frequency TEXT NOT NULL,
    synthetic INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(tenant_id,account_id,merchant,currency));
    CREATE TABLE IF NOT EXISTS personal_tasks (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), responsibility_id TEXT NOT NULL REFERENCES personal_responsibilities(id),
    period TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, evidence TEXT NOT NULL,
    created_at TEXT NOT NULL, UNIQUE(responsibility_id,period));
    CREATE TABLE IF NOT EXISTS personal_task_classifications(task_id TEXT PRIMARY KEY REFERENCES personal_tasks(id),decision TEXT NOT NULL);`);
}

export function listPersonalTasks(db: DatabaseSync, principal: Principal) {
  const rows = db.prepare(`SELECT t.id,t.title,t.status,t.period,t.created_at AS createdAt,
    r.id AS responsibilityId,r.account_id AS accountId,r.merchant,r.list_name AS list,r.frequency,r.synthetic,t.evidence,c.decision AS classification
    FROM personal_tasks t JOIN personal_responsibilities r ON r.id=t.responsibility_id LEFT JOIN personal_task_classifications c ON c.task_id=t.id WHERE t.tenant_id=? ORDER BY t.created_at DESC`).all(principal.tenantId) as { id: string; title: string; status: string; period: string; createdAt: string; responsibilityId: string; accountId: string; merchant: string; list: string; frequency: string; synthetic: number; evidence: string; classification: string | null }[];
  return rows.filter(row => canAccessAccount(principal, row.accountId)).map(row => ({ ...row, status: linkedTaskStatus(db,principal,row.id) ?? row.status, synthetic: Boolean(row.synthetic), evidence: JSON.parse(row.evidence), classification: row.classification ? JSON.parse(row.classification) : null }));
}

/** Shared task status follows verified execution evidence. */
function linkedTaskStatus(db:DatabaseSync,principal:Principal,taskId:string) {
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_work_links'").get() || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='pge_payment_intents'").get())return undefined;
  const payment=db.prepare("SELECT p.id,p.state,p.account_id FROM personal_work_links l JOIN pge_payment_intents p ON p.id=l.payment_id WHERE l.task_id=? AND p.tenant_id=?").get(taskId,principal.tenantId) as {id:string;state:string;account_id:string}|undefined;
  if(!payment || !canAccessAccount(principal,payment.account_id))return undefined;
  if(payment.state!=="paid")return payment.state;
  const verified=db.prepare("SELECT r.state,r.result FROM pge_payment_attempts a JOIN pge_partner_runs r ON r.id=a.run_id WHERE a.intent_id=? ORDER BY a.rowid DESC LIMIT 1").get(payment.id) as {state:string;result:string|null}|undefined;
  return verified?.state==="completed" && verified.result && JSON.parse(verified.result).verified===true ? "paid" : "needs_review";
}

export async function trackBill(db: DatabaseSync, provider: TransactionsProvider, principal: Principal, input: { accountId: string; merchant: string; confirmed: boolean }, asOf = new Date()) {
  if (input.confirmed !== true) throw new Error("User confirmation is required before tracking a bill");
  const discovery = await discoverBills(provider, principal, asOf);
  const bill = discovery.bills.find(row => row.accountId === input.accountId && row.merchant === input.merchant);
  if (!bill) throw new Error("Recurring bill is not available for this account");
  const period = asOf.toISOString().slice(0, 7);
  const now = asOf.toISOString();
  const list = bill.listSuggestion.list;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT OR IGNORE INTO personal_responsibilities VALUES (?,?,?,?,?,?,?,?,?)").run(randomUUID(), principal.tenantId, bill.accountId, bill.merchant, bill.currency, list, "monthly", discovery.synthetic ? 1 : 0, now);
    const responsibility = db.prepare("SELECT id FROM personal_responsibilities WHERE tenant_id=? AND account_id=? AND merchant=? AND currency=?").get(principal.tenantId, bill.accountId, bill.merchant, bill.currency) as { id: string };
    db.prepare("INSERT OR IGNORE INTO personal_tasks VALUES (?,?,?,?,?,?,?,?)").run(randomUUID(), principal.tenantId, responsibility.id, period, `Check current ${bill.merchant} bill and payment status`, "next_action", JSON.stringify(bill.evidence), now);
    db.prepare("INSERT OR IGNORE INTO personal_task_classifications SELECT id,? FROM personal_tasks WHERE responsibility_id=? AND period=?").run(JSON.stringify(bill.listSuggestion), responsibility.id, period);
    db.exec("COMMIT");
    return { task: listPersonalTasks(db, principal).find(row => row.responsibilityId === responsibility.id && row.period === period), paymentInitiated: false,
      notice: `Tracked in ${list}. Current amount, due date, and autopay still need merchant verification. No payment authorized.` };
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
