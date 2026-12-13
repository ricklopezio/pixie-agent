import type { PgeDemo } from "./pge-demo.js";
import { isRoutineArchived } from "./routines.js";
import type { NotteHandoff } from "./notte-handoff.js";
import type { TransactionsProvider } from "./finance.js";
import type { PostgresRuns } from "./postgres-runs.js";
import { inputJsonSchema, outputJsonSchema, type AutomationDefinition } from "@gateway/definition";
import type { DatabaseSync } from "node:sqlite";
import { canAccessAccount, type Principal } from "./auth.js";
import type { AutomationRow, RevisionRow } from "./db.js";
import { isTerminal, type RunManager } from "./runs.js";
import { runResult, runView } from "./views.js";
import { listRepositoryOperations, operationBinding } from "./contracts.js";

export interface OperationsContext {
  notteHandoff?: NotteHandoff;
  pgeDemo?: PgeDemo;
  transactionsProvider?: TransactionsProvider;
  runs: RunManager;
  execution?: PostgresRuns;
  publicBaseUrl: string;
  studioBaseUrl: string;
}

export interface StartOperationParams {
  automationId: string;
  revision?: unknown;
  accountId?: unknown;
  input?: unknown;
  idempotencyKey?: string | null;
  defaultLatestRevision?: boolean;
}

export interface StartContractOperationParams {
  repository: string;
  method: string;
  version?: unknown;
  accountId?: unknown;
  input?: unknown;
  idempotencyKey?: string | null;
}

function routineAccountAllowed(db: DatabaseSync, routineId: string, tenantId: string, accountId: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='routine_metadata'").get()) return true;
  const metadata=db.prepare("SELECT account_ids FROM routine_metadata WHERE automation_id=? AND tenant_id=?").get(routineId,tenantId) as {account_ids:string|null}|undefined;
  return !metadata?.account_ids || (JSON.parse(metadata.account_ids) as string[]).includes(accountId);
}

export type OperationResponse = { status: number; body: Record<string, unknown> };

