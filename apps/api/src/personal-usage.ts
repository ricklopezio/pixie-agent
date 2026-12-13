import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";

const metric = z.number().finite().nonnegative().nullable().optional();
const count = z.number().int().nonnegative().nullable().optional();
const identifier = z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:/-]+$/);
const usageSchema = z.object({ tenantId: identifier, accountId: identifier.nullable().optional(), provider: identifier, sourceId: identifier, runId: identifier.nullable().optional(), operation: identifier, model: identifier.nullable().optional(), kind: z.enum(["model", "browser", "compute", "api"]), at: z.iso.datetime().optional(), calls: z.number().int().min(0).max(1_000_000).optional(), inputTokens: count, outputTokens: count, durationMs: metric, actualCostUsd: metric, estimatedCostUsd: metric, credits: metric, estimateSource: z.string().min(1).max(120).regex(/^[A-Za-z0-9 _.:/-]+$/).nullable().optional() }).strict();
export type UsageInput = z.input<typeof usageSchema>;
export interface EstimateDetails { method: string; amountUsd: number; measuredUnits: number; unit: string; rateUsd: number | null; rates?: { inputUsdPerMillion: number; outputUsdPerMillion: number }; sourceUrl: string; checkedAt: string; coverage: "component" | "minimum" | "token-rate" | "partial-token-rate"; exclusions: string[] }
export interface UsageRecord { id: string; accountId: string | null; provider: string; sourceId: string; runId: string | null; operation: string; model: string | null; kind: "model" | "browser" | "compute" | "api"; at: string; calls: number; inputTokens: number | null; outputTokens: number | null; durationMs: number | null; actualCostUsd: number | null; estimatedCostUsd: number | null; credits: number | null; estimateSource: string | null; source: string; estimateDetails?: EstimateDetails; lifecycleDurationMs?: number | null; observedDurationMs?: number | null; machineExecuted?: boolean }

