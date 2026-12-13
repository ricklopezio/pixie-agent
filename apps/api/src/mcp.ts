import { listPersonalTasks, trackBill } from "./personal-tasks.js";
import { discoverBills } from "./finance.js";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { authenticate, canAccessAccount, type Principal } from "./auth.js";
import type { OperationsContext } from "./operations.js";
import { getContractRun, getRun, listOperations, startContractRun, startRun } from "./operations.js";

function toolResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

function createServer(ctx: OperationsContext, principal: Principal) {
  const server = new McpServer({ name: "pixie-operations", version: "1.0.0" });
  server.registerTool("list_operations", {
    description: "List this tenant's published operations and their input/output JSON schemas.",
    inputSchema: {}
  }, async () => toolResult(listOperations(ctx.runs.db, principal.tenantId)));
  server.registerTool("invoke", {
    description: "Start a published operation and return a run handle without waiting for completion.",
    inputSchema: {
      automationId: z.string().min(1).optional(),
      repository: z.string().min(1).optional(),
      method: z.string().min(1).optional(),
      version: z.number().int().positive().optional(),
      input: z.record(z.string(), z.unknown()),
      revision: z.number().int().positive().optional(),
      accountId: z.string().min(1).optional(),
      idempotencyKey: z.string().min(1).optional()
    }
  }, async ({ automationId, repository, method, version, input, revision, accountId, idempotencyKey }) => {
    if (automationId && (repository || method || version !== undefined)) return toolError("provide either automationId or repository/method/version, not both");
    if (!automationId && (!repository || !method || version === undefined)) return toolError("repository invocation requires repository, method, and version (contract major)");
    const started = automationId
      ? await startRun(ctx, principal, { automationId, input, revision, accountId, idempotencyKey, defaultLatestRevision: true })
      : await startContractRun(ctx, principal, { repository: repository!, method: method!, version, input, accountId, idempotencyKey });
    if (started.status >= 400) return toolError(JSON.stringify(started.body));
    const body = started.body as { id: string; state: string; links?: { self?: string } };
    return toolResult({
      runId: body.id,
      state: body.state,
      statusUrl: body.links?.self ?? `${ctx.publicBaseUrl.replace(/\/+$/, "")}/v1/automations/${encodeURIComponent(automationId!)}/runs/${encodeURIComponent(body.id)}`
    });
  });
  server.registerTool("get_run", {
    description: "Read a published operation run, its accepted result, verification summary, or failure.",
    inputSchema: {
      automationId: z.string().min(1).optional(),
      repository: z.string().min(1).optional(),
      method: z.string().min(1).optional(),
      version: z.number().int().positive().optional(),
      runId: z.string().min(1)
    }
  }, async ({ automationId, repository, method, runId }) => {
    if (automationId && (repository || method)) return toolError("provide either automationId or repository/method, not both");
    if (!automationId && (!repository || !method)) return toolError("get_run requires automationId or repository and method");
    const result = automationId
      ? await getRun(ctx, principal, automationId, runId)
      : await getContractRun(ctx, principal, repository!, method!, runId);
    if (result.status === 404) return toolError("not found");
    return toolResult(result.body);
  });
  server.registerTool("resume_run", {
    description: "After a human completes account login, resume the same read-only job using its pinned version. Restarts the read; writes cannot be replayed.",
    inputSchema: { runId: z.string().min(1) }
  }, async ({ runId }) => {
    const run = ctx.execution ? await ctx.execution.get(runId, principal.tenantId) : ctx.runs.get(runId);
    if (!run || !canAccessAccount(principal, run.account_id) || run.kind !== "endpoint" || run.tenant_id !== principal.tenantId) return toolError("run not found");
    const result = ctx.execution ? await ctx.execution.resume(runId, principal.tenantId) : ctx.runs.resume(runId, principal.tenantId);
    return result.ok ? toolResult({runId, state: result.run!.state}) : toolError(result.error!);
  });
  if (ctx.transactionsProvider) server.registerTool("discover_recurring_bills", {
    description: "Discover likely recurring bills from SYNTHETIC demo transactions. No bank is connected. Does not create tasks or pay bills. Merchant verification is required for current amounts and due dates.",
    inputSchema: {}
  }, async () => toolResult(await discoverBills(ctx.transactionsProvider!, principal)));
  server.registerTool("list_personal_tasks", {
    description: "Read persistent personal tasks and their GTD lists, status, and evidence. Synthetic demo tasks are labeled.", inputSchema: {}
  }, async () => toolResult({ tasks: listPersonalTasks(ctx.runs.db, principal) }));
  if (ctx.transactionsProvider) server.registerTool("track_recurring_bill", {
    description: "After the user explicitly agrees to track a discovered bill, save a monthly responsibility and one current task in Bills. Does not authorize or execute payment.",
    inputSchema: { accountId: z.string().min(1), merchant: z.string().min(1), confirmed: z.literal(true) }
  }, async input => {
    try { return toolResult(await trackBill(ctx.runs.db, ctx.transactionsProvider!, principal, input)); }
    catch { return toolError("Bill could not be tracked. Confirm it appears in discovery and the user agreed."); }
  });
  if (ctx.pgeDemo) {
    server.registerTool("pge_partner_status", { description: "Check Notte, smol, and Traceroot configuration for the synthetic PG&E read-only demonstration. No real PG&E account or payment.", inputSchema: {} }, async () => toolResult(ctx.pgeDemo!.status()));
    server.registerTool("review_pge_demo", { description: "After explicit user confirmation, review a SYNTHETIC PG&E bill through Notte and an isolated smol worker, with Traceroot verification spans. Never pays a bill.", inputSchema: { accountId: z.string().min(1), scenario: z.enum(["unpaid", "autopay", "scheduled", "incomplete"]), confirmed: z.literal(true) } }, async input => {
      if (!["owner", "developer"].includes(principal.role)) return toolError("Requires developer or owner access");
      try { return toolResult(ctx.pgeDemo!.start(principal, input.accountId, input.scenario)); }
      catch { return toolError("Demo unavailable: check integrations, account access, and active runs"); }
    });
    server.registerTool("get_pge_demo_run", { description: "Read a persisted synthetic PG&E review and verification result.", inputSchema: { runId: z.string().min(1) } }, async ({runId}) => {
      const result = ctx.pgeDemo!.get(principal, runId);
      return result ? toolResult(result) : toolError("Run not found");
    });
  }
  return server;
}

