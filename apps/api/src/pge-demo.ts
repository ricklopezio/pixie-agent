import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createReadStream } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { newDefinition, verifyExtraction, type AutomationDefinition } from "@gateway/definition";
import { z } from "zod";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";
import type { WorkerEvent, WorkerRunner, WorkerHandle } from "./worker.js";
import type { NotteBrowser } from "./partner-browser.js";
import { PartnerTracing } from "./partner-tracing.js";

export const scenarios = ["unpaid", "autopay", "scheduled", "incomplete"] as const;
export type Scenario = typeof scenarios[number];
const labels = ["Amount due", "Due date", "Autopay", "Payment status"];
export function pgeFixture(scenario: Scenario) {
  const rows = [["Amount due", "$192.18"], ["Due date", "2026-12-20"], ["Autopay", scenario === "autopay" ? "Enabled" : "Disabled"], ["Payment status", scenario === "scheduled" ? "Scheduled" : "Not scheduled"]];
  if (scenario === "incomplete") rows.pop();
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font:16px system-ui,sans-serif;max-width:700px;margin:48px auto;padding:24px;color:#18302a;background:#f4f8f6}h1{font-size:24px}main{background:white;border:1px solid #d2dfd9;border-radius:16px;padding:24px}.bill-row{display:flex;justify-content:space-between;gap:32px;padding:16px 0;border-bottom:1px solid #edf1ef}.value{font-weight:600}p{color:#546b61}</style><title>Pixie synthetic PG&amp;E fixture</title></head><body><h1>SYNTHETIC PG&amp;E demo · no real account</h1><main>${rows.map(([label, value]) => `<div class="bill-row"><span class="label">${label}</span><span class="value">${value}</span></div>`).join("")}<p>No payment controls exist on this fixture.</p></main></body></html>`;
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
export function assessBill(data: unknown) {
  const rows = data as { fields?: Record<string, string> }[];
  if (!Array.isArray(rows) || rows.length !== 4) throw new Error("Four bill facts are required");
  const facts = Object.fromEntries(rows.map(row => [row.fields?.label, row.fields?.value]));
  if (labels.some(label => !facts[label])) throw new Error("Missing bill fact");
  if (!/^\$\d+\.\d{2}$/.test(facts["Amount due"]!) || !/^\d{4}-\d{2}-\d{2}$/.test(facts["Due date"]!) ||
      !["Enabled", "Disabled"].includes(facts.Autopay!) || !["Scheduled", "Not scheduled"].includes(facts["Payment status"]!)) throw new Error("Unrecognized bill state");
  return { facts, nextAction: facts["Payment status"] === "Scheduled" ? "Payment already scheduled; do not submit another payment." : facts.Autopay === "Enabled" ? "Autopay is enabled; verify the scheduled payment before taking action." : "Review bill and request explicit approval before preparing any payment.", paymentInitiated: false };
}

export class PgeDemo {
  private readonly active = new Set<string>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly handles = new Map<string, WorkerHandle>();
  private closing = false;
  constructor(private readonly options: { db: DatabaseSync; baseUrl: string; evidenceRoot: string; browser?: Pick<NotteBrowser, "acquire">; worker?: WorkerRunner; tracing: Pick<PartnerTracing, "start" | "flush" | "configured"> }) {
    options.db.exec(`CREATE TABLE IF NOT EXISTS pge_partner_runs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL, scenario TEXT NOT NULL, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL, trace_id TEXT)`);
    options.db.exec("CREATE TABLE IF NOT EXISTS pge_partner_events (run_id TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL)");
    options.db.prepare("UPDATE pge_partner_runs SET state='interrupted' WHERE state='running'").run();
  }
  async close() {
    this.closing = true;
    for (const handle of this.handles.values()) handle.cancel();
    await Promise.allSettled(this.pending.values());
  }
  list(principal: Principal) {
    return (this.options.db.prepare("SELECT id,account_id FROM pge_partner_runs WHERE tenant_id=? ORDER BY created_at DESC").all(principal.tenantId) as {id: string; account_id: string}[])
      .filter(row => canAccessAccount(principal, row.account_id)).slice(0, 20).map(row => this.get(principal, row.id));
  }
  status() { return { notte: Boolean(this.options.browser), smol: Boolean(this.options.worker), traceroot: this.options.tracing.configured, mode: "synthetic-read-only", paymentEnabled: false }; }
  get(principal: Principal, id: string) {
    const row = this.options.db.prepare("SELECT * FROM pge_partner_runs WHERE id=? AND tenant_id=?").get(id, principal.tenantId) as { account_id: string; result: string | null } | undefined;
    return row && canAccessAccount(principal, row.account_id) ? { ...row, events: this.options.db.prepare("SELECT at,data FROM pge_partner_events WHERE run_id=? ORDER BY rowid").all(id).map(event => ({ at: event.at, ...JSON.parse(event.data as string) })), result: row.result ? JSON.parse(row.result) : null, synthetic: true } : null;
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
    if (!canAccessAccount(principal, accountId) || !this.options.db.prepare("SELECT 1 FROM accounts WHERE id=? AND tenant_id=?").get(accountId, principal.tenantId)) throw new Error("Account unavailable");
    if (!this.options.browser || !this.options.worker || !this.options.tracing.configured) throw new Error("Configure Notte, smol, and Traceroot first");
    if (this.closing || this.active.size) throw new Error("A partner demo is already running");
    const id = randomUUID();
    this.options.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,created_at) VALUES (?,?,?,?,'running',?)").run(id, principal.tenantId, accountId, scenario, new Date().toISOString());
    this.active.add(id);
    const pending = this.execute(id, accountId, scenario).finally(() => { this.pending.delete(id); this.handles.delete(id); });
    this.pending.set(id, pending); void pending.catch(() => undefined);
    return { id, state: "running", synthetic: true, paymentInitiated: false };
  }
  private async execute(id: string, accountId: string, scenario: Scenario) {
    const trace = this.options.tracing.start("pge.review");
    let lease: Awaited<ReturnType<NotteBrowser["acquire"]>> | undefined;
    let state = "failed"; let result: unknown = { error: "Partner execution did not complete", paymentInitiated: false };
    try {
      this.options.db.prepare("UPDATE pge_partner_runs SET trace_id=? WHERE id=?").run(trace?.traceId ?? null, id);
      const browserSpan = this.options.tracing.start("notte.acquire", trace);
      try { this.event(id, { type: "stage", name: "notte.acquire" }); lease = await this.options.browser!.acquire(); } finally { browserSpan?.end(); }
      if (this.closing) throw new Error("Service shutting down");
      const definition = pgeDefinition(this.options.baseUrl, scenario);
      let extraction: Extract<WorkerEvent, { type: "extraction" }> | undefined;
      const workerSpan = this.options.tracing.start("smol.execute", trace);
      let finished;
      try {
        this.event(id, { type: "stage", name: "smol.execute" });
        const handle = this.options.worker!.start({ type: "run", runId: id, accountId, engine: "scripted", script: [], definition, input: {}, secrets: {}, evidenceDir: join(this.options.evidenceRoot, id), deadlineMs: 60_000, cancelOnStdinClose: true }, event => {
          if (event.type === "extraction") extraction = event;
          if (event.type === "checkpoint") this.event(id, { type: event.type, id: event.id, status: event.status });
          if (event.type === "screenshot") this.event(id, { type: event.type, ref: event.ref, label: event.label });
          if (event.type === "finished") this.event(id, { type: event.type, outcome: event.outcome });
        }, lease.cdpUrl);
        this.handles.set(id, handle);
        finished = await handle.finished;
      } finally { workerSpan?.end(); }
      const verificationSpan = this.options.tracing.start("bill.verify", trace);
      try {
        if (finished.outcome !== "extracted" || !extraction) throw new Error("No complete extraction");
        const verified = verifyExtraction(definition, {}, extraction.outputs, extraction.observedAt);
        this.event(id, { type: "verification", accepted: verified.accepted, checks: verified.checks });
        if (!verified.accepted) throw new Error("Verification rejected the extraction");
        result = { ...assessBill(verified.data.bill), synthetic: true, verified: true, observedAt: extraction.observedAt };
        state = "completed";
      } finally { verificationSpan?.update({ attributes: { "pixie.accepted": state === "completed" } }); verificationSpan?.end(); }
    } catch { state = "needs_review"; result = { error: "Bill review was not verified. No action taken.", synthetic: true, paymentInitiated: false }; }
    finally {
      try { await lease?.stop(); } catch { state = "needs_review"; result = { error: "Browser cleanup could not be confirmed", paymentInitiated: false }; }
      trace?.update({ attributes: { "pixie.accepted": state === "completed", "pixie.synthetic": true } }); trace?.end();
      try { await this.options.tracing.flush(); this.event(id, { type: "trace_export", accepted: true }); } catch { state = "needs_review"; this.event(id, { type: "trace_export", accepted: false }); result = { ...(result as Record<string, unknown>), error: "Trace export could not be confirmed", paymentInitiated: false }; }
      this.options.db.prepare("UPDATE pge_partner_runs SET state=?,result=? WHERE id=?").run(state, JSON.stringify(result), id);
      this.active.delete(id);
    }
  }
}
export function registerPgeDemo(app: FastifyInstance, db: DatabaseSync, service?: PgeDemo) {
  app.get<{ Params: { scenario: string } }>("/demo/pge/:scenario", async (req, reply) => {
    const parsed = z.enum(scenarios).safeParse(req.params.scenario);
    if (!parsed.success) return reply.code(404).send();
    return reply.header("cache-control", "no-store").type("text/html").send(pgeFixture(parsed.data));
  });
  app.get("/v1/personal/pge/integrations", { preHandler: requireRole(db, "any") }, async () => service?.status() ?? { notte: false, smol: false, traceroot: false, paymentEnabled: false });
  app.get("/v1/personal/pge/runs", { preHandler: requireRole(db, "any") }, async req => ({ runs: service?.list(req.principal) ?? [] }));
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
