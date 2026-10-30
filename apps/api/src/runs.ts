import { AccountSecrets } from "./account-secrets.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  canonicalJson,
  inputJsonSchema,
  sha256Hex,
  validateInput,
  verifyExtraction,
  type AutomationDefinition,
  type JsonValue,
  type VerificationResult
} from "@gateway/definition";
import { now, type RunRow, type RunState } from "./db.js";
import type { FinishedEvent, WorkerCommand, WorkerEvent, WorkerRunner } from "./worker.js";
import type { BrowserProvider } from "./browser-provider.js";
import { parseSessionCap, sessionLedgerId } from "./browser-provider.js";

export type EngineSelection = Pick<WorkerCommand, "engine" | "script" | "adapterSource">;

export interface RunManagerOptions {
  db: DatabaseSync;
  accountSecrets?: AccountSecrets;
  runner: WorkerRunner;
  evidenceRoot: string;
  /** Chooses the engine per run. Production uses live; offline tests use the scripted substitute and say so in metadata. */
  selectEngine: (definition: AutomationDefinition, input: Record<string, string | number | boolean>) => EngineSelection;
  browserProviders?: Partial<Record<"local" | "browserbase", BrowserProvider>>;
  scriptRunner?: WorkerRunner;
}

export interface CreateRunParams {
  tenantId: string;
  automationId: string;
  revision: number;
  definition: AutomationDefinition;
  accountId: string;
  callerId: string;
  kind: "test" | "endpoint";
  input: unknown;
  operationVersionId?: string | null;
  adapterRevisionId?: string | null;
  idempotencyKey?: string | null;
  engine?: "live" | "scripted" | "script";
  adapterSource?: string | null;
}

export type CreateRunResult =
  | { ok: true; run: RunRow; reused: boolean }
  | { ok: false; status: 400 | 409; error: string; details?: string[] };

export interface RunMetrics {
  engine: string;
  engineRevision: string;
  modelCalls: number;
  providerCalls: number;
  estimatedCostUsd: number;
  actions: number;
  elapsedMs: number;
  modelLatencyMs: number[];
  inputTokens: number;
  outputTokens: number;
  policyRejections: number;
  browserSessionSeconds: number;
  connectionId?: string;
  adapterHash?: string;
}

const INPUT_TOKEN_PRICE_USD_PER_MILLION = 0.042; // https://docs.typesafe.ai/models
const estimatedCost = (inputTokens: number) => Number(((inputTokens * INPUT_TOKEN_PRICE_USD_PER_MILLION) / 1_000_000).toFixed(6));

const TERMINAL: RunState[] = ["completed", "needs_review", "awaiting_auth", "failed", "cancelled"];
export const isTerminal = (state: RunState) => TERMINAL.includes(state);

interface Active {
  handle: ReturnType<WorkerRunner["start"]> | null;
  cancelRequested: boolean;
}

/**
 * Owns the run lifecycle: validation, idempotency, per-account FIFO serialization, worker supervision,
 * independent verification and evidence bookkeeping. Nothing here trusts the worker's DONE claim.
 */
export class RunManager {
  private readonly queues = new Map<string, string[]>();
  private readonly active = new Map<string, Active>();
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(private readonly options: RunManagerOptions) {
    // Single-process recovery only. An interrupted write may already have changed the
    // remote system: failure is not evidence that replay is safe.
    const orphans = this.db.prepare(`SELECT r.id, r.state, s.definition FROM runs r
      LEFT JOIN run_snapshots s ON s.run_id = r.id
      WHERE r.state IN ('queued', 'running', 'verifying')`).all() as { id: string; state: RunState; definition: string | null }[];
    for (const { id, state, definition } of orphans) {
      let effect: unknown;
      try { effect = definition ? (JSON.parse(definition) as AutomationDefinition).effect : undefined; } catch { /* Missing/corrupt snapshots cannot prove read-only execution. */ }
      const uncertain = state !== "queued" && effect !== "read";
      this.finish(id, uncertain ? "needs_review" : "failed", {
        reason: uncertain
          ? "gateway restarted during a possible write; reconcile remote state before retrying"
          : "gateway process restarted before the run finished",
        recovery: uncertain ? "reconcile_remote_state" : "explicit_retry",
        outcome: uncertain ? "unknown" : "interrupted",
        previousState: state
      }, null);
    }
  }