const RATE_CHECKED_AT = "2026-12-13";
export const USAGE_RATE_SOURCES = [
  { provider: "jev-typesafe", url: "https://typesafe.ai/pricing", checkedAt: RATE_CHECKED_AT, formula: "$0.042 per million reported input tokens; output tokens free" },
  { provider: "notte", url: "https://www.notte.cc/pricing", checkedAt: RATE_CHECKED_AT, formula: "$0.01 per observed browser-session hour; excludes proxy/model usage and unspecified billing rounding" },
  { provider: "smol", url: "https://www.smolmachines.com/pricing", checkedAt: RATE_CHECKED_AT, formula: "$0.04 per observed running-machine hour, one-minute minimum; base component only" },
  { provider: "openai", url: "https://developers.openai.com/api/docs/models/compare?model=gpt-5.4-mini", checkedAt: RATE_CHECKED_AT, formula: "GPT-5.4 mini Standard: $0.75/M input and $4.50/M output; uncached input assumption" }
] as const;
/** Published-rate estimates never mutate measured usage or become actual billed charges. */
export function applyPublishedUsageEstimate(row: UsageRecord): UsageRecord {
  if (row.estimatedCostUsd !== null) return row;
  const details = (method: string, measuredUnits: number, unit: string, rateUsd: number, coverage: EstimateDetails["coverage"], exclusions: string[]): UsageRecord => {
    const source = USAGE_RATE_SOURCES.find(source => source.provider === row.provider)!;
    const amountUsd = measuredUnits * rateUsd;
    return { ...row, estimatedCostUsd: amountUsd, estimateSource: method, estimateDetails: { method, amountUsd, measuredUnits, unit, rateUsd, sourceUrl: source.url, checkedAt: RATE_CHECKED_AT, coverage, exclusions } };
  };
  if (row.provider === "jev-typesafe" && row.inputTokens !== null) return details("Jev published input-token rate", row.inputTokens / 1_000_000, "million input tokens", .042, "token-rate", ["Contract discounts, credits and taxes are not applied"]);
  if (row.provider === "notte") {
    const duration = number(row.lifecycleDurationMs ?? row.observedDurationMs ?? (row.operation === "session-lifecycle" ? row.durationMs : null));
    if (duration != null) return details(row.lifecycleDurationMs != null ? "Notte observed session-duration component" : "Notte minimum observed session window", duration / 3_600_000, "browser-session hours", .01, "component", ["Proxies and bandwidth", "Managed model or function usage", "Provider billing rounding", "Subscription fees, credits, taxes and unobserved session time"]);
  }
  if (row.provider === "smol") {
    const duration = number(row.lifecycleDurationMs ?? (row.operation === "machine-lifecycle" ? row.durationMs : null));
    if (duration != null) return details("smol observed machine base component", Math.max(duration, 60_000) / 3_600_000, "machine hours with one-minute minimum", .04, "component", ["Active CPU", "Actual RSS memory", "Disk and egress", "Plan fees, credits, taxes and provisioning time before observation"]);
    if (row.machineExecuted) return details("smol one-minute base minimum only", 1 / 60, "minimum machine hours", .04, "minimum", ["Additional running time is unknown", "Active CPU and actual RSS memory", "Disk, egress, plan fees, credits and taxes"]);
  }
  if (row.provider === "openai" && row.model && /^gpt-5\.4-mini(?:-\d{4}-\d{2}-\d{2})?$/.test(row.model) && (row.inputTokens !== null || row.outputTokens !== null)) {
    const source = USAGE_RATE_SOURCES.find(source => source.provider === "openai")!;
    const amountUsd = ((row.inputTokens ?? 0) * .75 + (row.outputTokens ?? 0) * 4.5) / 1_000_000;
    return { ...row, estimatedCostUsd: amountUsd, estimateSource: "GPT-5.4 mini Standard token-rate estimate", estimateDetails: { method: "GPT-5.4 mini Standard uncached token rates", amountUsd, measuredUnits: (row.inputTokens ?? 0) + (row.outputTokens ?? 0), unit: "reported input plus output tokens", rateUsd: null, rates: { inputUsdPerMillion: .75, outputUsdPerMillion: 4.5 }, sourceUrl: source.url, checkedAt: RATE_CHECKED_AT, coverage: row.inputTokens === null || row.outputTokens === null ? "partial-token-rate" : "token-rate", exclusions: ["Cached-input discounts and other service tiers", ...(row.inputTokens === null ? ["Input tokens not recorded"] : []), ...(row.outputTokens === null ? ["Output tokens not recorded"] : []), "Credits and taxes"] } };
  }
  return row;
}

const exists = (db: DatabaseSync, name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name));
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const token = (value: unknown): number | null => { const parsed = number(value); return parsed !== null && Number.isInteger(parsed) ? parsed : null; };

