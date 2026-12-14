import type { BoardWork } from "./board-work.js";
import { publicWorkflow } from "./agent-activity.js";
import { assertUsageBudget } from "./personal-usage.js";
import { registerPaymentRoutes } from "./pge-payment-routes.js";
import { PgePayments } from "./pge-payments.js";
import { paymentDefinition, receiptText, OLD_PAYMENT_LABEL, PAYMENT_LABEL } from "./pge-payment-definition.js";
import type { RepairPlanner } from "./pge-repair.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createReadStream } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { canonicalJson, newDefinition, verifyExtraction, type AutomationDefinition } from "@gateway/definition";
import { z } from "zod";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";
import type { WorkerEvent, WorkerRunner, WorkerHandle } from "./worker.js";
import type { NotteBrowser } from "./partner-browser.js";
import { PartnerTracing } from "./partner-tracing.js";

export const scenarios = ["unpaid", "autopay", "scheduled", "incomplete"] as const;
export type Scenario = typeof scenarios[number];
/** Who chooses browser actions for read-only bill reviews. Payments always follow the reviewed script. */
export type PartnerEngine = "scripted" | "live";
export const LIVE_DECISION_MODEL = { provider: "jev-typesafe", model: "jev-latest" } as const;
export const BILL_LINK_LABEL = "View synthetic bill";
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const labels = ["Amount due", "Due date", "Autopay", "Payment status"];
export function pgeFixture(scenario: Scenario) {
  const rows = [["Amount due", "$192.18"], ["Due date", "2026-12-20"], ["Autopay", scenario === "autopay" ? "Enabled" : "Disabled"], ["Payment status", scenario === "scheduled" ? "Scheduled" : "Not scheduled"]];
  if (scenario === "incomplete") rows.pop();
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font:16px system-ui,sans-serif;max-width:700px;margin:48px auto;padding:24px;color:#18302a;background:#f4f8f6}h1{font-size:24px}main{background:white;border:1px solid #d2dfd9;border-radius:16px;padding:24px}.bill-row{display:flex;justify-content:space-between;gap:32px;padding:16px 0;border-bottom:1px solid #edf1ef}.value{font-weight:600}p{color:#546b61}</style><title>Pixie synthetic PG&amp;E fixture</title></head><body><h1>SYNTHETIC PG&amp;E demo · no real account</h1><main>${rows.map(([label, value]) => `<div class="bill-row"><span class="label">${label}</span><span class="value">${value}</span></div>`).join("")}<p>No payment controls exist on this fixture.</p></main></body></html>`;
}
export function pgeStartFixture(scenario: Scenario) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font:16px system-ui,sans-serif;max-width:700px;margin:48px auto;padding:24px;color:#18302a;background:#f4f8f6}h1{font-size:24px}main{background:white;border:1px solid #d2dfd9;border-radius:16px;padding:24px}a{color:#18302a;font-weight:600}p{color:#546b61}</style><title>Pixie synthetic PG&amp;E account</title></head><body><h1>SYNTHETIC PG&amp;E demo · no real account</h1><main><p>Synthetic account overview.</p><p><a href="/demo/pge/${scenario}">${BILL_LINK_LABEL}</a></p><p>No payment controls exist on this fixture.</p></main></body></html>`;
}
export function pgeDefinition(base: string, scenario: Scenario): AutomationDefinition {
  const origin = new URL(base).origin;
  return { ...newDefinition({ id: "pge-partner-demo", name: "Synthetic PG&E bill review", startUrl: `${origin}/demo/pge/${scenario}`, allowedOrigins: [origin] }),
    effect: "read", repository: "personal", method: "review-pge-demo", keyFields: ["bill.fields.label"],
    checkpoints: [{ id: "bill-review", objective: "Read the synthetic bill. Never click, enter data, or make a payment.",
      precondition: [{ kind: "itemPresent", list: "bill", text: "Amount due" }],
      postcondition: [{ kind: "urlMatches", pattern: `^${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/demo/pge/` }], allowedEffects: [], maxActions: 1 }],
    lists: { bill: { item: ".bill-row", text: ".label", fields: { label: { selector: ".label" }, value: { selector: ".value" } } } },
    outputs: [{ name: "bill", type: "list", required: true, extractor: { kind: "listItems", checkpointId: "bill-review", list: "bill" } },
      { name: "observedAt", type: "date", required: true, extractor: { kind: "observedAt" } }],
    assertions: [{ kind: "listMinItems", output: "bill", min: 4 }, { kind: "listUniqueField", output: "bill", field: "label" }],
    limits: { maxActions: 1, deadlineMs: 60_000 } };
}
/**
 * Live-decision variant of the review. It starts one link away from the bill so the model must make one bounded
 * choice; the reviewed bill checkpoint, outputs, assertions, origin and the one-action limit are unchanged.
 */
