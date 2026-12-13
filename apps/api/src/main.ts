import { BoardWork } from "./board-work.js";
import { OpenAIRepair } from "./pge-repair.js";
import { FactoryRepair } from "./factory-repair.js";
import { NotteHandoff } from "./notte-handoff.js";
import { PlaidSandboxLink } from "./plaid-link.js";
import { JevTaskClassifier } from "./jev-classifier.js";
import { PgeDemo } from "./pge-demo.js";
import { NotteBrowser } from "./partner-browser.js";
import { SmolClient, SmolWorker } from "./smol-worker.js";
import { PartnerTracing } from "./partner-tracing.js";
import { PrivateFiles } from "./files.js";
import { PlaidSandboxProvider } from "./plaid-sandbox.js";
import { validateDeployment } from "./deployment-config.js";
import { MockPlaidProvider } from "./finance.js";
import { postgresConfig } from './postgres-config.js';
import { parseClientAccountScopes } from './supabase-auth.js';
import { AccountSecrets } from "./account-secrets.js";
import { createApiKey, hashToken } from "./auth.js";
import { Pool } from "pg";
import type { RunManagerOptions } from "./runs.js";
import { PostgresExecutionStore } from "./postgres-execution.js";
import { PostgresRuns } from "./postgres-runs.js";
import { PostgresWorker, ExecutionAuthenticationRequired } from "./postgres-worker.js";
import { startPostgresService } from "./postgres-service.js";
import fastifyStatic from "@fastify/static";
import "dotenv/config";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { todoScript } from "@gateway/definition";
import { bootstrap, buildApp } from "./app.js";
import { BrowserbaseProvider, LocalBrowserProvider } from "./browser-provider.js";
import { BrowserPool, recorderProfile } from "./browsers.js";
import { openDatabase } from "./db.js";
import { ScriptRunner, SubprocessRunner } from "./worker.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const env = process.env;
validateDeployment(env);
env.TYPESAFE_API_KEY ||= env.JEV_API_KEY;
const port = Number(env.PORT ?? env.GATEWAY_PORT ?? 4180);
const hosted = env.PIXIE_HOSTED === "1";
if (hosted && (!env.PIXIE_PROXY_SECRET || !env.SUPABASE_OWNER_ID)) throw new Error("Hosted mode requires proxy secret and Supabase owner allowlist");
const localToken = (value: string | undefined, fallback: string) => value ?? (hosted ? randomBytes(32).toString("hex") : fallback);
const dataDir = resolve(env.GATEWAY_DATA_DIR ?? resolve(root, "artifacts/gateway"));
const portalOrigin = env.GATEWAY_PORTAL_ORIGIN ?? "http://127.0.0.1:4174";
const engine = (env.GATEWAY_ENGINE ?? "live") as "live" | "scripted";
const publicBaseUrl = env.GATEWAY_PUBLIC_URL ?? env.RENDER_EXTERNAL_URL ?? `http://127.0.0.1:${port}`;
const studioBaseUrl = env.GATEWAY_STUDIO_URL ?? (env.RENDER_EXTERNAL_URL ? publicBaseUrl : "http://127.0.0.1:5173");

mkdirSync(dataDir, { recursive: true });
const db = openDatabase(resolve(dataDir, "gateway.sqlite"));
const accountSecrets = new AccountSecrets(db, env.PIXIE_SECRET_ENCRYPTION_KEY || undefined, hosted || env.PIXIE_DEPLOYMENT_MODE === "hybrid");
bootstrap(
  db,
  {
    developer: localToken(env.GATEWAY_DEV_TOKEN, "dev-token-local"),
    client: localToken(env.GATEWAY_CLIENT_TOKEN, "client-token-local"),
    otherTenantClient: localToken(env.GATEWAY_OTHER_CLIENT_TOKEN, "other-client-token-local")
  },
  portalOrigin
);

// Explicit customer-owned Browserbase context import for deployment migration.
if (env.PIXIE_LEMONADE_CONTEXT_ID) {
  db.prepare(`INSERT OR IGNORE INTO accounts (id,tenant_id,name,portal_origin,provider,environment,auth_required_signals,created_at) VALUES ('acct_lemonade','tenant_demo','Lemonade renters insurance','https://www.lemonade.com/login#email','browserbase','production',?,?)`).run(JSON.stringify([{kind:'urlMatches',pattern:'/login'}]),new Date().toISOString());
  db.prepare(`INSERT OR IGNORE INTO connections (id,account_id,environment,provider,state,context_id,context_status) VALUES ('lemonade-production','acct_lemonade','production','browserbase','connected',?,'active')`).run(env.PIXIE_LEMONADE_CONTEXT_ID);
}