export function initializePersonalUsage(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_provider_usage(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,account_id TEXT,provider TEXT NOT NULL,source_id TEXT NOT NULL,run_id TEXT,operation TEXT NOT NULL,model TEXT,kind TEXT NOT NULL,at TEXT NOT NULL,calls INTEGER NOT NULL,input_tokens INTEGER,output_tokens INTEGER,duration_ms REAL,actual_cost_usd REAL,estimated_cost_usd REAL,estimate_source TEXT,credits REAL,UNIQUE(tenant_id,provider,source_id));
    CREATE INDEX IF NOT EXISTS personal_provider_usage_month ON personal_provider_usage(tenant_id,at);
    CREATE TABLE IF NOT EXISTS personal_usage_budgets(tenant_id TEXT PRIMARY KEY,monthly_budget_cents INTEGER,updated_at TEXT NOT NULL,updated_by TEXT NOT NULL);`);
  if (!(db.prepare("PRAGMA table_info(personal_provider_usage)").all() as { name: string }[]).some(row => row.name === "credits")) db.exec("ALTER TABLE personal_provider_usage ADD COLUMN credits REAL");
}
/** Ingest metadata only. Missing numbers stay null; estimates require their own provenance. */
export function recordProviderUsage(db: DatabaseSync, input: UsageInput) {
  initializePersonalUsage(db);
  const row = usageSchema.parse(input);
  if (row.accountId && !db.prepare("SELECT 1 FROM accounts WHERE id=? AND tenant_id=?").get(row.accountId, row.tenantId)) throw new Error("Usage account is unavailable");
  if (row.estimatedCostUsd != null && !row.estimateSource) throw new Error("Cost estimates require provenance");
  const id = randomUUID();
  db.prepare("INSERT OR IGNORE INTO personal_provider_usage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, row.tenantId, row.accountId ?? null, row.provider, row.sourceId, row.runId ?? null, row.operation, row.model ?? null, row.kind, row.at ?? new Date().toISOString(), row.calls ?? 1, row.inputTokens ?? null, row.outputTokens ?? null, row.durationMs ?? null, row.actualCostUsd ?? null, row.estimatedCostUsd ?? null, row.estimateSource ?? null, row.credits ?? null);
  return db.prepare("SELECT id FROM personal_provider_usage WHERE tenant_id=? AND provider=? AND source_id=?").get(row.tenantId, row.provider, row.sourceId) as { id: string };
}
/** Extract token fields only; never retain provider response bodies or credentials. */
export function usageTokenCounts(usage: unknown) {
  const row = usage && typeof usage === "object" ? usage as Record<string, unknown> : {};
  return { inputTokens: token(row.input_tokens ?? row.prompt_tokens ?? row.inputTokens), outputTokens: token(row.output_tokens ?? row.completion_tokens ?? row.outputTokens) };
}
const month = (now: Date) => ({ start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(), label: now.toISOString().slice(0, 7), timezone: "UTC" });
const parse = (value: string): Record<string, unknown> | null => { try { const data = JSON.parse(value); return data && typeof data === "object" && !Array.isArray(data) ? data : null; } catch { return null; } };
function historicalUsage(db: DatabaseSync, principal: Principal, start: string, end: string, stored: UsageRecord[]) {
  const records: UsageRecord[] = [];
  const already = (runId: string, provider: string) => stored.some(row => row.runId === runId && row.provider === provider);
  if (exists(db, "pge_partner_events") && exists(db, "pge_partner_runs")) {
    const events = db.prepare("SELECT e.rowid AS id,e.run_id,e.at,e.data,r.account_id FROM pge_partner_events e JOIN pge_partner_runs r ON r.id=e.run_id WHERE r.tenant_id=? AND e.at>=? AND e.at<? ORDER BY e.rowid").all(principal.tenantId, start, end) as { id: number; run_id: string; at: string; data: string; account_id: string }[];
    const reported = new Map<string, Record<string, unknown>>();
    const finished = new Map<string, { elapsedMs: number | null; outcome: string; at: string }>();
    const workerStarted = new Map<string, string>();
    for (const event of events) {
      const data = parse(event.data);
      if (data?.type === "provider_usage" && typeof data.provider === "string" && data.usage && typeof data.usage === "object") reported.set(`${event.run_id}:${data.provider}`, data.usage as Record<string, unknown>);
      if (data?.type === "finished") finished.set(event.run_id, { elapsedMs: number(data.elapsedMs), outcome: String(data.outcome), at: event.at });
      if (data?.type === "stage" && data.name === "smol.execute") workerStarted.set(event.run_id, event.at);
    }
    for (const event of events.filter(row => canAccessAccount(principal, row.account_id))) {
      const data = parse(event.data); if (!data) continue;
      let provider: string, kind: UsageRecord["kind"], operation: string;
      if (data.type === "model_call") {
        if (typeof data.model === "string" && data.model.startsWith("scripted")) continue;
        provider = typeof data.model === "string" && data.model.startsWith("jev") ? "jev-typesafe" : "unidentified-model"; kind = "model"; operation = "browser-decision";
      }
      else if (data.type === "repair_proposal") { provider = data.model === "factory-droid" ? "factory" : "openai"; kind = "model"; operation = "repair-proposal"; }
      else if (data.type === "stage" && data.name === "notte.acquire") { provider = "notte"; kind = "browser"; operation = "session-acquire-attempt"; }
      else if (data.type === "stage" && data.name === "smol.execute") { provider = "smol"; kind = "compute"; operation = "worker-execution-attempt"; }
      else if (data.type === "trace_export") { provider = "traceroot"; kind = "api"; operation = "trace-export-attempt"; }
      else continue;
      if (already(event.run_id, provider)) continue;
      const reportedUsage = data.type === "repair_proposal" ? reported.get(`${event.run_id}:${provider}`) : data.usage as Record<string, unknown> | undefined;
      const counts = usageTokenCounts(reportedUsage);
      const credits = provider === "factory" && reportedUsage ? number(reportedUsage.factory_credits ?? reportedUsage.credits ?? reportedUsage.cost_credits ?? reportedUsage.total_credits) : null;
      const model = typeof data.model === "string" && /^[A-Za-z0-9_.:/-]{1,160}$/.test(data.model) ? data.model : null;
      records.push({ id: `partner-event-${event.id}`, sourceId: `partner-event-${event.id}`, runId: event.run_id, accountId: event.account_id, provider, kind, operation, at: event.at, calls: 1, ...counts, durationMs: provider === "smol" ? finished.get(event.run_id)?.elapsedMs ?? null : number(data.latencyMs), actualCostUsd: null, estimatedCostUsd: null, credits, estimateSource: null, model, source: "stored-partner-event",
        lifecycleDurationMs: provider === "notte" && reported.get(`${event.run_id}:notte`)?.sessionStopped === 1 ? number(reported.get(`${event.run_id}:notte`)?.sessionDurationMs) : provider === "smol" && reported.get(`${event.run_id}:smol`)?.machineDeleted === 1 && reported.get(`${event.run_id}:smol`)?.machineCreated === 1 ? number(reported.get(`${event.run_id}:smol`)?.machineDurationMs) : null,
        observedDurationMs: provider === "notte" && workerStarted.has(event.run_id) && finished.has(event.run_id) ? number(Math.max(0, Date.parse(finished.get(event.run_id)!.at) - Date.parse(workerStarted.get(event.run_id)!))) : null,
        machineExecuted: provider === "smol" && ["extracted", "blocked", "auth_required"].includes(finished.get(event.run_id)?.outcome ?? "") });
    }
  }
  if (exists(db, "spend_ledger") && exists(db, "runs")) {
    const rows = db.prepare("SELECT l.*,r.account_id FROM spend_ledger l JOIN runs r ON r.id=l.run_id WHERE r.tenant_id=? AND l.at>=? AND l.at<?").all(principal.tenantId, start, end) as { run_id: string; account_id: string; at: string; provider_calls: number; input_tokens: number; output_tokens?: number; estimated_cost_usd: number; browser_session_seconds: number }[];
    for (const row of rows.filter(row => canAccessAccount(principal, row.account_id))) {
      const provider = "legacy-worker";
      if (already(row.run_id, provider)) continue;
      records.push({ id: `legacy-${row.run_id}`, sourceId: `legacy-${row.run_id}`, runId: row.run_id, accountId: row.account_id, provider, kind: "model", operation: "legacy-worker-aggregate", model: null, at: row.at, calls: row.provider_calls, inputTokens: row.input_tokens > 0 ? row.input_tokens : null, outputTokens: (row.output_tokens ?? 0) > 0 ? row.output_tokens! : null, durationMs: row.browser_session_seconds > 0 ? row.browser_session_seconds * 1000 : null, actualCostUsd: null, estimatedCostUsd: row.estimated_cost_usd > 0 ? row.estimated_cost_usd : null, estimateSource: row.estimated_cost_usd > 0 ? "legacy configured input-token rate" : null, credits: null, source: "stored-spend-ledger" });
    }
  }
  return records;
}
function summarize(records: UsageRecord[]) {
  const sum = (field: "inputTokens" | "outputTokens" | "durationMs" | "actualCostUsd" | "estimatedCostUsd" | "credits") => { const known = records.flatMap(row => row[field] === null ? [] : [row[field]!]); return known.length ? known.reduce((total, value) => total + value, 0) : null; };
  return { calls: records.reduce((total, row) => total + row.calls, 0), inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), durationMs: sum("durationMs"), actualCostUsd: sum("actualCostUsd"), estimatedCostUsd: sum("estimatedCostUsd"), spendUsd: records.some(row => row.actualCostUsd !== null || row.estimatedCostUsd !== null) ? records.reduce((total, row) => total + (row.actualCostUsd ?? row.estimatedCostUsd ?? 0), 0) : null, credits: sum("credits"), missing: { tokens: records.filter(row => row.kind === "model" && (row.inputTokens === null || row.outputTokens === null)).length, cost: records.filter(row => row.actualCostUsd === null).length, duration: records.filter(row => row.durationMs === null).length }, sources: [...new Set(records.map(row => row.source))] };
}
export function personalUsage(db: DatabaseSync, principal: Principal, now = new Date()) {
  initializePersonalUsage(db);
  const period = month(now);
  const rows = db.prepare("SELECT id,account_id AS accountId,provider,source_id AS sourceId,run_id AS runId,operation,model,kind,at,calls,input_tokens AS inputTokens,output_tokens AS outputTokens,duration_ms AS durationMs,actual_cost_usd AS actualCostUsd,estimated_cost_usd AS estimatedCostUsd,estimate_source AS estimateSource,credits FROM personal_provider_usage WHERE tenant_id=? AND at>=? AND at<? ORDER BY at DESC").all(principal.tenantId, period.start, period.end) as unknown as Omit<UsageRecord, "source">[];
  const stored: UsageRecord[] = rows.filter(row => row.accountId === null ? principal.accountIds === undefined : canAccessAccount(principal, row.accountId)).map(row => ({ ...row, source: "recorded-provider-metadata" }));
  const records = [...stored, ...historicalUsage(db, principal, period.start, period.end, stored)].map(applyPublishedUsageEstimate);
  const providers = [...new Set(records.map(row => row.provider))].sort().map(provider => ({ provider, ...summarize(records.filter(row => row.provider === provider)) }));
  const totals = summarize(records);
  const setting = db.prepare("SELECT monthly_budget_cents,updated_at FROM personal_usage_budgets WHERE tenant_id=?").get(principal.tenantId) as { monthly_budget_cents: number | null; updated_at: string } | undefined;
  const cap = setting?.monthly_budget_cents ?? null;
  const priced = records.filter(row => row.actualCostUsd !== null || row.estimatedCostUsd !== null);
  const spend = { amountUsd: totals.spendUsd, actualComponentUsd: priced.some(row => row.actualCostUsd !== null) ? priced.reduce((sum, row) => sum + (row.actualCostUsd ?? 0), 0) : null,
    estimatedComponentUsd: priced.some(row => row.actualCostUsd === null && row.estimatedCostUsd !== null) ? priced.reduce((sum, row) => sum + (row.actualCostUsd === null ? row.estimatedCostUsd ?? 0 : 0), 0) : null,
    coverage: { pricedRecords: priced.length, totalRecords: records.length, unpricedRecords: records.length - priced.length, partialRecords: priced.filter(row => row.actualCostUsd === null && (row.estimateDetails?.coverage !== "token-rate" || row.inputTokens === null)).length }, basis: "actual-where-reported-otherwise-estimate",
    exclusions: [...new Set(records.flatMap(row => row.estimateDetails?.exclusions ?? [])), "Unpriced providers and missing usage are excluded, not free", "Factory credits have no assumed USD conversion"], rateSources: USAGE_RATE_SOURCES.filter(source => records.some(row => row.provider === source.provider && row.estimateDetails)) };
  // Scoped clients cannot infer hidden accounts' spend or remaining tenant allowance.
  const remaining = cap === null || totals.actualCostUsd === null || principal.accountIds !== undefined ? null : Math.max(0, cap - Math.round(totals.actualCostUsd * 100));
  return { period, providers, totals, spend, budget: { monthlyBudgetCents: cap, updatedAt: setting?.updated_at ?? null, mode: "observed_actual_cost_only", knownActualCostUsd: totals.actualCostUsd, estimatedSpendUsd: spend.amountUsd, remainingEstimatedCents: cap === null || spend.amountUsd === null || principal.accountIds !== undefined ? null : Math.max(0, cap - Math.round(spend.amountUsd * 100)), remainingKnownCents: remaining, exhausted: cap === 0 || cap !== null && totals.actualCostUsd !== null && totals.actualCostUsd * 100 >= cap, coverage: records.length > 0 && totals.missing.cost === 0 ? "reported" : "incomplete", scope: principal.accountIds === undefined ? "tenant" : "visible-accounts" }, limitations: ["Unknown tokens, costs and durations are null, never assumed free or zero.", "Calls represent recorded requests or attempts, not provider invoice line items.", "Factory credits are reported in credits only and never converted to USD without a documented billing conversion.", "Estimated costs are separate from provider-reported actual charges and are not invoices.", "Budget guard blocks new work only after recorded actual charges reach the monthly threshold; unreported charges and concurrent in-flight jobs can exceed it.", "Time is the sum of reported operation durations, not distinct wall-clock time; overlapping operations may overlap.", "Legacy ledger costs use the installation's existing input-token estimate and are not newly priced or independently verified."], recent: records.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100) };
}
export function setUsageBudget(db: DatabaseSync, principal: Principal, monthlyBudgetCents: number | null) {
  if (principal.role !== "owner") throw new Error("Only the owner can change the usage budget");
  if (monthlyBudgetCents !== null && (!Number.isSafeInteger(monthlyBudgetCents) || monthlyBudgetCents < 0 || monthlyBudgetCents > 100_000_000)) throw new Error("Invalid monthly usage budget");
  initializePersonalUsage(db);
  db.prepare("INSERT INTO personal_usage_budgets VALUES (?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET monthly_budget_cents=excluded.monthly_budget_cents,updated_at=excluded.updated_at,updated_by=excluded.updated_by").run(principal.tenantId, monthlyBudgetCents, new Date().toISOString(), principal.keyId);
  return personalUsage(db, principal).budget;
}
/** A truthful threshold guard, not a guarantee against provider charges that have not been reported. */
export function assertUsageBudget(db: DatabaseSync, principal: Principal, now = new Date()) {
  const usage = personalUsage(db, { ...principal, accountIds: undefined }, now);
  if (usage.budget.exhausted || usage.budget.monthlyBudgetCents === 0) throw new Error("Monthly recorded-usage budget threshold reached");
  return { allowed: true, mode: usage.budget.mode, coverage: usage.budget.coverage };
}
export function registerPersonalUsage(app: FastifyInstance, db: DatabaseSync) {
  initializePersonalUsage(db);
  app.get("/v1/personal/usage", { preHandler: requireRole(db, "any") }, async req => personalUsage(db, req.principal));
  const update = async (req: Parameters<ReturnType<typeof requireRole>>[0], reply: Parameters<ReturnType<typeof requireRole>>[1]) => {
    const body = z.object({ monthlyBudgetCents: z.number().int().min(0).max(100_000_000).nullable(), confirmed: z.literal(true) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Confirm a nonnegative monthly usage budget in cents, or null to remove it" });
    return { budget: setUsageBudget(db, req.principal, body.data.monthlyBudgetCents) };
  };
  app.post("/v1/personal/usage/budget", { preHandler: requireRole(db, "owner") }, update);
  app.put("/v1/personal/usage/budget", { preHandler: requireRole(db, "owner") }, update);
}