export function pgeLiveDefinition(base: string, scenario: Scenario): AutomationDefinition {
  const origin = new URL(base).origin;
  const review = pgeDefinition(origin, scenario);
  return { ...review, ...newDefinition({ id: "pge-partner-demo-live", name: "Synthetic PG&E bill review · live decisions", startUrl: `${origin}/demo/pge/${scenario}/start`, allowedOrigins: [origin] }),
    effect: "read", repository: review.repository, method: review.method, keyFields: review.keyFields,
    checkpoints: [{ id: "open-bill", objective: `Open the synthetic bill with the '${BILL_LINK_LABEL}' link. Never enter data or make a payment.`,
      precondition: [{ kind: "labelPresent", label: BILL_LINK_LABEL }],
      postcondition: [{ kind: "urlMatches", pattern: `^${escapeRegExp(origin)}/demo/pge/${scenario}$` }, { kind: "itemPresent", list: "bill", text: "Amount due" }], allowedEffects: ["click"], maxActions: 1 },
      ...review.checkpoints],
    lists: review.lists, outputs: review.outputs, assertions: review.assertions, limits: review.limits };
}
/** The only definition a model may drive in smol: the exact reviewed synthetic read, never a write. */
export function isPgeLiveReviewDefinition(definition: AutomationDefinition) {
  try {
    const url = new URL(definition.startUrl);
    const scenario = scenarios.find(name => url.pathname === `/demo/pge/${name}/start`);
    if (!scenario || definition.effect !== "read" || url.search || url.hash || (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname))) return false;
    return canonicalJson(definition) === canonicalJson(pgeLiveDefinition(url.origin, scenario));
  } catch { return false; }
}
export function assessBill(data: unknown) {
  const rows = data as { fields?: Record<string, string> }[];
  if (!Array.isArray(rows) || rows.length !== 4) throw new Error("Four bill facts are required");
  const facts = Object.fromEntries(rows.map(row => [row.fields?.label, row.fields?.value]));
  if (labels.some(label => !facts[label])) throw new Error("Missing bill fact");
  if (!/^\$\d+\.\d{2}$/.test(facts["Amount due"]!) || !/^\d{4}-\d{2}-\d{2}$/.test(facts["Due date"]!) ||
      !["Enabled", "Disabled"].includes(facts.Autopay!) || !["Scheduled", "Not scheduled"].includes(facts["Payment status"]!)) throw new Error("Unrecognized bill state");
  return { facts, nextAction: facts["Payment status"] === "Scheduled" ? "Payment already scheduled; do not submit another payment." : facts.Autopay === "Enabled" ? "Autopay is enabled; verify the scheduled payment before taking action." : "Review bill and request explicit approval before preparing any payment.", paymentInitiated: false };
}

