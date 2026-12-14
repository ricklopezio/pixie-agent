import {registerRealPgeManualRoutes,type RealPgeManualBrowser} from './real-pge-manual.js';
import { registerPgeDemo, type PgeDemo } from "./pge-demo.js";
import { registerFileRoutes, type PrivateFiles } from "./files.js";
import { registerFinanceRoutes, type TransactionsProvider } from "./finance.js";
import { PersonalWorkspace, registerWorkspace } from "./personal-workspace.js";
import { registerAgentActivity } from "./agent-activity.js";
import { registerPersonalUsage } from "./personal-usage.js";
import { registerRoutineRoutes } from "./routines.js";
import { registerPlaidLinkRoutes, type PlaidSandboxLink } from "./plaid-link.js";
import { registerNotteHandoffRoutes, type NotteHandoff } from "./notte-handoff.js";
import { AccountSecrets } from "./account-secrets.js";
import type { PostgresRuns } from "./postgres-runs.js";
import { registerSupabaseAuth, type SupabaseAuthOptions } from "./supabase-auth.js";
import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { createApiKey } from "./auth.js";
import { now } from "./db.js";
import { RunManager, type RunManagerOptions } from "./runs.js";
import { registerStudioRoutes } from "./studio.js";
import { registerV1Routes } from "./v1.js";
import { registerMcpRoute, mcpToolCatalog } from "./mcp.js";
import { registerConnectRoutes } from "./connect-activity.js";
import { backfillPublishedContracts } from "./contracts.js";
import type { BrowserProvider, BrowserbaseProvider } from "./browser-provider.js";
import { reconcilePublicationActivations } from "./publication.js";

export interface AppOptions extends Omit<RunManagerOptions, "db"> {
  db: DatabaseSync;
  pgeDemo?: PgeDemo;
  endpointExecution?: PostgresRuns;
  browserProviders?: Partial<Record<"local" | "browserbase", BrowserProvider>>;
  browserbaseProvider?: BrowserbaseProvider;
  cdpUrl: (tenantId: string) => Promise<string>;
  /** Browser profiles currently launched (for diagnostics); tenant-scoped filtering happens in the route. */
  browserProfiles?: () => { name: string; cdpUrl: string; userDataDir: string }[];
  allowLoopback: boolean;
  publicBaseUrl: string;
  fireworksApiKey?: string;
  fireworksEndpoint?: string;
  studioBaseUrl?: string;
  logger?: boolean;
  /** Checks execution dependencies without exposing credentials or error details. */
  readiness?: () => Promise<boolean>;
  transactionsProvider?: TransactionsProvider;
  plaidLink?: PlaidSandboxLink;
  notteHandoff?: NotteHandoff;
  manualPge?: RealPgeManualBrowser;
  privateFiles?: PrivateFiles;
  supabaseAuth?: SupabaseAuthOptions;
}

export interface BootstrapTokens {
  developer: string;
  client: string;
  otherTenantClient: string;
}

/** Creates the demo tenants once. Tokens come from the environment for local use and are never logged. */
export function bootstrap(db: DatabaseSync, tokens: BootstrapTokens, portalOrigin: string) {
  const exists = db.prepare(`SELECT 1 FROM tenants WHERE id = 'tenant_demo'`).get();
  if (!exists) {
    db.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant_demo', 'Demo clinic group'), ('tenant_other', 'Unrelated tenant')`).run();
    createApiKey(db, "tenant_demo", "studio developer", "developer", tokens.developer);
    createApiKey(db, "tenant_demo", "demo client", "client", tokens.client);
    createApiKey(db, "tenant_other", "other client", "client", tokens.otherTenantClient);
    db.prepare(`INSERT INTO accounts (id, tenant_id, name, portal_origin, created_at) VALUES (?, ?, ?, ?, ?)`).run("acct_demo", "tenant_demo", "Synthetic portal account", portalOrigin, now());
    db.prepare(`INSERT INTO accounts (id, tenant_id, name, portal_origin, created_at) VALUES (?, ?, ?, ?, ?)`).run("acct_other", "tenant_other", "Other tenant account", portalOrigin, now());
  }
  backfillPublishedContracts(db);
}