const sessions = new Map<string, { server: McpServer; transport: StreamableHTTPServerTransport; keyId: string }>();

export function registerMcpRoute(app: FastifyInstance, ctx: OperationsContext) {
  const db = ctx.runs.db;
  app.post("/mcp", async (req, reply) => {
    const principal = authenticate(db, req);
    if (!principal) {
      return reply.code(401).type("application/json").send({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Unauthorized: missing or invalid bearer token" },
        id: null
      });
    }
    if (principal.role !== "client") {
      return reply.code(403).type("application/json").send({
        jsonrpc: "2.0",
        error: { code: -32003, message: "Forbidden: a client key is required" },
        id: null
      });
    }
    const requestedSession = req.headers["mcp-session-id"];
    let session = typeof requestedSession === "string" ? sessions.get(requestedSession) : undefined;
    if (session && session.keyId !== principal.keyId) {
      return reply.code(404).type("application/json").send({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null });
    }
    if (typeof requestedSession === "string" && !session) {
      return reply.code(404).type("application/json").send({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null });
    }
    if (!session) {
      const server = createServer(ctx, principal);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
      await server.connect(transport);
      session = { server, transport, keyId: principal.keyId };
    }
    reply.hijack();
    await session.transport.handleRequest(req.raw, reply.raw, req.body);
    if (session.transport.sessionId) {
      sessions.set(session.transport.sessionId, session);
    }
  });
}