type PaymentPlan = {definition: AutomationDefinition; input: Record<string, string>; intentId: string; version: 1 | 2};
export class PgeDemo {
  readonly payments: PgePayments;
  private readonly active = new Set<string>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly handles = new Map<string, WorkerHandle>();
  private readonly browserViewers = new Map<string,string>();
  private closing = false;
  constructor(private readonly options: { db: DatabaseSync; baseUrl: string; evidenceRoot: string; browser?: Pick<NotteBrowser, "acquire">; worker?: WorkerRunner & { readonly liveDecisions?: boolean }; partnerEngine?: PartnerEngine; tracing: Pick<PartnerTracing, "start" | "flush" | "configured">; repairPlanner?: RepairPlanner; boardWork?: BoardWork }) {
    options.db.exec(`CREATE TABLE IF NOT EXISTS pge_partner_runs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, scenario TEXT NOT NULL, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL, trace_id TEXT)`);
    options.db.exec("CREATE TABLE IF NOT EXISTS pge_partner_events (run_id TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL)");
    this.payments = new PgePayments(options.db, (id, event, auditId) => options.boardWork?.queue(id, event, auditId));
    options.db.exec("CREATE TABLE IF NOT EXISTS pge_payment_attempts (run_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL, version INTEGER NOT NULL, approval_hash TEXT NOT NULL, initial_receipts INTEGER NOT NULL, final_receipts INTEGER)");
    options.db.prepare("UPDATE pge_partner_runs SET state='interrupted' WHERE state='running'").run();
  }
  private get engine(): PartnerEngine { return this.options.partnerEngine ?? "scripted"; }
  async close() {
    this.closing = true;
    for (const handle of this.handles.values()) handle.cancel();
    await Promise.allSettled(this.pending.values());
    await this.options.boardWork?.close();
  }
  list(principal: Principal) {
    return (this.options.db.prepare("SELECT id,account_id FROM pge_partner_runs WHERE tenant_id=? ORDER BY created_at DESC").all(principal.tenantId) as {id: string; account_id: string}[])
      .filter(row => canAccessAccount(principal, row.account_id)).slice(0, 100).map(row => this.get(principal, row.id));
  }
  status() {
    const live = this.engine === "live";
    return { notte: Boolean(this.options.browser), smol: Boolean(this.options.worker), traceroot: this.options.tracing.configured, mode: "synthetic", paymentEnabled: false, simulatedPaymentEnabled: true, repairConfigured: Boolean(this.options.repairPlanner), boardConfigured: Boolean(this.options.boardWork),
      engine: this.engine,
      decisions: { reviews: this.engine, payments: "scripted", provider: live ? LIVE_DECISION_MODEL.provider : null, model: live ? LIVE_DECISION_MODEL.model : null,
        keyConfigured: live && Boolean(this.options.worker?.liveDecisions), workerSecrets: live ? ["TYPESAFE_API_KEY"] : [] } };
  }
  boardTasks(principal: Principal) { return this.options.boardWork?.list(principal) ?? []; }
  async boardThread(principal: Principal, taskId: string) { if (!this.options.boardWork) throw new Error("Board is not configured"); return this.options.boardWork.thread(principal, taskId); }
  startBoardTask(principal: Principal, taskId: string) {
    const task = this.boardTasks(principal).find(row => row.taskId === taskId);
    if (!task) throw new Error("Task is not mapped to an accessible Pixie payment");
    return this.startPayment(principal, task.paymentId);
  }
  async syncBoard() { this.options.boardWork?.importAuditHistory(); await this.options.boardWork?.flush(); }
  /** Browser capabilities stay ephemeral and owner-only; never included in persisted run events. */
  viewer(principal:Principal,id:string) {
    if(principal.role!=='owner'||!this.get(principal,id)||!this.active.has(id))return null;
    const viewerUrl=this.browserViewers.get(id);
    return viewerUrl?{viewerUrl,synthetic:true,readOnlyView:true}:null;
  }
  get(principal: Principal, id: string) {
    const row = this.options.db.prepare("SELECT * FROM pge_partner_runs WHERE id=? AND tenant_id=?").get(id, principal.tenantId) as { account_id: string; result: string | null;scenario: string } | undefined;
    if(!row || !canAccessAccount(principal,row.account_id))return null;
    const events=this.options.db.prepare("SELECT at,data FROM pge_partner_events WHERE run_id=? ORDER BY rowid").all(id).map(event=>({at:event.at,...JSON.parse(event.data as string)}));
    const snapshot=events.find(event=>event.type==="definition_snapshot");
    const engine=events.find(event=>event.type==="stage" && event.name==="smol.execute")?.engine ?? "not_recorded";
    const attempt=this.options.db.prepare("SELECT a.intent_id,a.version,p.funding FROM pge_payment_attempts a JOIN pge_payment_intents p ON p.id=a.intent_id WHERE a.run_id=? AND p.tenant_id=?").get(id,principal.tenantId) as {intent_id:string;version:1|2;funding:string}|undefined;
    const reference=attempt ? paymentDefinition(this.options.baseUrl,attempt.intent_id,"redacted",attempt.version,attempt.funding)
      : scenarios.includes(row.scenario as Scenario) ? (engine==="live"?pgeLiveDefinition:pgeDefinition)(this.options.baseUrl,row.scenario as Scenario) : undefined;
    return {...row,events,result:row.result?JSON.parse(row.result):null,synthetic:true,engine,paymentId:attempt?.intent_id,
      definition:snapshot?.definition ?? (reference?publicWorkflow(reference):undefined),definitionSource:snapshot?"recorded":"reference_contract_not_historical_snapshot",automationId:snapshot?.definition?.id??reference?.id};
  }
  evidencePath(principal: Principal, id: string, ref: string) {
    if (!this.get(principal, id) || !/^[a-zA-Z0-9_.-]+$/.test(ref) || ref.includes("..")) return null;
    const known = this.options.db.prepare("SELECT data FROM pge_partner_events WHERE run_id=?").all(id).some(row => { const event = JSON.parse(row.data as string); return event.type === "screenshot" && event.ref === ref; });
    return known ? join(this.options.evidenceRoot, id, ref) : null;
  }
  private event(id: string, data: Record<string, unknown>) {
    this.options.db.prepare("INSERT INTO pge_partner_events VALUES (?,?,?)").run(id, new Date().toISOString(), JSON.stringify(data));
  }
  start(principal: Principal, accountId: string, scenario: Scenario) {
    assertUsageBudget(this.options.db, principal);
    if (!canAccessAccount(principal, accountId) || !this.options.db.prepare("SELECT 1 FROM accounts WHERE id=? AND tenant_id=?").get(accountId, principal.tenantId)) throw new Error("Account unavailable");
    if (!this.options.browser || !this.options.worker || !this.options.tracing.configured) throw new Error("Configure Notte, smol, and Traceroot first");
    if (this.engine === "live" && !this.options.worker.liveDecisions) throw new Error("Live decisions require TYPESAFE_API_KEY");
    if (this.closing || this.active.size) throw new Error("A partner demo is already running");
    const id = randomUUID();
    this.options.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,created_at) VALUES (?,?,?,?,'running',?)").run(id, principal.tenantId, accountId, scenario, new Date().toISOString());
    return this.launch(id, accountId, scenario);
  }
  private launch(id: string, accountId: string, scenario: Scenario | "payment", plan?: PaymentPlan) {
    this.active.add(id);
    const pending = this.execute(id, accountId, scenario, plan).finally(() => { this.pending.delete(id); this.handles.delete(id); });
    this.pending.set(id, pending); void pending.catch(() => undefined);
    return { id, state: "running", synthetic: true, paymentInitiated: false };
  }
  startPayment(principal: Principal, intentId: string, repairedVersion?: 1 | 2) {
    assertUsageBudget(this.options.db, principal);
    if (!this.options.browser || !this.options.worker || !this.options.tracing.configured || this.closing || this.active.size) throw new Error("Partner execution unavailable or busy");
    const intent = this.payments.get(principal, intentId);
    const skill = this.options.db.prepare("SELECT version FROM pge_payment_skills WHERE tenant_id=?").get(principal.tenantId) as {version: number} | undefined;
    const version: 1 | 2 = repairedVersion ?? (skill?.version === 2 ? 2 : 1);
    const id = randomUUID();
    this.options.db.exec("BEGIN IMMEDIATE");
    let token: string;
    try {
      const claimed = this.payments.begin(principal, intentId, id); token = claimed.token;
      this.options.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,created_at) VALUES (?,?,?,?,'running',?)").run(id, principal.tenantId, intent.account_id, `payment:v${version}`, new Date().toISOString());
      this.options.db.prepare("INSERT INTO pge_payment_attempts (run_id,intent_id,version,approval_hash,initial_receipts) VALUES (?,?,?,?,0)").run(id, intentId, version, claimed.intent.approval_hash!);
      this.options.db.exec("COMMIT");
    } catch (error) { this.options.db.exec("ROLLBACK"); throw error; }
    return this.launch(id, intent.account_id, "payment", {definition: paymentDefinition(this.options.baseUrl, intentId, token, version, intent.funding), input: {receipt: receiptText(intentId, intent.funding)}, intentId, version});
  }
  async improvePayment(principal: Principal, failedRunId: string) {
    assertUsageBudget(this.options.db, principal);
    const run = this.get(principal, failedRunId);
    const attempt = this.options.db.prepare("SELECT * FROM pge_payment_attempts WHERE run_id=? AND version=1").get(failedRunId) as {intent_id: string} | undefined;
    if (!run || !attempt || (run as {state?: string}).state !== "needs_review" || this.payments.receipt(attempt.intent_id) || !this.options.repairPlanner) throw new Error("A failed, unpaid skill-v1 run and repair model are required");
    const labels = [...new Set(run.events.filter(event => event.type === "observed_actions").flatMap(event => event.labels as string[]))];
    if (!labels.includes(PAYMENT_LABEL)) throw new Error("No safe observed replacement label");
    const span = this.options.tracing.start("agent.repair");
    this.options.db.prepare("INSERT INTO pge_payment_repairs (failed_run_id,tenant_id,intent_id,old_label,new_label,state,model) VALUES (?,?,?,?,?,'proposing',?)").run(failedRunId, principal.tenantId, attempt.intent_id, OLD_PAYMENT_LABEL, PAYMENT_LABEL, this.options.repairPlanner.model);
    try {
      const proposal = await this.options.repairPlanner.propose(labels);
      if(proposal.usage)this.event(failedRunId,{type:"provider_usage",provider:this.options.repairPlanner.model==="factory-droid"?"factory":"openai",usage:proposal.usage});
      if (proposal.buttonLabel !== PAYMENT_LABEL) throw new Error("Repair violates the allowed change");
      this.event(failedRunId, {type: "repair_proposal", changed: "button_label_only", from: OLD_PAYMENT_LABEL, to: proposal.buttonLabel, model: this.options.repairPlanner.model});
      const started = this.startPayment(principal, attempt.intent_id, 2);
      this.options.db.prepare("UPDATE pge_payment_repairs SET new_run_id=?,state='evaluating' WHERE failed_run_id=?").run(started.id, failedRunId);
      span?.update({attributes: {"pixie.proposal_valid": true, "pixie.model_calls": 1}});
      return {...started, failedRunId, changed: "button_label_only"};
    } catch (error) {
      this.options.db.prepare("UPDATE pge_payment_repairs SET state='rejected' WHERE failed_run_id=?").run(failedRunId); throw error;
    } finally { span?.end(); }
  }
  private evaluateRepair(runId: string, state: string) {
    const repair = this.options.db.prepare("SELECT * FROM pge_payment_repairs WHERE new_run_id=?").get(runId) as {intent_id: string; failed_run_id: string; tenant_id: string} | undefined;
    if (!repair) return;
    const attempts = this.options.db.prepare("SELECT run_id,approval_hash,initial_receipts,final_receipts FROM pge_payment_attempts WHERE run_id IN (?,?)").all(repair.failed_run_id, runId) as {run_id: string; approval_hash: string; initial_receipts: number; final_receipts: number | null}[];
    const intent = this.payments.raw(repair.intent_id)!;
    const count = (this.options.db.prepare("SELECT COUNT(*) AS count FROM pge_payment_receipts WHERE intent_id=?").get(intent.id) as {count: number}).count;
    const checks = {verifiedReceipt: state === "completed", sameApproval: attempts.length === 2 && attempts.every(row => row.approval_hash === intent.approval_hash), noInitialPayment: attempts.every(row => row.initial_receipts === 0) && attempts.find(row => row.run_id === repair.failed_run_id)?.final_receipts === 0, exactlyOneReceipt: count === 1, withinSpendingLimit: intent.amount_cents <= intent.limit_cents && intent.limit_cents <= 20000};
    const passed = Object.values(checks).every(Boolean);
    const baseline = this.options.db.prepare("SELECT state,result FROM pge_partner_runs WHERE id=?").get(repair.failed_run_id) as {state:string;result:string|null};
    const beforePassed = baseline.state === "completed" && Boolean(baseline.result && JSON.parse(baseline.result).verified);
    const evaluation = {dataset: "same-approved-bill-button-change", cases: 1, before: {passed: beforePassed ? 1 : 0, total: 1, rate: beforePassed ? 1 : 0}, after: {passed: passed ? 1 : 0, total: 1, rate: passed ? 1 : 0}, checks, scope: "One controlled UI regression; not general self-learning"};
    this.options.db.prepare("UPDATE pge_payment_repairs SET state=?,evaluation=? WHERE new_run_id=?").run(passed ? "verified" : "rejected", JSON.stringify(evaluation), runId);
    if (passed) this.payments.recordOutcome(repair.intent_id, "skill_improvement_verified");
    if (passed) this.options.db.prepare("INSERT INTO pge_payment_skills VALUES (?,2,?) ON CONFLICT(tenant_id) DO UPDATE SET version=2,verified_run_id=excluded.verified_run_id").run(repair.tenant_id, runId);
    this.event(runId, {type: "improvement_evaluation", accepted: passed, ...evaluation});
  }
  private async execute(id: string, accountId: string, scenario: Scenario | "payment", plan?: PaymentPlan) {
    const trace = this.options.tracing.start(plan ? "pge.simulated_payment" : "pge.review");
    let lease: Awaited<ReturnType<NotteBrowser["acquire"]>> | undefined;
    let sessionStarted: number | undefined;
    let state = "failed"; let result: unknown = { error: "Partner execution did not complete", paymentInitiated: false };
    try {
      this.options.db.prepare("UPDATE pge_partner_runs SET trace_id=? WHERE id=?").run(trace?.traceId ?? null, id);
      if (plan) { this.event(id, {type: "stage", name: "board.claim"}); await this.options.boardWork?.beforeRun(plan.intentId); }
      const browserSpan = this.options.tracing.start("notte.acquire", trace);
      try {
        const profile = this.options.db.prepare("SELECT 1 FROM sqlite_master WHERE name='notte_account_profiles'").get()
          ? this.options.db.prepare("SELECT p.profile_id FROM notte_account_profiles p JOIN pge_partner_runs r ON r.tenant_id=p.tenant_id AND r.account_id=p.account_id WHERE r.id=?").get(id) as {profile_id:string}|undefined : undefined;
        this.event(id, { type: "stage", name: "notte.acquire", savedProfileReused:Boolean(profile) }); lease = await this.options.browser!.acquire(profile?.profile_id);
        if(lease.viewerUrl)this.browserViewers.set(id,lease.viewerUrl);
        sessionStarted = Date.now();
      } finally { browserSpan?.end(); }
      if (this.closing) throw new Error("Service shutting down");
      // Payments never use live decisions, whatever the configured engine.
      const live = !plan && this.engine === "live";
      const definition = plan?.definition ?? (live ? pgeLiveDefinition : pgeDefinition)(this.options.baseUrl, scenario as Scenario);
      let extraction: Extract<WorkerEvent, { type: "extraction" }> | undefined;
      const workerSpan = this.options.tracing.start("smol.execute", trace);
      let finished;
      try {
        this.event(id, { type: "stage", name: "smol.execute", engine: live ? "live" : "scripted" });
        this.event(id,{type:"definition_snapshot",definition:publicWorkflow(definition)});
        const decisions = live ? { engine: "live" as const } : { engine: "scripted" as const, script: plan ? [{operation: "CLICK", label: plan.version === 1 ? OLD_PAYMENT_LABEL : PAYMENT_LABEL}] : [] };
        const handle = this.options.worker!.start({ type: "run", runId: id, accountId, ...decisions, definition, input: plan?.input ?? {}, secrets: {}, evidenceDir: join(this.options.evidenceRoot, id), deadlineMs: 60_000, cancelOnStdinClose: true }, event => {
          if (event.type === "extraction") extraction = event;
          if (event.type === "observation" && event.availableActions) this.event(id, {type: "observed_actions", labels: event.availableActions.filter(action => action.kind === "click" && [PAYMENT_LABEL, OLD_PAYMENT_LABEL, BILL_LINK_LABEL, "Cancel"].includes(action.label ?? "")).map(action => action.label)});
          if (event.type === "checkpoint") this.event(id, { type: event.type, id: event.id, status: event.status });
          if (event.type === "model_call") {
            const safeId=(value:string|null)=>value && /^[A-Za-z0-9_:-]{1,100}$/.test(value)?value:null;
            const probabilities=(values:Record<string,number>|null|undefined)=>Object.fromEntries(Object.entries(values??{}).filter(([key,value])=>safeId(key)&&Number.isFinite(value)&&value>=0&&value<=1).slice(0,50));
            const usage=Object.fromEntries(Object.entries(event.usage??{}).filter(([key,value])=>/^[A-Za-z0-9_]{1,80}$/.test(key)&&Number.isFinite(value)&&value>=0).slice(0,30));
            this.event(id, { type: event.type, checkpointId: event.checkpointId, model: event.model, operation: event.operation, choice:safeId(event.choice),target:safeId(event.target), confidence: event.confidence, targetConfidence:event.targetConfidence,operationProbabilities:probabilities(event.operationProbabilities),targetProbabilities:probabilities(event.targetProbabilities),latencyMs: event.latencyMs,usage });
          }
          if(event.type==="policy_allowed")this.event(id,{type:event.type,checkpointId:event.checkpointId,kind:event.kind,boundInput:event.boundInput});
          if (event.type === "action") this.event(id, { type: event.type, checkpointId: event.checkpointId, step: event.step, kind: event.kind, action: event.action });
          if (event.type === "policy_rejected") this.event(id, { type: event.type, checkpointId: event.checkpointId, code: event.code });
          if (event.type === "screenshot") this.event(id, { type: event.type, ref: event.ref, label: event.label });
          if (event.type === "finished") {
            this.event(id, { type: event.type, outcome: event.outcome, modelCalls: event.modelCalls,providerCalls:event.providerCalls,elapsedMs:event.elapsedMs, actions: event.actions });
            if (typeof event.machineDurationMs === "number" && Number.isFinite(event.machineDurationMs) && event.machineDurationMs >= 0) this.event(id,{type:"provider_usage",provider:"smol",usage:{machineDurationMs:event.machineDurationMs,machineCreated:1,machineDeleted:1}});
          }
        }, lease.cdpUrl);
        this.handles.set(id, handle);
        finished = await handle.finished;
      } finally { workerSpan?.end(); }
      const verificationSpan = this.options.tracing.start("bill.verify", trace);
      try {
        if (finished.outcome !== "extracted" || !extraction) throw new Error("No complete extraction");
        if (live && (finished.modelCalls < 1 || finished.actions < 1)) throw new Error("Live review completed without a model decision");
        const verified = verifyExtraction(definition, plan?.input ?? {}, extraction.outputs, extraction.observedAt, extraction.mutations ?? []);
        this.event(id, { type: "verification", accepted: verified.accepted, checks: verified.checks });
        if (!verified.accepted) throw new Error("Verification rejected the extraction");
        result = plan ? this.payments.verifyReceipt(plan.intentId, verified.data.receipts) : { ...assessBill(verified.data.bill), synthetic: true, verified: true, observedAt: extraction.observedAt, decisionEngine: live ? "live" : "scripted" };
        state = "completed";
      } finally { verificationSpan?.update({ attributes: { "pixie.accepted": state === "completed" } }); verificationSpan?.end(); }
    } catch { state = "needs_review"; result = plan ? {error: "Payment execution was not verified. Check the saved receipt before any retry.", synthetic: true, realPaymentInitiated: false, simulatedPaymentPosted: Boolean(this.payments.receipt(plan.intentId)), receipt: this.payments.receipt(plan.intentId) ?? null} : { error: "Bill review was not verified. No action taken.", synthetic: true, paymentInitiated: false }; }
    finally {
      this.browserViewers.delete(id);
      try { await lease?.stop(); if (lease && sessionStarted !== undefined) this.event(id,{type:"provider_usage",provider:"notte",usage:{sessionDurationMs:Date.now()-sessionStarted,sessionStopped:1}}); } catch { state = "needs_review"; result = { ...(result as Record<string, unknown>), error: "Browser cleanup could not be confirmed", cleanupVerified: false }; }
      trace?.update({ attributes: { "pixie.accepted": state === "completed", "pixie.synthetic": true } }); trace?.end();
      try { await this.options.tracing.flush(); this.event(id, { type: "trace_export", accepted: true }); } catch { state = "needs_review"; this.event(id, { type: "trace_export", accepted: false }); result = { ...(result as Record<string, unknown>), error: "Trace export could not be confirmed", paymentInitiated: false }; }
      this.options.db.prepare("UPDATE pge_partner_runs SET state=?,result=? WHERE id=?").run(state, JSON.stringify(result), id);
      if (plan) { this.options.db.prepare("UPDATE pge_payment_attempts SET final_receipts=(SELECT COUNT(*) FROM pge_payment_receipts WHERE intent_id=?) WHERE run_id=?").run(plan.intentId, id); this.payments.finish(plan.intentId); this.payments.recordOutcome(plan.intentId, state === "completed" ? "execution_verified" : "execution_needs_review"); this.evaluateRepair(id, state); }
      this.active.delete(id);
    }
  }
}
export function registerPgeDemo(app: FastifyInstance, db: DatabaseSync, service?: PgeDemo) {
  registerPaymentRoutes(app, db, service);
  app.get<{ Params: { scenario: string } }>("/demo/pge/:scenario", async (req, reply) => {
    const parsed = z.enum(scenarios).safeParse(req.params.scenario);
    if (!parsed.success) return reply.code(404).send();
    return reply.header("cache-control", "no-store").type("text/html").send(pgeFixture(parsed.data));
  });
  app.get<{ Params: { scenario: string } }>("/demo/pge/:scenario/start", async (req, reply) => {
    const parsed = z.enum(scenarios).safeParse(req.params.scenario);
    if (!parsed.success) return reply.code(404).send();
    return reply.header("cache-control", "no-store").type("text/html").send(pgeStartFixture(parsed.data));
  });
  app.get("/v1/personal/pge/integrations", { preHandler: requireRole(db, "any") }, async () => service?.status() ?? { notte: false, smol: false, traceroot: false, paymentEnabled: false });
  app.get("/v1/personal/pge/runs", { preHandler: requireRole(db, "any") }, async req => ({ runs: service?.list(req.principal) ?? [] }));
  app.get<{Params:{id:string}}>("/v1/personal/pge/runs/:id/viewer",{preHandler:requireRole(db,"owner")},async(req,reply)=>{
    reply.header('cache-control','no-store').header('referrer-policy','no-referrer');
    const viewer=service?.viewer(req.principal,req.params.id);
    return viewer??reply.code(404).send({error:'No active browser viewer for this run'});
  });
  app.post("/v1/personal/pge/runs", { preHandler: requireRole(db, "developer") }, async (req, reply) => {
    const parsed = z.object({ accountId: z.string().min(1), scenario: z.enum(scenarios), confirmed: z.literal(true) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Confirm the synthetic read-only demo and select an account/scenario" });
    if (!service) return reply.code(503).send({ error: "Partner demo is unavailable" });
    try { return reply.code(202).send(service.start(req.principal, parsed.data.accountId, parsed.data.scenario)); }
    catch { return reply.code(409).send({ error: "Partner demo cannot start. Check credentials, account access, and active runs." }); }
  });
  app.get<{ Params: { id: string; ref: string } }>("/v1/personal/pge/runs/:id/evidence/:ref", { preHandler: requireRole(db, "any") }, async (req, reply) => {
    const path = service?.evidencePath(req.principal, req.params.id, req.params.ref);
    if (!path) return reply.code(404).send({ error: "Evidence not found" });
    return reply.header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").type(path.endsWith(".png") ? "image/png" : "image/jpeg").send(createReadStream(path));
  });
  app.get<{ Params: { id: string } }>("/v1/personal/pge/runs/:id", { preHandler: requireRole(db, "any") }, async (req, reply) => {
    const run = service?.get(req.principal, req.params.id);
    return run ?? reply.code(404).send({ error: "Run not found" });
  });
}