  get db() {
    return this.options.db;
  }

  async create(params: CreateRunParams): Promise<CreateRunResult> {
    const schema = inputJsonSchema(params.definition);
    const errors = validateInput(schema, params.input);
    if (errors.length) return { ok: false, status: 400, error: "invalid input", details: errors };
    const input = params.input as Record<string, JsonValue>;
    const requestHash = await sha256Hex(canonicalJson({ revision: params.revision, accountId: params.accountId, input }));

    if (params.idempotencyKey) {
      const existing = this.db
        .prepare(
          `SELECT * FROM runs WHERE caller_id = ? AND account_id = ? AND automation_id = ? AND revision = ? AND idempotency_key = ?`
        )
        .get(params.callerId, params.accountId, params.automationId, params.revision, params.idempotencyKey) as unknown as RunRow | undefined;
      if (existing) {
        if (existing.request_hash !== requestHash) {
          return { ok: false, status: 409, error: "idempotency key was already used with a different request body" };
        }
        return { ok: true, run: existing, reused: true };
      }
    }

    const run: RunRow = {
      id: randomUUID(),
      tenant_id: params.tenantId,
      automation_id: params.automationId,
      revision: params.revision,
      operation_version_id: params.operationVersionId ?? null,
      adapter_revision_id: params.adapterRevisionId ?? null,
      account_id: params.accountId,
      connection_id: null,
      caller_id: params.callerId,
      kind: params.kind,
      state: "queued",
      input: JSON.stringify(input),
      idempotency_key: params.idempotencyKey ?? null,
      request_hash: requestHash,
      result: null,
      failure: null,
      metrics: null,
      created_at: now(),
      started_at: null,
      finished_at: null
    };
    // Resolve and serialize before writing: a provider/configuration failure must
    // not consume an idempotency key or leave a job without its executable snapshot.
    const selection: EngineSelection = params.engine || params.adapterSource
      ? {
          ...(params.engine === "scripted" ? this.options.selectEngine(params.definition, input as Record<string, string | number | boolean>) : {}),
          engine: params.engine ?? "script",
          ...(params.adapterSource ? { adapterSource: params.adapterSource } : {})
        }
      : this.options.selectEngine(params.definition, input as Record<string, string | number | boolean>);
    const definitionJson = JSON.stringify(params.definition);
    const selectionJson = JSON.stringify(selection);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(
        `INSERT INTO runs (id, tenant_id, automation_id, revision, operation_version_id, adapter_revision_id, account_id, connection_id, caller_id, kind, state, input, idempotency_key, request_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(run.id, run.tenant_id, run.automation_id, run.revision, run.operation_version_id, run.adapter_revision_id, run.account_id, run.connection_id, run.caller_id, run.kind, run.state, run.input, run.idempotency_key, run.request_hash, run.created_at);
      this.db.prepare(`INSERT INTO run_snapshots (run_id, definition, selection) VALUES (?, ?, ?)`)
        .run(run.id, definitionJson, selectionJson);
      this.recordEvent(run.id, { type: "queued", position: (this.queues.get(run.account_id)?.length ?? 0) + (this.active.has(run.account_id) ? 1 : 0) });
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.requestedSelections.set(run.id, selection);
    this.enqueue(run.account_id, run.id, params.definition);
    return { ok: true, run, reused: false };
  }

  get(runId: string): RunRow | undefined {
    return this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(runId) as unknown as RunRow | undefined;
  }

  events(runId: string): { seq: number; at: string; event: Record<string, unknown> }[] {
    const rows = this.db.prepare(`SELECT seq, at, event FROM run_events WHERE run_id = ? ORDER BY seq`).all(runId) as { seq: number; at: string; event: string }[];
    return rows.map((r) => ({ seq: r.seq, at: r.at, event: JSON.parse(r.event) as Record<string, unknown> }));
  }

  /** Resume a read-only operation after authentication using its original immutable snapshot.
   * Restarts the read from its entry point; never blindly repeats a partially executed write.
   */
  resume(runId: string, tenantId: string): { ok: boolean; status: number; error?: string; run?: RunRow } {
    const run = this.get(runId);
    if (!run || run.tenant_id !== tenantId) return { ok: false, status: 404, error: "run not found" };
    if (run.state !== "awaiting_auth") return { ok: false, status: 409, error: "only a run awaiting authentication can resume" };
    // The old worker must have completed cleanup before another controller is admitted.
    if (this.active.has(run.account_id)) return { ok: false, status: 409, error: "account worker is still finishing; retry shortly" };
    const snapshot = this.db.prepare(`SELECT definition, selection FROM run_snapshots WHERE run_id = ?`).get(run.id) as { definition: string; selection: string } | undefined;
    if (!snapshot) return { ok: false, status: 409, error: "run predates durable snapshots; start a new run" };
    const definition = JSON.parse(snapshot.definition) as AutomationDefinition;
    if (definition.effect !== "read") return { ok: false, status: 409, error: "write workflows require explicit recovery; automatic replay is disabled" };
    const account = this.db.prepare(`SELECT provider, environment FROM accounts WHERE id = ?`).get(run.account_id) as {provider: string; environment: string};
    if (account?.provider === "browserbase") {
      const connection = this.db.prepare(`SELECT state FROM connections WHERE account_id = ? AND environment = ?`).get(run.account_id, account.environment) as {state: string} | undefined;
      if (connection?.state !== "connected") return { ok: false, status: 409, error: "complete the account login handoff first" };
    }
    const update = this.db.prepare(`UPDATE runs SET state = 'queued', failure = NULL, result = NULL, finished_at = NULL WHERE id = ? AND state = 'awaiting_auth'`).run(run.id);
    if (update.changes !== 1) return { ok: false, status: 409, error: "run was already resumed" };
    this.requestedSelections.set(run.id, JSON.parse(snapshot.selection) as EngineSelection);
    this.recordEvent(run.id, { type: "resumed", strategy: "restart_read_from_entry", revision: run.revision });
    this.enqueue(run.account_id, run.id, definition);
    return { ok: true, status: 202, run: this.get(run.id) };
  }

  cancel(runId: string): { ok: boolean; state: RunState | null } {
    const run = this.get(runId);
    if (!run) return { ok: false, state: null };
    if (isTerminal(run.state)) return { ok: false, state: run.state };
    if (run.state === "queued") {
      const queue = this.queues.get(run.account_id) ?? [];
      this.queues.set(run.account_id, queue.filter((id) => id !== runId));
      this.finish(runId, "cancelled", { reason: "cancelled before start" }, null);
      return { ok: true, state: "cancelled" };
    }
    const active = this.active.get(run.account_id);
    if (active) {
      active.cancelRequested = true;
      active.handle?.cancel();
    }
    return { ok: true, state: run.state };
  }

  /** Resolves when the run reaches a terminal state (used by tests and the studio test flow). */
  waitForTerminal(runId: string, timeoutMs = 180_000): Promise<RunRow> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const run = this.get(runId);
        if (run && isTerminal(run.state)) {
          clearTimeout(timer);
          this.waiters.get(runId)?.delete(check);
          resolve(run);
        }
      };
      const timer = setTimeout(() => {
        this.waiters.get(runId)?.delete(check);
        reject(new Error(`run ${runId} did not finish within ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref();
      if (!this.waiters.has(runId)) this.waiters.set(runId, new Set());
      this.waiters.get(runId)!.add(check);
      check();
    });
  }

  // -- internals -----------------------------------------------------------------------------------------

  private enqueue(accountId: string, runId: string, definition: AutomationDefinition) {
    const queue = this.queues.get(accountId) ?? [];
    queue.push(runId);
    this.queues.set(accountId, queue);
    this.definitions.set(runId, definition);
    void this.drain(accountId);
  }

  private readonly definitions = new Map<string, AutomationDefinition>();
  private readonly requestedSelections = new Map<string, EngineSelection>();

  private async drain(accountId: string) {
    if (this.active.has(accountId)) return;
    const queue = this.queues.get(accountId) ?? [];
    const runId = queue.shift();
    if (!runId) return;
    const active: Active = { handle: null, cancelRequested: false };
    this.active.set(accountId, active);
    try {
      await this.execute(runId, active);
    } finally {
      this.active.delete(accountId);
      this.definitions.delete(runId);
      this.requestedSelections.delete(runId);
      void this.drain(accountId);
    }
  }

  private async execute(runId: string, active: Active) {
    const run = this.get(runId);
    const definition = this.definitions.get(runId);
    if (!run || !definition || run.state !== "queued") return;
    let secrets: Record<string,string>;
    try { secrets = (this.options.accountSecrets ?? new AccountSecrets(this.db)).load(run.tenant_id,run.account_id); }
    catch { this.finish(runId, "failed", { reason: "account secrets unavailable; operator review required" }, null); return; }
    const input = JSON.parse(run.input) as Record<string, string | number | boolean>;
    const selection = this.requestedSelections.get(runId) ?? this.options.selectEngine(definition, input);
    const command: WorkerCommand = {
      type: "run",
      runId,
      accountId: run.account_id,
      engine: selection.engine,
      ...(selection.script ? { script: selection.script } : {}),
      definition,
      input,
      secrets,
      evidenceDir: join(this.options.evidenceRoot, runId),
      deadlineMs: definition.limits.deadlineMs,
      cancelOnStdinClose: true,
      ...(selection.adapterSource ? { adapterSource: selection.adapterSource } : {})
    };
    this.setState(runId, "running", { started_at: now() });
    this.recordEvent(runId, { type: "engine_selected", engine: selection.engine, live: selection.engine === "live" });

    const metrics: RunMetrics = {
      engine: selection.engine === "live" ? `${definition.engine}@${definition.engineRevision.slice(0, 12)}` : `${selection.engine} (offline substitute, not a model)`,
      engineRevision: definition.engineRevision,
      modelCalls: 0,
      providerCalls: 0,
      estimatedCostUsd: 0,
      actions: 0,
      elapsedMs: 0,
      modelLatencyMs: [],
      inputTokens: 0,
      outputTokens: 0,
      policyRejections: 0,
      browserSessionSeconds: 0
      ,...(selection.adapterSource ? { adapterHash: createHash("sha256").update(selection.adapterSource).digest("hex") } : {})
    };
    const account = this.db.prepare(`SELECT provider, environment FROM accounts WHERE id = ?`).get(run.account_id) as { provider: string; environment: string } | undefined;
    let cdpUrlOverride: string | undefined;
    let sessionLease: Awaited<ReturnType<BrowserProvider["acquireSession"]>> | undefined;
    if (account?.provider === "browserbase") {
      const connection = this.db.prepare(`SELECT id, context_id, state FROM connections WHERE account_id = ? AND environment = ?`)
        .get(run.account_id, account.environment) as { id: string; context_id: string | null; state: string } | undefined;
      if (!connection?.context_id || connection.state !== "connected") {
        this.finish(runId, "awaiting_auth", { reason: "browserbase connection requires authentication", ...(connection ? { connectionId: connection.id } : {}) }, metrics);
        return;
      }
      const provider = this.options.browserProviders?.browserbase;
      if (!provider) {
        this.finish(runId, "failed", { reason: "browserbase provider is unavailable" }, metrics);
        return;
      }
      try {
        sessionLease = await provider.acquireSession({
          accountId: run.account_id,
          environment: account.environment,
          contextId: connection.context_id,
          timeoutSeconds: parseSessionCap(),
          queueTimeoutMs: definition.limits.deadlineMs,
          runId
        });
        cdpUrlOverride = sessionLease.cdpUrl;
        run.connection_id = connection.id;
        this.db.prepare(`UPDATE runs SET connection_id = ? WHERE id = ?`).run(connection.id, runId);
        metrics.connectionId = connection.id;
      } catch {
        this.finish(runId, "failed", { reason: "browserbase session could not be acquired" }, metrics);
        return;
      }
    }
    let extraction: Extract<WorkerEvent, { type: "extraction" }> | null = null;

    let handle: ReturnType<WorkerRunner["start"]>;
    try {
      const selectedRunner = selection.engine === "script" ? (this.options.scriptRunner ?? this.options.runner) : this.options.runner;
      handle = selectedRunner.start(command, (event) => {
      if (event.type === "model_call") {
        metrics.modelCalls += 1;
        if (typeof event.latencyMs === "number") metrics.modelLatencyMs.push(event.latencyMs);
        metrics.inputTokens += event.usage?.input_tokens ?? 0;
        metrics.outputTokens += event.usage?.output_tokens ?? 0;
      }
      if (event.type === "provider_call") metrics.providerCalls += 1;
      if (event.type === "action") metrics.actions += 1;
      if (event.type === "policy_rejected") metrics.policyRejections += 1;
      if (event.type === "screenshot") {
        this.db
          .prepare(`INSERT OR REPLACE INTO evidence (run_id, name, path, content_type) VALUES (?, ?, ?, ?)`)
          .run(runId, event.ref, join(command.evidenceDir, event.ref), "image/jpeg");
      }
      if (event.type === "extraction") extraction = redactBrowserUrl(event, cdpUrlOverride);
      if (event.type !== "finished") this.recordEvent(runId, redactBrowserUrl(event, cdpUrlOverride) as Record<string, unknown>);
      }, cdpUrlOverride);
    } catch {
      if (sessionLease) {
        metrics.browserSessionSeconds = Math.max(0, Math.ceil((Date.now() - sessionLease.startedAt) / 1000));
        await sessionLease.release().catch(() => 0);
        this.db.prepare(`INSERT INTO browser_session_ledger (id, run_id, connection_id, purpose, at, session_seconds) VALUES (?, ?, ?, 'run', ?, ?)`)
          .run(sessionLedgerId(), runId, run.connection_id, now(), metrics.browserSessionSeconds);
      }
      this.finish(runId, "failed", { reason: "worker could not start" }, metrics);
      return;
    }
    active.handle = handle;
    if (active.cancelRequested) handle.cancel();

    const hardStop = setTimeout(() => handle.cancel(), definition.limits.deadlineMs + 15_000);
    hardStop.unref();
    let finished: FinishedEvent;
    try {
      finished = await handle.finished;
    } catch {
      clearTimeout(hardStop);
      if (sessionLease) {
        metrics.browserSessionSeconds = Math.max(0, Math.ceil((Date.now() - sessionLease.startedAt) / 1000));
        await sessionLease.release().catch(() => 0);
        this.db.prepare(`INSERT INTO browser_session_ledger (id, run_id, connection_id, purpose, at, session_seconds) VALUES (?, ?, ?, 'run', ?, ?)`)
          .run(sessionLedgerId(), runId, run.connection_id, now(), metrics.browserSessionSeconds);
      }
      this.finish(runId, "failed", { reason: "worker failed before reporting a terminal state" }, metrics);
      return;
    }
    clearTimeout(hardStop);
    if (sessionLease) {
      try {
        metrics.browserSessionSeconds = await sessionLease.release();
      } catch {
        metrics.browserSessionSeconds = Math.max(0, Math.ceil((Date.now() - sessionLease.startedAt) / 1000));
      }
      this.db.prepare(`INSERT INTO browser_session_ledger (id, run_id, connection_id, purpose, at, session_seconds) VALUES (?, ?, ?, 'run', ?, ?)`)
        .run(sessionLedgerId(), runId, run.connection_id, now(), metrics.browserSessionSeconds);
    }
    const safeFinished = redactBrowserUrl(finished, cdpUrlOverride);
    metrics.elapsedMs = safeFinished.elapsedMs;
    metrics.providerCalls = Math.max(metrics.providerCalls, safeFinished.providerCalls ?? 0);
    metrics.estimatedCostUsd = estimatedCost(metrics.inputTokens);
    this.recordEvent(runId, { ...safeFinished });

    switch (safeFinished.outcome) {
      case "extracted": {
        this.setState(runId, "verifying");
        const observed = extraction as Extract<WorkerEvent, { type: "extraction" }> | null;
        if (!observed) {
          this.finish(runId, "needs_review", { reason: "worker finished without an extraction" }, metrics);
          return;
        }
        const verification: VerificationResult = verifyExtraction(definition, command.input, observed.outputs, observed.observedAt, observed.mutations ?? []);
        this.recordEvent(runId, { type: "verification", accepted: verification.accepted, checks: verification.checks, reasons: verification.reasons });
        const result = { data: verification.data, checks: verification.checks, observedAt: observed.observedAt, finalUrl: observed.finalUrl, rawExtraction: observed.outputs };
        if (verification.accepted) {
          this.finish(runId, "completed", null, metrics, result);
        } else {
          this.finish(runId, "needs_review", { reason: "independent verification rejected the extracted result", reasons: verification.reasons }, metrics, result);
        }
        return;
      }
      case "auth_required":
        if (run.connection_id) this.db.prepare(`UPDATE connections SET state = 'auth_required' WHERE id = ?`).run(run.connection_id);
        this.finish(runId, "awaiting_auth", { reason: safeFinished.reason ?? "login required", ...(run.connection_id ? { connectionId: run.connection_id } : {}) }, metrics);
        return;
      case "blocked":
        this.finish(runId, "needs_review", { reason: safeFinished.reason ?? "checkpoint not satisfied" }, metrics);
        return;
      case "cancelled":
        this.finish(runId, "cancelled", { reason: safeFinished.reason ?? "cancelled" }, metrics);
        return;
      default:
        this.finish(runId, "failed", { reason: safeFinished.reason ?? "worker failure" }, metrics);
    }
  }

  private setState(runId: string, state: RunState, extra: Partial<Pick<RunRow, "started_at">> = {}) {
    if (extra.started_at) this.db.prepare(`UPDATE runs SET state = ?, started_at = ? WHERE id = ?`).run(state, extra.started_at, runId);
    else this.db.prepare(`UPDATE runs SET state = ? WHERE id = ?`).run(state, runId);
    this.recordEvent(runId, { type: "state", state });
  }

  private finish(runId: string, state: RunState, failure: Record<string, unknown> | null, metrics: RunMetrics | null, result: Record<string, unknown> | null = null) {
    const finishedAt = now();
    const priorEvents = isTerminal(state)
      ? (this.db.prepare(`SELECT event FROM run_events WHERE run_id = ?`).all(runId) as { event: string }[]).map((row) => JSON.parse(row.event) as Record<string, unknown>)
      : [];
    const providerCallsFromEvents = priorEvents.filter((event) => event.type === "provider_call").length;
    const inputTokensFromEvents = priorEvents.reduce((sum, event) => {
      if (event.type !== "model_call" || typeof event.usage !== "object" || event.usage === null) return sum;
      return sum + (Number((event.usage as Record<string, unknown>).input_tokens) || 0);
    }, 0);
    const providerCalls = Math.max(metrics?.providerCalls ?? 0, providerCallsFromEvents);
    const inputTokens = Math.max(metrics?.inputTokens ?? 0, inputTokensFromEvents);
    if (metrics) {
      metrics.providerCalls = providerCalls;
      metrics.inputTokens = inputTokens;
      metrics.estimatedCostUsd = estimatedCost(inputTokens);
    }
    this.db
      .prepare(`UPDATE runs SET state = ?, failure = ?, metrics = ?, result = ?, finished_at = ? WHERE id = ?`)
      .run(state, failure ? JSON.stringify(failure) : null, metrics ? JSON.stringify(metrics) : null, result ? JSON.stringify(result) : null, finishedAt, runId);
    if (isTerminal(state) && (providerCalls > 0 || (metrics?.browserSessionSeconds ?? 0) > 0)) {
      this.db
        .prepare(`INSERT INTO spend_ledger (run_id, at, provider_calls, input_tokens, estimated_cost_usd, browser_session_seconds) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET at = excluded.at, provider_calls = excluded.provider_calls, input_tokens = excluded.input_tokens, estimated_cost_usd = excluded.estimated_cost_usd, browser_session_seconds = spend_ledger.browser_session_seconds + excluded.browser_session_seconds`)
        .run(runId, finishedAt, providerCalls, inputTokens, estimatedCost(inputTokens), metrics?.browserSessionSeconds ?? 0);
    } else if (isTerminal(state) && (metrics?.browserSessionSeconds ?? 0) > 0) {
      this.db.prepare(`UPDATE spend_ledger SET browser_session_seconds = ? WHERE run_id = ?`).run(metrics!.browserSessionSeconds, runId);
    }
    this.recordEvent(runId, { type: "state", state, ...(failure ?? {}) });
    for (const waiter of this.waiters.get(runId) ?? []) waiter();
  }

  private recordEvent(runId: string, event: Record<string, unknown>) {
    const next = (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM run_events WHERE run_id = ?`).get(runId) as { seq: number }).seq;
    this.db.prepare(`INSERT INTO run_events (run_id, seq, at, event) VALUES (?, ?, ?, ?)`).run(runId, next, now(), JSON.stringify(event));
  }
}

function redactBrowserUrl<T>(value: T, cdpUrl: string | undefined): T {
  if (!cdpUrl) return value;
  if (typeof value === "string") return value.split(cdpUrl).join("[redacted browser connection]").replace(/wss?:\/\/[^\s"']+/g, "[redacted browser connection]") as T;
  if (Array.isArray(value)) return value.map((item) => redactBrowserUrl(item, cdpUrl)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactBrowserUrl(item, cdpUrl)])) as T;
  }
  return value;
}
