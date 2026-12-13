import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { canonicalJson, newDefinition, validateDefinition, type AutomationDefinition } from "@gateway/definition";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";
import type { AutomationRow } from "./db.js";

export class RoutineError extends Error { constructor(readonly status: number, message: string) { super(message); } }
const nameSchema = z.string().trim().min(1).max(160);
const accountIdsSchema = z.array(z.string().min(1).max(160)).min(1).max(100);
export const createRoutineSchema = z.object({ name: nameSchema, startUrl: z.string().url().max(2000).optional(), definition: z.record(z.string(), z.unknown()).optional(), accountIds: accountIdsSchema.optional(), confirmed: z.literal(true) }).strict();
export const updateRoutineSchema = z.object({ expectedVersion: z.string().regex(/^[a-f0-9]{64}$/), name: nameSchema.optional(), definition: z.record(z.string(), z.unknown()).optional(), accountIds: accountIdsSchema.optional(), confirmed: z.literal(true) }).strict();
export const archiveRoutineSchema = z.object({ expectedVersion: z.string().regex(/^[a-f0-9]{64}$/), archived: z.boolean(), confirmed: z.literal(true) }).strict();
interface Metadata { automation_id: string; tenant_id: string; account_ids: string | null; archived_at: string | null; source_automation_id: string | null; created_by: string; generation: number }
export function initializeRoutines(db: DatabaseSync) {
  db.exec("CREATE TABLE IF NOT EXISTS routine_metadata(automation_id TEXT PRIMARY KEY REFERENCES automations(id),tenant_id TEXT NOT NULL,account_ids TEXT,archived_at TEXT,source_automation_id TEXT,created_by TEXT NOT NULL,generation INTEGER NOT NULL DEFAULT 0)");
  if (!(db.prepare("PRAGMA table_info(routine_metadata)").all() as { name: string }[]).some(row => row.name === "generation")) db.exec("ALTER TABLE routine_metadata ADD COLUMN generation INTEGER NOT NULL DEFAULT 0");
}
export function isRoutineArchived(db: DatabaseSync, id: string, tenantId: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='routine_metadata'").get()) return false;
  return Boolean(db.prepare("SELECT 1 FROM routine_metadata WHERE automation_id=? AND tenant_id=? AND archived_at IS NOT NULL").get(id, tenantId));
}
const secretPattern = /\bBearer\s+\S+|\b(?:sk-|fw_)[A-Za-z0-9_-]{10,}|(?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*["']?[^\s"',}]{8,}/i;
function safeDefinition(definition: AutomationDefinition): Record<string, unknown> {
  const redact = (value: unknown, key = ""): unknown => {
    if (key === "startUrl" || key === "sourceRecordingId" || key !== "secretRef" && /password|token|secret|credential|authorization|cookie/i.test(key)) return undefined;
    if (typeof value === "string") {
      if (key === "pattern" || secretPattern.test(value)) return "[redacted]";
      return value.replace(/https?:\/\/[^\s"<>]+/g, text => { try { const url = new URL(text); return url.search || url.hash || url.username || url.password ? `${url.origin}/[redacted]` : text; } catch { return "[URL redacted]"; } });
    }
    if (Array.isArray(value)) return value.map(item => redact(item));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).flatMap(([field, item]) => { const clean = redact(item, field); return clean === undefined ? [] : [[field, clean]]; }));
    return value;
  };
  const fields = new Set(["schemaVersion", "id", "name", "repository", "method", "keyFields", "adapterGenerator", "engine", "engineRevision", "allowedOrigins", "effect", "inputs", "outputs", "checkpoints", "assertions", "limits", "lists", "affordances", "authRequiredSignals"]);
  const contract = Object.fromEntries(Object.entries(definition).filter(([field]) => fields.has(field)));
  return { ...redact(contract) as Record<string, unknown>, urlRedacted: true, runnable: false };
}
export class Routines {
  constructor(private readonly db: DatabaseSync, private readonly options: { allowLoopback?: boolean } = {}) { initializeRoutines(db); }
  private metadata(id: string) { return this.db.prepare("SELECT * FROM routine_metadata WHERE automation_id=?").get(id) as Metadata | undefined; }
  private visible(principal: Principal, metadata: Metadata | undefined) {
    if (principal.accountIds === undefined) return true;
    if (!metadata?.account_ids) return false;
    const ids = JSON.parse(metadata.account_ids) as string[];
    return ids.length > 0 && ids.every(id => canAccessAccount(principal, id));
  }
  private row(principal: Principal, id: string) {
    const row = this.db.prepare("SELECT * FROM automations WHERE id=? AND tenant_id=?").get(id, principal.tenantId) as AutomationRow | undefined;
    if (!row || !this.visible(principal, this.metadata(id))) throw new RoutineError(404, "Routine unavailable");
    return row;
  }
  private scope(principal: Principal, accounts?: string[], previous?: string | null) {
    const ids = accounts ? [...new Set(accounts)] : previous === undefined ? principal.accountIds === undefined ? null : [...principal.accountIds] : previous === null ? null : JSON.parse(previous) as string[];
    if (ids === null) { if (principal.accountIds !== undefined) throw new RoutineError(403, "Account-scoped clients cannot create tenant-wide routines"); return null; }
    if (!ids.length || ids.some(id => !canAccessAccount(principal, id) || !this.db.prepare("SELECT 1 FROM accounts WHERE id=? AND tenant_id=?").get(id, principal.tenantId))) throw new RoutineError(403, "Choose accessible accounts in this workspace");
    return JSON.stringify(ids.sort());
  }
  private version(row: AutomationRow, metadata = this.metadata(row.id)) { return createHash("sha256").update(canonicalJson({ name: row.name, state: row.state, definition: row.definition, updatedAt: row.updated_at, accountIds: metadata?.account_ids ?? null, archivedAt: metadata?.archived_at ?? null, generation: metadata?.generation ?? 0 })).digest("hex"); }
  private validate(principal: Principal, definition: unknown, id: string, name: string) {
    if (!definition || typeof definition !== "object" || Array.isArray(definition) || Buffer.byteLength(JSON.stringify(definition)) > 100_000) throw new RoutineError(400, "Provide a bounded typed routine definition");
    const candidate = { ...definition, id, name };
    if (secretPattern.test(JSON.stringify(candidate))) throw new RoutineError(400, "Store credentials outside routine definitions");
    const check = validateDefinition(candidate, { allowLoopback: principal.role === "client" ? false : this.options.allowLoopback });
    if (!check.ok) throw new RoutineError(400, `Definition rejected: ${check.issues.slice(0, 5).map(issue => `${issue.path}: ${issue.message}`).join("; ")}`);
    const url = new URL(check.definition.startUrl);
    if (url.username || url.password || url.search || url.hash || secretPattern.test(JSON.stringify(candidate))) throw new RoutineError(400, "Store credentials outside routine definitions and use a public URL without query capabilities");
    if (principal.role === "operator") throw new RoutineError(403, "Operators cannot author routines");
    if (principal.role === "client" && (check.definition.effect !== "read" || check.definition.inputs.some(input => input.source.kind !== "caller"))) throw new RoutineError(403, "Clients may propose read-only drafts without stored-secret bindings");
    return check.definition;
  }
  private view(principal: Principal, row: AutomationRow) {
    const metadata = this.metadata(row.id); const definition = JSON.parse(row.definition) as AutomationDefinition;
    const clientSafe = principal.role !== "client" || definition.effect === "read" && definition.inputs.every(input => input.source.kind === "caller");
    const author = principal.role !== "operator" && clientSafe;
    return { id: row.id, name: String(safeDefinition({ ...definition, name: row.name }).name ?? "Routine"), state: row.state, version: this.version(row, metadata), archived: Boolean(metadata?.archived_at), archivedAt: metadata?.archived_at ?? null, accountIds: metadata?.account_ids ? JSON.parse(metadata.account_ids) as string[] : null, sourceRoutineId: metadata?.source_automation_id ?? null,
      definition: safeDefinition(definition), createdAt: row.created_at, updatedAt: row.updated_at, canUpdate: author && !metadata?.archived_at && ["draft", "published"].includes(row.state), canArchive: author && (principal.role !== "client" || row.state === "draft") && !metadata?.archived_at && !["recording", "testing"].includes(row.state), canRestore: author && (principal.role !== "client" || row.state === "draft") && Boolean(metadata?.archived_at), publicationRequiresOwnerReview: true };
  }
  list(principal: Principal, includeArchived = false) {
    return { routines: (this.db.prepare("SELECT * FROM automations WHERE tenant_id=? ORDER BY created_at DESC").all(principal.tenantId) as unknown as AutomationRow[]).filter(row => this.visible(principal, this.metadata(row.id)) && (includeArchived || !this.metadata(row.id)?.archived_at)).map(row => this.view(principal, row)) };
  }
  get(principal: Principal, id: string) { return this.view(principal, this.row(principal, id)); }
  create(principal: Principal, input: z.input<typeof createRoutineSchema>) {
    const data = createRoutineSchema.parse(input); const id = `auto-${randomUUID().slice(0, 12)}`;
    const scopes = this.scope(principal, data.accountIds);
    let definition = data.definition;
    if (!definition) {
      if (!data.startUrl) throw new RoutineError(400, "A public start URL or complete definition is required");
      const origin = new URL(data.startUrl).origin;
      definition = { ...newDefinition({ id, name: data.name, startUrl: data.startUrl, allowedOrigins: [origin] }), adapterGenerator: "manual", checkpoints: [{ id: "review-page", objective: "Observe this page only. Do not modify site state.", precondition: [], postcondition: [{ kind: "urlMatches", pattern: `^${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/` }], allowedEffects: [], maxActions: 1 }], outputs: [{ name: "observedAt", type: "date", required: true, extractor: { kind: "observedAt" } }], assertions: [{ kind: "required", output: "observedAt" }], limits: { maxActions: 1, deadlineMs: 30000 } };
    }
    const checked = this.validate(principal, definition, id, data.name); const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO automations(id,tenant_id,name,state,definition,created_at,updated_at) VALUES (?,?,?,'draft',?,?,?)").run(id, principal.tenantId, data.name, JSON.stringify(checked), now, now);
      this.db.prepare("INSERT INTO routine_metadata(automation_id,tenant_id,account_ids,archived_at,source_automation_id,created_by) VALUES (?,?,?,NULL,NULL,?)").run(id, principal.tenantId, scopes, principal.keyId);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    return this.get(principal, id);
  }
  update(principal: Principal, id: string, input: z.input<typeof updateRoutineSchema>) {
    const data = updateRoutineSchema.parse(input); const row = this.row(principal, id); const metadata = this.metadata(id);
    if (this.version(row, metadata) !== data.expectedVersion) throw new RoutineError(409, "Routine changed; read it again before editing");
    if (metadata?.archived_at || !["draft", "published"].includes(row.state)) throw new RoutineError(409, "Only an active draft can be edited; published routines create a new draft");
    const name = data.name ?? row.name; const definition = this.validate(principal, data.definition ?? JSON.parse(row.definition), row.id, name);
    const scopes = this.scope(principal, data.accountIds, metadata?.account_ids ?? null);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Re-check under the writer lock so Studio edits cannot be silently overwritten.
      const fresh = this.row(principal, id);
      if (this.version(fresh) !== data.expectedVersion) throw new RoutineError(409, "Routine changed; read it again before editing");
      if (row.state === "published") {
        const next = `auto-${randomUUID().slice(0, 12)}`; const now = new Date().toISOString();
        const copy = { ...definition, id: next, adapterGenerator: "manual" as const }; delete copy.sourceRecordingId;
        this.db.prepare("INSERT INTO automations(id,tenant_id,name,state,definition,created_at,updated_at) VALUES (?,?,?,'draft',?,?,?)").run(next, principal.tenantId, name, JSON.stringify(copy), now, now);
        this.db.prepare("INSERT INTO routine_metadata(automation_id,tenant_id,account_ids,archived_at,source_automation_id,created_by) VALUES (?,?,?,NULL,?,?)").run(next, principal.tenantId, scopes, id, principal.keyId);
        this.db.prepare("INSERT INTO routine_metadata(automation_id,tenant_id,account_ids,archived_at,source_automation_id,created_by,generation) VALUES (?,?,?,NULL,NULL,?,1) ON CONFLICT(automation_id) DO UPDATE SET generation=routine_metadata.generation+1").run(id, principal.tenantId, metadata?.account_ids ?? null, principal.keyId);
        this.db.exec("COMMIT"); return this.get(principal, next);
      }
      this.db.prepare("UPDATE automations SET name=?,definition=?,last_test_run_id=NULL,updated_at=? WHERE id=? AND tenant_id=? AND state='draft'").run(name, JSON.stringify(definition), new Date().toISOString(), id, principal.tenantId);
      this.db.prepare("INSERT INTO routine_metadata(automation_id,tenant_id,account_ids,archived_at,source_automation_id,created_by) VALUES (?,?,?,NULL,NULL,?) ON CONFLICT(automation_id) DO UPDATE SET account_ids=excluded.account_ids,generation=routine_metadata.generation+1").run(id, principal.tenantId, scopes, principal.keyId);
      this.db.exec("COMMIT"); return this.get(principal, id);
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  archive(principal: Principal, id: string, input: z.input<typeof archiveRoutineSchema>) {
    const data = archiveRoutineSchema.parse(input); const row = this.row(principal, id); const metadata = this.metadata(id);
    if (this.version(row, metadata) !== data.expectedVersion) throw new RoutineError(409, "Routine changed; read it again before archiving");
    const view = this.view(principal, row);
    if (data.archived ? !view.canArchive : !view.canRestore) throw new RoutineError(403, "Routine cannot be archived or restored by this client in its current state");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.version(this.row(principal, id)) !== data.expectedVersion) throw new RoutineError(409, "Routine changed; read it again before archiving");
      this.db.prepare("INSERT INTO routine_metadata(automation_id,tenant_id,account_ids,archived_at,source_automation_id,created_by) VALUES (?,?,?,?,NULL,?) ON CONFLICT(automation_id) DO UPDATE SET archived_at=excluded.archived_at,generation=routine_metadata.generation+1").run(id, principal.tenantId, metadata?.account_ids ?? null, data.archived ? new Date().toISOString() : null, principal.keyId);
      this.db.exec("COMMIT"); return this.get(principal, id);
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
}

export function registerRoutineRoutes(app: FastifyInstance, db: DatabaseSync, options: { allowLoopback?: boolean } = {}) {
  const service = new Routines(db, options); const auth = { preHandler: requireRole(db, "any") };
  const error = (caught: unknown, reply: import("fastify").FastifyReply) => reply.code(caught instanceof RoutineError ? caught.status : 400).send({ error: caught instanceof RoutineError ? caught.message : "Routine input rejected" });
  app.get<{ Querystring: { includeArchived?: string } }>("/v1/personal/routines", auth, async req => service.list(req.principal, req.query.includeArchived === "1"));
  app.get<{ Params: { id: string } }>("/v1/personal/routines/:id", auth, async (req, reply) => { try { return service.get(req.principal, req.params.id); } catch (caught) { return error(caught, reply); } });
  app.post("/v1/personal/routines", auth, async (req, reply) => { try { const created = service.create(req.principal, createRoutineSchema.parse(req.body)); return reply.code(201).send(created); } catch (caught) { return error(caught, reply); } });
  app.patch<{ Params: { id: string } }>("/v1/personal/routines/:id", auth, async (req, reply) => { try { return service.update(req.principal, req.params.id, updateRoutineSchema.parse(req.body)); } catch (caught) { return error(caught, reply); } });
  app.post<{ Params: { id: string } }>("/v1/personal/routines/:id/archive", auth, async (req, reply) => { try { return service.archive(req.principal, req.params.id, archiveRoutineSchema.parse(req.body)); } catch (caught) { return error(caught, reply); } });
  return service;
}
export function registerRoutineTools(server: McpServer, ctx: { db: DatabaseSync; allowLoopback?: boolean }, principal: Principal) {
  const service = new Routines(ctx.db, ctx); const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
  const attempt = (action: () => unknown) => { try { return result(action()); } catch (error) { return { isError: true, content: [{ type: "text" as const, text: error instanceof RoutineError ? error.message : "Routine input rejected" }] }; } };
  server.registerTool("list_routines", { description: "List shared scoped routine drafts and published contracts. Archived routines are hidden by default. No execution authority is granted.", inputSchema: { includeArchived: z.boolean().optional() } }, async ({ includeArchived }) => attempt(() => service.list(principal, includeArchived)));
  server.registerTool("get_routine", { description: "Read a redacted routine contract and optimistic edit version. Runtime URLs, recordings and secrets are not returned.", inputSchema: { routineId: z.string().min(1) } }, async ({ routineId }) => attempt(() => service.get(principal, routineId)));
  server.registerTool("create_routine", { description: "Create a shared read-only routine draft. Does not record, execute, publish or approve payment. Clients cannot bind stored secrets.", inputSchema: createRoutineSchema.shape }, async input => attempt(() => service.create(principal, input)));
  server.registerTool("update_routine", { description: "Edit a read-only draft using its current version. Updating a published routine produces a new draft and leaves its live revision unchanged. Does not publish or execute.", inputSchema: { routineId: z.string().min(1), ...updateRoutineSchema.shape } }, async ({ routineId, ...input }) => attempt(() => service.update(principal, routineId, input)));
  server.registerTool("archive_routine", { description: "Recoverably archive or restore a shared draft. Published archive requires owner/developer; runs and receipts are preserved.", inputSchema: { routineId: z.string().min(1), ...archiveRoutineSchema.shape } }, async ({ routineId, ...input }) => attempt(() => service.archive(principal, routineId, input)));
}