// Local installations opt in to an owner key; existing developer keys are never promoted.
if (env.GATEWAY_OWNER_TOKEN) {
  const existing = db.prepare('SELECT role,tenant_id FROM api_keys WHERE token_hash=?').get(hashToken(env.GATEWAY_OWNER_TOKEN)) as {role: string; tenant_id: string} | undefined;
  if (existing && (existing.role !== 'owner' || existing.tenant_id !== 'tenant_demo')) throw new Error('GATEWAY_OWNER_TOKEN must be a distinct owner key');
  if (!existing) createApiKey(db, 'tenant_demo', 'installation owner', 'owner', env.GATEWAY_OWNER_TOKEN);
}

// One dedicated Chrome profile per account under browser-data/<accountId> (plus one for the Studio recorder);
// GATEWAY_CDP_URL collapses them onto a single external browser for development only.
const browsers = new BrowserPool({
  root: resolve(dataDir, "browser-data"),
  basePort: Number(env.GATEWAY_CHROME_PORT ?? 9333),
  mode: env.GATEWAY_BROWSER_VISIBLE === "1" ? "visible" : "headless",
  onRecovered: (name, cdpUrl) => console.warn(`browser profile ${name}: no open tabs on ${cdpUrl}; opened about:blank to restore a usable context`),
  ...(env.GATEWAY_CDP_URL ? { fixedCdpUrl: env.GATEWAY_CDP_URL } : {})
});
const localProvider = new LocalBrowserProvider(browsers);
const browserbaseProvider = new BrowserbaseProvider({ projectId: env.BROWSERBASE_PROJECT_ID, installationId: createHash("sha256").update(`${env.RENDER_SERVICE_ID ?? env.PIXIE_INSTALLATION_ID ?? "local"}:${dataDir}`).digest("hex").slice(0, 20) });
if (env.BROWSERBASE_API_KEY && env.BROWSERBASE_PROJECT_ID) await browserbaseProvider.sweepOrphans();

if (engine === "live" && !env.TYPESAFE_API_KEY) {
  console.error("GATEWAY_ENGINE=live requires TYPESAFE_API_KEY in the environment (never in the repository). Set GATEWAY_ENGINE=scripted for an offline demo without a model.");
  process.exit(2);
}

const partnerEngine = env.PIXIE_PARTNER_ENGINE ?? "scripted";
if (partnerEngine !== "scripted" && partnerEngine !== "live") throw new Error("PIXIE_PARTNER_ENGINE must be 'scripted' or 'live'");
if (partnerEngine === "live" && !env.TYPESAFE_API_KEY) {
  console.error("PIXIE_PARTNER_ENGINE=live requires TYPESAFE_API_KEY (or JEV_API_KEY) in the environment. Unset it for scripted partner reviews.");
  process.exit(2);
}

const runner = new SubprocessRunner({ workerDir: resolve(root, "workers/jev"), cdpUrl: (accountId) => browsers.cdpUrlFor(accountId) });
const scriptRunner = new ScriptRunner((accountId) => browsers.cdpUrlFor(accountId));
const selectEngine: RunManagerOptions["selectEngine"] = (definition, input) =>
    engine === "live"
      ? { engine: "live" }
      : {
          engine: "scripted",
          script: definition.checkpoints[0]?.id === "front-page" ? [] : todoScript(definition, input) ?? [
            { operation: "TYPE_TEXT", label: "Member ID" },
            { operation: "CLICK", label: "Search" },
            { operation: "CLICK", label: "View benefits overview" }
          ]
        };