export function listOperations(db: DatabaseSync, tenantId: string, principal?: Principal) {
  const automations = listPublishedAutomations(db, tenantId).map(({ row, revisions: publishedRevisions }) => {
    const latest = publishedRevisions.at(-1)!;
    const definition = JSON.parse(latest.definition) as AutomationDefinition;
    return {
      id: row.id,
      name: row.name,
      latestRevision: latest.revision,
      inputSchema: inputJsonSchema(definition),
      outputSchema: outputJsonSchema(definition)
    };
  });
  const contracts = listRepositoryOperations(db, tenantId).map((operation) => ({
    id: operation.automationId,
    operationVersionId: operation.operationVersionId,
    name: `${operation.repository}.${operation.method}`,
    repository: operation.repository,
    method: operation.method,
    version: operation.version,
    major: operation.major,
    minor: operation.minor,
    latestRevision: operation.adapterRevision,
    inputSchema: operation.inputSchema,
    outputSchema: operation.outputSchema
  }));
  const versionedAutomations = new Set(contracts.map((operation) => operation.id));
  return [...contracts, ...automations.filter((automation) => !versionedAutomations.has(automation.id))].filter(operation => {
    if (isRoutineArchived(db,operation.id,tenantId)) return false;
    if (!principal?.accountIds || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='routine_metadata'").get()) return true;
    const metadata=db.prepare("SELECT account_ids FROM routine_metadata WHERE automation_id=? AND tenant_id=?").get(operation.id,tenantId) as {account_ids:string|null}|undefined;
    if (!metadata) return true;
    return Boolean(metadata.account_ids && (JSON.parse(metadata.account_ids) as string[]).every(id=>canAccessAccount(principal,id)));
  });
}

export function listPublishedAutomations(db: DatabaseSync, tenantId: string) {
  const rows = db
    .prepare(`SELECT a.* FROM automations a WHERE a.tenant_id = ? AND EXISTS (SELECT 1 FROM revisions r WHERE r.automation_id = a.id) ORDER BY a.created_at`)
    .all(tenantId) as unknown as AutomationRow[];
  return rows.map((row) => ({ row, revisions: revisions(db, row.id) }));
}

export async function startRun(ctx: OperationsContext, principal: Principal, params: StartOperationParams): Promise<OperationResponse> {
  const db = ctx.runs.db;
  const row = published(db, params.automationId, principal.tenantId);
  if (isRoutineArchived(db, params.automationId, principal.tenantId)) return {status:410,body:{error:"Routine is archived"}};
  if (!row) return { status: 404, body: { error: "no published automation with this id" } };
  const publishedRevisions = revisions(db, row.id);
  const requestedRevision = params.revision === undefined && params.defaultLatestRevision
    ? publishedRevisions.at(-1)?.revision
    : params.revision;
  if (typeof requestedRevision !== "number" || !Number.isInteger(requestedRevision)) {
    return { status: 400, body: { error: "'revision' (integer) is required; there is no implicit latest revision" } };
  }
  const revision = publishedRevisions.find((item) => item.revision === requestedRevision);
  if (!revision) return { status: 400, body: { error: `revision ${requestedRevision} is not published for this automation` } };
  let accountId = params.accountId;
  if (accountId === undefined && params.defaultLatestRevision) {
    accountId = principal.accountIds?.[0] ?? (db.prepare(`SELECT id FROM accounts WHERE tenant_id = ? ORDER BY id LIMIT 1`).get(principal.tenantId) as { id: string } | undefined)?.id;
  }
  if (typeof accountId !== "string" || !accountId) return { status: 400, body: { error: "'accountId' is required" } };
  const account = db.prepare(`SELECT id FROM accounts WHERE id = ? AND tenant_id = ?`).get(accountId, principal.tenantId);
  if (!account || !canAccessAccount(principal, accountId) || !routineAccountAllowed(db,row.id,principal.tenantId,accountId)) return { status: 403, body: { error: "account is not available to this key or routine" } };
  const adapter = db.prepare(`SELECT ar.id, ar.operation_version_id, ar.engine, ar.source
    FROM adapter_revisions ar LEFT JOIN publication_bindings b ON b.adapter_revision_id = ar.id
    WHERE ar.automation_id = ? AND ar.automation_revision = ?
    ORDER BY (b.adapter_revision_id IS NULL), ar.revision DESC LIMIT 1`).get(row.id, revision.revision) as {
      id: string; operation_version_id: string; engine: string; source: string | null;
    } | undefined;
  const created = await (ctx.execution ?? ctx.runs).create({
    tenantId: principal.tenantId,
    automationId: row.id,
    revision: revision.revision,
    ...(adapter ? { operationVersionId: adapter.operation_version_id, adapterRevisionId: adapter.id } : {}),
    definition: JSON.parse(revision.definition) as AutomationDefinition,
    accountId,
    callerId: principal.keyId,
    kind: "endpoint",
    input: params.input,
    idempotencyKey: params.idempotencyKey ?? null,
    ...(adapter?.engine === "script" ? { engine: "script" as const } : {}),
    ...(adapter?.engine === "script" && adapter.source ? { adapterSource: adapter.source } : {})
  });
  if (!created.ok) return { status: created.status, body: { error: created.error, ...(created.details ? { details: created.details } : {}) } };
  const run = ctx.execution ? created.run : ctx.runs.get(created.run.id)!;
  const links = {
    self: `${ctx.publicBaseUrl}/v1/automations/${row.id}/runs/${run.id}`,
    result: `${ctx.publicBaseUrl}/v1/automations/${row.id}/runs/${run.id}/result`,
    evidence: `${ctx.publicBaseUrl}/v1/automations/${row.id}/runs/${run.id}/evidence`
  };
  return { status: created.reused ? 200 : 202, body: { ...runView(run), links } };
}

export async function startContractRun(
  ctx: OperationsContext,
  principal: Principal,
  params: StartContractOperationParams
): Promise<OperationResponse> {
  const db = ctx.runs.db;
  if (typeof params.version !== "number" || !Number.isInteger(params.version) || params.version < 1) {
    return { status: 422, body: { error: "a contract major version is required in Pixie-Contract-Version or ?version=<major>" } };
  }
  const binding = operationBinding(db, principal.tenantId, params.repository, params.method, params.version);
  if (!binding) return { status: 404, body: { error: "repository operation not found" } };
  if (isRoutineArchived(db, binding.automation_id, principal.tenantId)) return {status:410,body:{error:"Routine is archived"}};
  if (binding.retired) return { status: 410, body: { error: "repository operation is retired" } };
  const definitionRow = db.prepare(`SELECT definition FROM revisions WHERE automation_id = ? AND revision = ?`)
    .get(binding.automation_id, binding.automation_revision) as { definition: string } | undefined;
  if (!definitionRow) return { status: 404, body: { error: "repository operation not found" } };
  let accountId = params.accountId;
  if (accountId === undefined) {
    accountId = principal.accountIds?.[0] ?? (db.prepare(`SELECT id FROM accounts WHERE tenant_id = ? ORDER BY id LIMIT 1`).get(principal.tenantId) as { id: string } | undefined)?.id;
  }
  if (typeof accountId !== "string" || !accountId) return { status: 400, body: { error: "'accountId' is required" } };
  if (!canAccessAccount(principal, accountId) || !routineAccountAllowed(db,binding.automation_id,principal.tenantId,accountId) || !db.prepare(`SELECT id FROM accounts WHERE id = ? AND tenant_id = ?`).get(accountId, principal.tenantId)) {
    return { status: 404, body: { error: "account not found" } };
  }
  const created = await (ctx.execution ?? ctx.runs).create({
    tenantId: principal.tenantId,
    automationId: binding.automation_id,
    revision: binding.automation_revision,
    operationVersionId: binding.id,
    adapterRevisionId: binding.adapter_revision_id,
    definition: JSON.parse(definitionRow.definition) as AutomationDefinition,
    accountId,
    callerId: principal.keyId,
    kind: "endpoint",
    input: params.input,
    idempotencyKey: params.idempotencyKey ?? null,
    ...(binding.engine === "script" ? { engine: "script" as const } : {}),
    ...(typeof binding.source === "string" && binding.source ? { adapterSource: binding.source } : {})
  });
  if (!created.ok) {
    const status = created.status === 400 ? 422 : created.status;
    return { status, body: { error: created.error, ...(created.details ? { details: created.details } : {}) } };
  }
  const run = ctx.execution ? created.run : ctx.runs.get(created.run.id)!;
  const base = `/v1/repositories/${encodeURIComponent(params.repository)}/operations/${encodeURIComponent(params.method)}/runs/${encodeURIComponent(run.id)}`;
  return {
    status: created.reused ? 200 : 202,
    body: {
      ...runView(run),
      links: {
        self: `${ctx.publicBaseUrl}${base}`,
        result: `${ctx.publicBaseUrl}${base}/result`,
        evidence: `${ctx.publicBaseUrl}/v1/automations/${encodeURIComponent(run.automation_id)}/runs/${encodeURIComponent(run.id)}/evidence`
      }
    }
  };
}

export async function getRun(ctx: OperationsContext, principal: Principal, automationId: string, runId: string): Promise<OperationResponse> {
  const run = await scopedExecutionRun(ctx, principal.tenantId, automationId, runId);
  if (!run || !canAccessAccount(principal, run.account_id)) return { status: 404, body: { error: "run not found" } };
  const verification = ctx.execution
    ? (run.result ? { accepted: run.state === "completed", checks: JSON.parse(run.result).checks } : null)
    : ctx.runs.events(runId).find(({ event }) => event.type === "verification")?.event ?? null;
  const body: Record<string, unknown> = { state: run.state, verification };
  if (run.state === "completed") {
    const result = runResult(run);
    if (result) body.result = result;
  }
  if (run.failure) body.failure = JSON.parse(run.failure) as Record<string, unknown>;
  if (run.state === "awaiting_auth" && run.connection_id) {
    body.handoffUrl = `${ctx.studioBaseUrl.replace(/\/+$/, "")}/#/connections/${encodeURIComponent(run.connection_id)}`;
    body.message = "A human must sign in using the Pixie Studio handoff before invoking this operation again.";
  }
  return { status: isTerminal(run.state) ? 200 : 202, body };
}

export async function getContractRun(ctx: OperationsContext, principal: Principal, repository: string, method: string, runId: string): Promise<OperationResponse> {
  const run = ctx.execution ? await ctx.execution.get(runId, principal.tenantId) : ctx.runs.get(runId);
  if (!run || run.tenant_id !== principal.tenantId || run.kind !== "endpoint" || !run.operation_version_id) {
    return { status: 404, body: { error: "run not found" } };
  }
  const ownsOperation = ctx.runs.db.prepare(`SELECT 1 FROM operation_versions ov JOIN repositories r ON r.id = ov.repository_id
    WHERE ov.id = ? AND r.tenant_id = ? AND r.name = ? AND ov.method = ?`)
    .get(run.operation_version_id, principal.tenantId, repository, method);
  if (!ownsOperation) return { status: 404, body: { error: "run not found" } };
  return getRun(ctx, principal, run.automation_id, runId);
}

export async function getContractRunStatus(ctx: OperationsContext, principal: Principal, repository: string, method: string, runId: string): Promise<OperationResponse> {
  const scoped = await getContractRun(ctx, principal, repository, method, runId);
  if (scoped.status === 404) return scoped;
  const run = ctx.execution ? await ctx.execution.get(runId, principal.tenantId) : ctx.runs.get(runId);
  return run ? getRunStatus(ctx, principal, run.automation_id, runId) : { status: 404, body: { error: "run not found" } };
}

export async function getContractRunResult(ctx: OperationsContext, principal: Principal, repository: string, method: string, runId: string): Promise<OperationResponse> {
  const status = await getContractRun(ctx, principal, repository, method, runId);
  if (status.status === 404) return status;
  const run = (ctx.execution ? await ctx.execution.get(runId, principal.tenantId) : ctx.runs.get(runId))!;
  return getRunResult(ctx, principal, run.automation_id, runId);
}

export async function getRunStatus(ctx: OperationsContext, principal: Principal, automationId: string, runId: string): Promise<OperationResponse> {
  const run = await scopedExecutionRun(ctx, principal.tenantId, automationId, runId);
  return run && canAccessAccount(principal, run.account_id) ? { status: 200, body: runView(run) } : { status: 404, body: { error: "run not found" } };
}

export async function getRunResult(ctx: OperationsContext, principal: Principal, automationId: string, runId: string): Promise<OperationResponse> {
  const run = await scopedExecutionRun(ctx, principal.tenantId, automationId, runId);
  if (!run || !canAccessAccount(principal, run.account_id)) return { status: 404, body: { error: "run not found" } };
  if (!isTerminal(run.state)) return { status: 202, body: runView(run) };
  const result = runResult(run);
  if (!result) return { status: 409, body: { ...runView(run), error: `run ended in state '${run.state}' without an accepted result` } };
  return { status: 200, body: result as unknown as Record<string, unknown> };
}

export async function scopedExecutionRun(ctx: OperationsContext, tenantId: string, automationId: string, runId: string) {
  const run = ctx.execution ? await ctx.execution.get(runId, tenantId) : ctx.runs.get(runId);
  return run && run.tenant_id === tenantId && run.automation_id === automationId && run.kind === "endpoint" ? run : undefined;
}

export function getScopedRun(runs: RunManager, tenantId: string, automationId: string, runId: string) {
  const run = runs.get(runId);
  return run && run.tenant_id === tenantId && run.automation_id === automationId && run.kind === "endpoint" ? run : undefined;
}

export function published(db: DatabaseSync, id: string, tenantId: string): AutomationRow | undefined {
  return db.prepare(`SELECT * FROM automations WHERE id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM revisions r WHERE r.automation_id = automations.id)`)
    .get(id, tenantId) as unknown as AutomationRow | undefined;
}

export function revisions(db: DatabaseSync, id: string): RevisionRow[] {
  return db.prepare(`SELECT * FROM revisions WHERE automation_id = ? ORDER BY revision`).all(id) as unknown as RevisionRow[];
}
