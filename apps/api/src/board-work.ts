import { board, type Board, type ClaimedTask } from "@vercel/board";
import type { DatabaseSync } from "node:sqlite";
import type { Principal } from "./auth.js";
import { canAccessAccount } from "./auth.js";

export interface BoardWorkOptions {db: DatabaseSync; team: string; channel: string; baseUrl: string; handle?: Board}
/** Board manages the work; no Board message or task state can grant a payment approval. */
export class BoardWork {
  private readonly handle: Board;
  private readonly claims = new Map<string, {claim: ClaimedTask; timer: ReturnType<typeof setInterval>}>();
  private flushing?: Promise<void>;
  private closing = false;
  private readonly retry: ReturnType<typeof setInterval>;
  constructor(private readonly options: BoardWorkOptions) {
    this.handle = options.handle ?? board({team: options.team}).as("pixie", {can: {[options.channel + "/"]: ["read", "post", "react", "label"]}});
    options.db.exec(`CREATE TABLE IF NOT EXISTS pixie_board_tasks (intent_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, channel TEXT NOT NULL, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_board_tasks (task_id TEXT PRIMARY KEY,board_id TEXT NOT NULL,state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pixie_board_outbox (id TEXT PRIMARY KEY, intent_id TEXT NOT NULL, event TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', error TEXT, created_at TEXT NOT NULL)`);
    this.retry = setInterval(() => { void this.flush().catch(() => undefined); }, 30_000); this.retry.unref();
  }
  async syncPersonal() {
    if (!this.options.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_work_links'").get()) return;
    const rows=this.options.db.prepare("SELECT t.id,t.title,t.status,r.synthetic,l.payment_id FROM personal_tasks t JOIN personal_responsibilities r ON r.id=t.responsibility_id LEFT JOIN personal_work_links l ON l.task_id=t.id WHERE t.tenant_id='tenant_demo' AND r.synthetic=1").all() as {id:string;title:string;status:string;payment_id:string|null}[];
    for(const row of rows) {
      let entry=this.options.db.prepare("SELECT board_id FROM personal_board_tasks WHERE task_id=?").get(row.id) as {board_id:string}|undefined;
      if(!entry) {
        const payment=row.payment_id ? this.options.db.prepare("SELECT task_id FROM pixie_board_tasks WHERE intent_id=?").get(row.payment_id) as {task_id:string}|undefined : undefined;
        const id=payment?.task_id ?? (await this.handle.tasks.create(this.options.channel,{id:`pixie-work-${row.id}`,text:`${row.title}\nSynthetic recurring responsibility. Inspect and continue in Pixie: ${this.options.baseUrl}/#/workspace\nNo payment authorized by this task.`,noSync:true,labels:{"pixie.kind":"personal-task","pixie.id":row.id}})).task.id;
        this.options.db.prepare("INSERT OR IGNORE INTO personal_board_tasks VALUES (?,?,'ready')").run(row.id,id);entry={board_id:id};
      }
      if(row.payment_id && !this.options.db.prepare("SELECT 1 FROM pixie_board_tasks WHERE intent_id=?").get(row.payment_id)) {
        this.options.db.prepare("INSERT INTO pixie_board_tasks VALUES (?,?,?,'ready')").run(row.payment_id,entry.board_id,this.options.channel);
        await this.handle.reply(entry.board_id,{id:`pixie-work-payment-${row.payment_id}`,text:`Payment proposal linked. Inspect exact owner approval and checked result in Pixie: ${this.options.baseUrl}/#/payments/${row.payment_id}`,noSync:true});
      } else if(row.payment_id) {
        const payment=this.options.db.prepare("SELECT task_id FROM pixie_board_tasks WHERE intent_id=?").get(row.payment_id) as {task_id:string};
        if(payment.task_id!==entry.board_id) {
          // Keep the thread that owns execution/receipt evidence; close the superseded intake task explicitly.
          await this.handle.reply(payment.task_id,{id:`pixie-intake-link-${row.id}`,text:"Recurring Bills responsibility linked to this same payment work item. Pixie retains the original intake evidence.",noSync:true});
          const old=await this.handle.thread(entry.board_id);
          if(!["completed","canceled"].includes(old.message.task?.state??""))await this.handle.tasks.cancel(entry.board_id,"Superseded by the linked payment work item; no separate operation will run.");
          this.options.db.prepare("UPDATE personal_board_tasks SET board_id=? WHERE task_id=?").run(payment.task_id,row.id);
        }
      }
    }
  }
  importAuditHistory() {
    const rows = this.options.db.prepare("SELECT a.rowid AS audit_id,a.intent_id,a.event FROM pge_payment_audit a JOIN pge_payment_intents p ON p.id=a.intent_id WHERE p.tenant_id='tenant_demo' ORDER BY a.rowid").all() as {audit_id: number; intent_id: string; event: string}[];
    for (const row of rows) this.queue(row.intent_id, row.event, String(row.audit_id));
    const verified = this.options.db.prepare("SELECT p.id,r.id AS run_id,r.result FROM pge_payment_intents p JOIN pge_payment_attempts a ON a.intent_id=p.id JOIN pge_partner_runs r ON r.id=a.run_id WHERE p.tenant_id='tenant_demo' AND p.state='paid' AND r.state='completed'").all() as {id: string; run_id: string; result: string}[];
    for (const row of verified) {
      if (JSON.parse(row.result)?.verified === true && !this.options.db.prepare("SELECT 1 FROM pge_payment_audit WHERE intent_id=? AND event='execution_verified'").get(row.id)) this.queue(row.id, "execution_verified", `reconciled-${row.run_id}`);
      const repair = this.options.db.prepare("SELECT 1 FROM pge_payment_repairs WHERE new_run_id=? AND state='verified'").get(row.run_id);
      if (repair && !this.options.db.prepare("SELECT 1 FROM pge_payment_audit WHERE intent_id=? AND event='skill_improvement_verified'").get(row.id)) this.queue(row.id, "skill_improvement_verified", `improvement-${row.run_id}`);
    }
  }
  queue(id: string, event: string, auditId: string) {
    if (this.closing) return;
    const intent = this.options.db.prepare("SELECT tenant_id FROM pge_payment_intents WHERE id=?").get(id) as {tenant_id: string} | undefined;
    // This personal installation's Board belongs only to its owner tenant.
    if (intent?.tenant_id !== "tenant_demo") return;
    this.options.db.prepare("INSERT OR IGNORE INTO pixie_board_outbox (id,intent_id,event,created_at) VALUES (?,?,?,?)").run(`pixie-${id}-${auditId}`, id, event, (this.options.db.prepare("SELECT at FROM pge_payment_audit WHERE rowid=?").get(auditId) as {at?: string} | undefined)?.at ?? new Date().toISOString());
    setTimeout(() => { if (!this.closing) void this.flush().catch(() => undefined); }, 0).unref();
  }
  list(principal: Principal) {
    return (this.options.db.prepare("SELECT b.*,p.tenant_id,p.account_id FROM pixie_board_tasks b JOIN pge_payment_intents p ON p.id=b.intent_id WHERE p.tenant_id=?").all(principal.tenantId) as {intent_id: string; task_id: string; channel: string; state: string; account_id: string}[]).filter(row => canAccessAccount(principal, row.account_id)).map(row => ({paymentId: row.intent_id, taskId: row.task_id, channel: row.channel, state: row.state}));
  }
  async thread(principal: Principal, taskId: string) {
    let owned = this.list(principal).find(task => task.taskId === taskId);
    if(!owned && this.options.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_tasks'").get()) {
      const personal=this.options.db.prepare("SELECT r.account_id FROM personal_board_tasks b JOIN personal_tasks t ON t.id=b.task_id JOIN personal_responsibilities r ON r.id=t.responsibility_id WHERE b.board_id=? AND t.tenant_id=?").get(taskId,principal.tenantId) as {account_id:string}|undefined;
      if(personal && canAccessAccount(principal,personal.account_id)) owned={paymentId:"",taskId,channel:this.options.channel,state:"ready"};
    }
    if (!owned) throw new Error("Task not found");
    const data = await this.handle.thread(taskId);
    const state = data.message.task?.state ?? "unknown";
    this.options.db.prepare("UPDATE pixie_board_tasks SET state=? WHERE task_id=?").run(state, taskId);
    return {taskId, paymentId: owned.paymentId, channel: owned.channel, state, text: data.message.text,
      replies: data.replies.map(message => ({id: message.id, text: message.text, author: message.by.profile ?? message.by.actor}))};
  }
  async flush() {
    if (this.closing) return;
    if (this.flushing) return this.flushing;
    this.flushing = this.drain().finally(() => { this.flushing = undefined; }); return this.flushing;
  }
  private async ensure(id: string) {
    const existing = this.options.db.prepare("SELECT task_id FROM pixie_board_tasks WHERE intent_id=?").get(id) as {task_id: string} | undefined;
    if (existing) return existing.task_id;
    const created = await this.handle.tasks.create(this.options.channel, {text: `Pay the synthetic PG&E bill with owner approval and spending limits.\n\nInspect and approve in Pixie: ${this.options.baseUrl}/#/payments/${id}\n\nTest account only. No real money or bank details.`, id: `pixie-payment-${id}`, noSync: true, labels: {"pixie.kind": "pge-payment", "pixie.id": id}});
    this.options.db.prepare("INSERT OR IGNORE INTO pixie_board_tasks VALUES (?,?,?,'ready')").run(id, created.task.id, this.options.channel);
    return created.task.id;
  }
  private async drain() {
    await this.syncPersonal();
    while (true) {
      const item = this.options.db.prepare("SELECT * FROM pixie_board_outbox WHERE state='pending' ORDER BY rowid LIMIT 1").get() as {id: string; intent_id: string; event: string; created_at: string} | undefined;
      if (!item) return;
      try {
        const taskId = await this.ensure(item.intent_id);
        const descriptions: Record<string, string> = {
          proposal_created: "Intake: synthetic PG&E payment proposal created. Waiting for exact owner approval in Pixie.",
          proposal_limit_revised: "Owner's draft limit changed before approval. No payment authority granted.",
          funding_selected: "Synthetic saved funding method selected. Any previous approval was discarded; review the new exact fee and total in Pixie.",
          proposal_date_refreshed: "Payment date changed. Owner must review and approve the updated proposal.",
          exact_payment_approved: "Owner approved the exact amount, demo funding account, and spending cap in authenticated Pixie. Approval is time limited.",
          execution_started: "Pixie is preparing an isolated Notte/smol run under the saved approval.",
          simulated_payment_posted: "The test portal issued a simulated receipt. Independent verification is still pending; do not submit again.",
          approval_revoked: "Owner revoked approval. The server invalidated execution access.",
          execution_verified: "Browser receipt and persisted simulator ledger independently verified. No real money moved.",
          execution_needs_review: "The run stopped for review. Inspect evidence before any retry. No authority to exceed the saved approval.",
          skill_improvement_verified: "Trace-driven button-label repair passed the same approved bill: completion 0/1 → 1/1. Same approval, same limit, one receipt. This is one controlled regression case."
        };
        const text = descriptions[item.event] ?? "Pixie updated the saved simulation evidence.";
        await this.handle.reply(taskId, {text: `Source audit event: ${item.created_at}\n\n${text}\n\nOwner inspection: ${this.options.baseUrl}/#/payments/${item.intent_id}`, id: item.id, noSync: true});
        if (item.event === "proposal_created" && (await this.handle.thread(taskId)).message.task?.state === "ready") await this.handle.tasks.block(taskId, "Awaiting exact owner approval in Pixie", {kind: "pixie_approval"});
        if (item.event === "exact_payment_approved") {
          const thread = await this.handle.thread(taskId);
          if (thread.message.task?.state === "blocked" && thread.message.task.blocked?.kind === "pixie_approval") await this.handle.tasks.unblock(taskId);
        }
        if (item.event === "approval_revoked") {
          await this.dropClaim(item.intent_id);
          await this.handle.tasks.cancel(taskId, "Owner revoked payment approval in Pixie");
        }
        if (item.event === "execution_verified" || item.event === "execution_needs_review") await this.finishTask(item.intent_id, taskId, item.event === "execution_verified");
        const thread = await this.handle.thread(taskId);
        this.options.db.prepare("UPDATE pixie_board_tasks SET state=? WHERE intent_id=?").run(thread.message.task?.state ?? "unknown", item.intent_id);
        this.options.db.prepare("UPDATE pixie_board_outbox SET state='sent',error=NULL WHERE id=?").run(item.id);
      } catch {
        this.options.db.prepare("UPDATE pixie_board_outbox SET error='Board synchronization unavailable; retry pending' WHERE id=?").run(item.id);
        throw new Error("Board synchronization is pending");
      }
    }
  }
  async beforeRun(id: string) {
    const owner = this.options.db.prepare("SELECT tenant_id,state,approval_hash,expires_at FROM pge_payment_intents WHERE id=?").get(id) as {tenant_id: string; state: string; approval_hash: string | null; expires_at: string | null};
    if (owner.tenant_id !== "tenant_demo") return;
    if (owner.state !== "executing" || !owner.approval_hash || !owner.expires_at || owner.expires_at <= new Date().toISOString()) throw new Error("Board cannot claim work without a server-authorized payment execution");
    await this.flush(); const taskId = await this.ensure(id);
    const thread = await this.handle.thread(taskId); const task = thread.message.task;
    if (task?.state === "blocked" && ["pixie_approval", "pixie_review"].includes(task.blocked?.kind ?? "")) await this.handle.tasks.unblock(taskId);
    else if (task?.state !== "ready") throw new Error("Board task is not ready; owner intervention may be required");
    const claim = await this.handle.tasks.claim(taskId, {lease: 300});
    const timer = setInterval(() => { void claim.renew(300).catch(() => undefined); }, 90_000); timer.unref();
    this.claims.set(id, {claim, timer});
    this.options.db.prepare("UPDATE pixie_board_tasks SET state='claimed' WHERE intent_id=?").run(id);
    await this.handle.reply(taskId, {text: "Pixie claimed this task and is running the approved simulation in smol through Notte.", id: `pixie-claim-${id}-${claim.epoch}`, noSync: true});
  }
  private async dropClaim(id: string) {
    const held = this.claims.get(id); if (!held) return;
    clearInterval(held.timer); this.claims.delete(id); await held.claim.release();
  }
  private async finishTask(id: string, taskId: string, success: boolean) {
    if (success) {
      const verified = this.options.db.prepare("SELECT r.state,r.result FROM pge_payment_attempts a JOIN pge_partner_runs r ON r.id=a.run_id WHERE a.intent_id=? ORDER BY a.rowid DESC LIMIT 1").get(id) as {state: string; result: string} | undefined;
      const receipt = this.options.db.prepare("SELECT 1 FROM pge_payment_receipts WHERE intent_id=?").get(id);
      const result = verified?.result ? JSON.parse(verified.result) : null;
      if (!receipt || verified?.state !== "completed" || result?.verified !== true || result?.simulatedPaymentPosted !== true) throw new Error("Board completion requires independently verified receipt evidence");
    }
    const thread = await this.handle.thread(taskId);
    if (thread.message.task?.state === "completed" || thread.message.task?.state === "canceled") return;
    let held = this.claims.get(id);
    if (!held && success) {
      if (thread.message.task?.state === "blocked" && ["pixie_approval", "pixie_review"].includes(thread.message.task.blocked?.kind ?? "")) await this.handle.tasks.unblock(taskId);
      held = {claim: await this.handle.tasks.claim(taskId, {lease: 300}), timer: setInterval(() => undefined, 90_000)};
    }
    try {
      if (held) {
        if (success) await held.claim.complete(`Verified simulated receipt. Owner can inspect the approval, receipt, traces and evaluation at ${this.options.baseUrl}/#/payments/${id}`);
        else await held.claim.block("Inspect the failed run and repair only within the unchanged approval", {kind: "pixie_review"});
      } else if (!success && thread.message.task?.state !== "blocked") await this.handle.tasks.block(taskId, "Inspect Pixie execution evidence", {kind: "pixie_review"});
    } finally { if (held) clearInterval(held.timer); this.claims.delete(id); }
  }
  async close() { this.closing = true; clearInterval(this.retry); for (const id of this.claims.keys()) await this.dropClaim(id).catch(() => undefined); await this.flushing?.catch(() => undefined); }
}