if (env.PIXIE_EXECUTION_STORE && !["sqlite", "postgres"].includes(env.PIXIE_EXECUTION_STORE)) throw new Error("Unknown PIXIE_EXECUTION_STORE");
const postgres = env.PIXIE_EXECUTION_STORE === "postgres";
if (postgres && !env.PIXIE_DATABASE_URL) throw new Error("Postgres execution requires PIXIE_DATABASE_URL");
const executionPool = postgres ? new Pool(postgresConfig(env.PIXIE_DATABASE_URL!, env.PIXIE_DATABASE_CA_CERT)) : undefined;
// Migrations are an explicit deployment step, never silently applied at startup.
if (executionPool) await executionPool.query("SELECT 'pixie_execution.reconcile(text,uuid,text,text,text,text)'::regprocedure");
const executionStore = executionPool ? new PostgresExecutionStore(executionPool) : undefined;
const endpointExecution = executionStore ? new PostgresRuns(executionStore, params =>
  selectEngine(params.definition, params.input as Record<string, string | number | boolean>), async run => {
    const connection = db.prepare("SELECT c.state FROM connections c JOIN accounts a ON a.id=c.account_id WHERE c.account_id=? AND a.tenant_id=? AND c.state='connected'")
      .get(run.account_id,run.tenant_id);
    return Boolean(connection);
  }) : undefined;
const postgresWorker = executionStore ? new PostgresWorker({
  store: executionStore, workerId: `gateway-${randomBytes(12).toString("hex")}`, runner, scriptRunner,
  evidenceRoot: resolve(dataDir, "evidence"),
  prepare: async (job, signal) => {
    signal.throwIfAborted();
    const account = db.prepare("SELECT provider,environment FROM accounts WHERE id=? AND tenant_id=?")
      .get(job.account_id, job.tenant_id) as { provider: string; environment: string } | undefined;
    if (!account) throw new Error("account unavailable to worker");
    const secrets = accountSecrets.load(job.tenant_id,job.account_id);
    if (account.provider === "browserbase") {
      const connection = db.prepare("SELECT id,context_id,state FROM connections WHERE account_id=? AND environment=?")
        .get(job.account_id,account.environment) as { id: string; context_id: string; state: string } | undefined;
      if (!connection?.context_id || connection.state !== "connected") throw new ExecutionAuthenticationRequired(connection?.id);
      const lease = await browserbaseProvider.acquireSession({ accountId: job.account_id, environment: account.environment,
        contextId: connection.context_id, runId: job.id, queueTimeoutMs: job.definition.limits.deadlineMs });
      return { cdpUrl: lease.cdpUrl, connectionId: connection.id, secrets, release: async () => { await lease.release(); } };
    }
    // Separate from local authoring runs; persistent profile still belongs to this account.
    const profile = `pg_${createHash("sha256").update(`${job.tenant_id}:${job.account_id}`).digest("hex").slice(0,40)}`;
    const cdpUrl = await browsers.cdpUrlFor(profile);
    return { cdpUrl, secrets, release: async () => { await browsers.closeProfile(profile); } };
  }
}) : undefined;
let executionService: ReturnType<typeof startPostgresService> | undefined = undefined;
let stopping = false;
const pgeTracing = new PartnerTracing(env.TRACEROOT_API_KEY);
const boardWork = env.PIXIE_BOARD_ENABLED === "1" && env.VERCEL_TEAM_ID ? new BoardWork({db, team: env.VERCEL_TEAM_ID, channel: env.PIXIE_BOARD_CHANNEL ?? "pixie-personal-demo", baseUrl: publicBaseUrl}) : undefined;
const pgeDemo = new PgeDemo({ db, baseUrl: publicBaseUrl, evidenceRoot: resolve(dataDir, "partner-evidence"),
  browser: env.NOTTE_API_KEY ? new NotteBrowser(env.NOTTE_API_KEY) : undefined,
  worker: env.SMOL_CLOUD_TOKEN ? new SmolWorker(new SmolClient(env.SMOL_CLOUD_TOKEN), resolve(root, "workers/jev"), partnerEngine === "live" ? { typesafeApiKey: env.TYPESAFE_API_KEY } : {}) : undefined,
  partnerEngine,
  tracing: pgeTracing, boardWork, repairPlanner: env.PIXIE_REPAIR_PROVIDER === "factory"
    ? new FactoryRepair(env.PIXIE_FACTORY_EXECUTABLE ?? "droid", resolve(dataDir, "factory-repairs"))
    : env.OPENAI_API_KEY ? new OpenAIRepair(env.OPENAI_API_KEY, env.PIXIE_REPAIR_MODEL ?? "gpt-5.4-mini") : undefined });