export function buildApp(options: AppOptions): { app: FastifyInstance; runs: RunManager; shutdown: () => Promise<void> } {
  const app = Fastify({ logger: options.logger ? { redact: ["req.headers.authorization", "req.headers.cookie"] } : false, bodyLimit: 1_000_000 });
  if (options.supabaseAuth) registerSupabaseAuth(app, options.supabaseAuth);
  const accountSecrets = options.accountSecrets ?? new AccountSecrets(options.db);
  const runs = new RunManager({
    accountSecrets,
    db: options.db,
    runner: options.runner,
    evidenceRoot: options.evidenceRoot,
    selectEngine: options.selectEngine,
    browserProviders: options.browserProviders,
    scriptRunner: options.scriptRunner
  });
  reconcilePublicationActivations(options.db);
  app.get("/health", async () => ({ ok: true, time: now() }));
  app.get("/ready", async (_request, reply) => {
    let ready = false;
    try {
      options.db.prepare("SELECT 1").get();
      ready = options.readiness ? await options.readiness() : true;
    } catch { /* Return only availability, never connection details. */ }
    return reply.code(ready ? 200 : 503).send({ ok: ready });
  });
  const studio = registerStudioRoutes(app, {
    accountSecrets,
    runs,
    execution: options.endpointExecution,
    cdpUrl: options.cdpUrl,
    browserProfiles: options.browserProfiles ?? (() => []),
    allowLoopback: options.allowLoopback,
    publicBaseUrl: options.publicBaseUrl,
    browserbaseProvider: options.browserbaseProvider,
    fireworksApiKey: options.fireworksApiKey,
    fireworksEndpoint: options.fireworksEndpoint
  });
  registerV1Routes(app, {
    runs,
    execution: options.endpointExecution,
    publicBaseUrl: options.publicBaseUrl,
    studioBaseUrl: options.studioBaseUrl,
    sendEvidenceFile: studio.sendEvidenceFile
  });
  registerPgeDemo(app, options.db, options.pgeDemo);
  registerFinanceRoutes(app, options.db, options.transactionsProvider);
  if(options.plaidLink) registerPlaidLinkRoutes(app,options.db,options.plaidLink);
  if(options.manualPge)registerRealPgeManualRoutes(app,options.db,options.manualPge);
  if(options.notteHandoff) {registerNotteHandoffRoutes(app,options.db,options.notteHandoff);app.addHook("onClose",async()=>options.notteHandoff!.close());}
  const workspace = new PersonalWorkspace(options.db, options.pgeDemo);
  registerWorkspace(app, options.db, workspace);
  registerAgentActivity(app,options.db,options.publicBaseUrl,options.pgeDemo);
  registerPersonalUsage(app, options.db);
  registerRoutineRoutes(app, options.db);
  registerConnectRoutes(app, options.db, {tools:mcpToolCatalog});
  const recurrenceTimer = setInterval(() => workspace.tick(), 60_000); recurrenceTimer.unref();
  app.addHook("onClose", async () => { clearInterval(recurrenceTimer); });
  registerFileRoutes(app, options.db, options.privateFiles);
  registerMcpRoute(app, { notteHandoff:options.notteHandoff, pgeDemo: options.pgeDemo, transactionsProvider: options.transactionsProvider, runs, execution: options.endpointExecution, publicBaseUrl: options.publicBaseUrl, studioBaseUrl: options.studioBaseUrl ?? "http://127.0.0.1:5173" });
  return {
    app,
    runs,
    shutdown: async () => {
      await options.pgeDemo?.close();
      await studio.stopAllRecordings();
      try {
        await options.browserbaseProvider?.sweepOrphans();
      } catch {
        console.error("Browserbase orphan sweep failed during shutdown");
      }
      await app.close();
    }
  };
}