const sandboxProvider = env.PLAID_SANDBOX_ACCESS_TOKEN && env.PLAID_CLIENT_ID && env.PLAID_SANDBOX_SECRET ? new PlaidSandboxProvider({clientId:env.PLAID_CLIENT_ID,secret:env.PLAID_SANDBOX_SECRET,accessToken:env.PLAID_SANDBOX_ACCESS_TOKEN}) : undefined;
const plaidLink = env.PLAID_CLIENT_ID && env.PLAID_SANDBOX_SECRET ? new PlaidSandboxLink(db,{clientId:env.PLAID_CLIENT_ID,secret:env.PLAID_SANDBOX_SECRET},accountSecrets,fetch,sandboxProvider) : undefined;
if(plaidLink && env.TYPESAFE_API_KEY) plaidLink.classifier = new JevTaskClassifier(env.TYPESAFE_API_KEY);
const { app, shutdown } = buildApp({
  notteHandoff:env.NOTTE_API_KEY && env.PIXIE_SECRET_ENCRYPTION_KEY ? new NotteHandoff({db,baseUrl:publicBaseUrl,browser:new NotteBrowser(env.NOTTE_API_KEY),secretEncryptionKey:env.PIXIE_SECRET_ENCRYPTION_KEY}) : undefined,
  plaidLink,
  pgeDemo,
  readiness: async () => {
    if (stopping) return false;
    if (executionPool) {
      if (!executionService?.isReady()) return false;
      await executionPool.query("SELECT 1");
    }
    return true;
  },
  accountSecrets,
  privateFiles: env.SUPABASE_URL && env.SUPABASE_SECRET_KEY ? new PrivateFiles({ url: env.SUPABASE_URL, secret: env.SUPABASE_SECRET_KEY, bucket: env.PIXIE_STORAGE_BUCKET ?? "pixie-personal-private" }) : undefined,
  transactionsProvider: env.PLAID_PROVIDER === "sandbox" ? plaidLink : env.PLAID_PROVIDER === "mock" ? new MockPlaidProvider() : undefined,
  db,
  endpointExecution,
  runner,
  evidenceRoot: resolve(dataDir, "evidence"),
  cdpUrl: (tenantId) => browsers.cdpUrlFor(recorderProfile(tenantId)),
  browserProviders: { local: localProvider, browserbase: browserbaseProvider },
  scriptRunner,
  browserbaseProvider,
  browserProfiles: () => browsers.profiles(),
  allowLoopback: env.GATEWAY_ALLOW_LOOPBACK !== "0",
  publicBaseUrl,
  studioBaseUrl,
  fireworksApiKey: env.FIREWORKS_API_KEY,
  fireworksEndpoint: env.PIXIE_FIREWORKS_ENDPOINT,
  logger: env.GATEWAY_LOG !== "0",
  ...(env.SUPABASE_URL && env.SUPABASE_PUBLIC_KEY ? { supabaseAuth: { url: env.SUPABASE_URL, publicKey: env.SUPABASE_PUBLIC_KEY, ownerId: env.SUPABASE_OWNER_ID, operatorIds: (env.SUPABASE_OPERATOR_IDS ?? "").split(",").map(x => x.trim()).filter(Boolean), clientAccountScopes: parseClientAccountScopes(env.SUPABASE_CLIENT_ACCOUNT_SCOPES), clientIds: (env.SUPABASE_CLIENT_IDS ?? "").split(",").filter(Boolean) } } : {}),
  selectEngine
});

if (hosted) {
  app.addHook("onRequest", async (req, reply) => {
    if (!/^\/(studio|v1|mcp)(\/|$|\?)/.test(req.url)) return;
    const supplied = Buffer.from(String(req.headers["x-pixie-proxy-secret"] ?? ""));
    const expected = Buffer.from(env.PIXIE_PROXY_SECRET!);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || !req.supabasePrincipal) {
      return reply.code(401).send({ error: "Use the authenticated Supabase gateway" });
    }
  });
}
const studioDist = resolve(root, "apps/studio/dist");
if (existsSync(studioDist)) {
  await app.register(fastifyStatic, { root: studioDist, prefix: "/" });
}
await app.listen({ port, host: env.GATEWAY_HOST ?? "127.0.0.1" });
console.log(`gateway api listening on http://127.0.0.1:${port} (engine=${engine}, partnerEngine=${partnerEngine}, data=${dataDir})`);

executionService = executionStore && postgresWorker
  ? startPostgresService(executionStore, postgresWorker, () => console.error("Postgres execution cycle failed; retrying after idle interval")) : undefined;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await executionService?.stop();
  await shutdown();
  await browsers.closeAll();
  await executionPool?.end();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
