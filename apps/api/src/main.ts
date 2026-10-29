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
env.TYPESAFE_API_KEY ||= env.JEV_API_KEY;
const port = Number(env.PORT ?? env.GATEWAY_PORT ?? 4180);
const hosted = env.PIXIE_HOSTED === "1";
if (hosted && (!env.PIXIE_PROXY_SECRET || !env.SUPABASE_OWNER_ID)) throw new Error("Hosted mode requires proxy secret and Supabase owner allowlist");
const localToken = (value: string | undefined, fallback: string) => value ?? (hosted ? randomBytes(32).toString("hex") : fallback);
const dataDir = resolve(env.GATEWAY_DATA_DIR ?? resolve(root, "artifacts/gateway"));
const portalOrigin = env.GATEWAY_PORTAL_ORIGIN ?? "http://127.0.0.1:4174";
const engine = (env.GATEWAY_ENGINE ?? "live") as "live" | "scripted";
const publicBaseUrl = env.GATEWAY_PUBLIC_URL ?? `http://127.0.0.1:${port}`;
const studioBaseUrl = env.GATEWAY_STUDIO_URL ?? "http://127.0.0.1:5173";

mkdirSync(dataDir, { recursive: true });
const db = openDatabase(resolve(dataDir, "gateway.sqlite"));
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
const browserbaseProvider = new BrowserbaseProvider({ projectId: env.BROWSERBASE_PROJECT_ID, installationId: createHash("sha256").update(dataDir).digest("hex").slice(0, 20) });
if (env.BROWSERBASE_API_KEY && env.BROWSERBASE_PROJECT_ID) await browserbaseProvider.sweepOrphans();

if (engine === "live" && !env.TYPESAFE_API_KEY) {
  console.error("GATEWAY_ENGINE=live requires TYPESAFE_API_KEY in the environment (never in the repository). Set GATEWAY_ENGINE=scripted for an offline demo without a model.");
  process.exit(2);
}

const runner = new SubprocessRunner({ workerDir: resolve(root, "workers/jev"), cdpUrl: (accountId) => browsers.cdpUrlFor(accountId) });
const scriptRunner = new ScriptRunner((accountId) => browsers.cdpUrlFor(accountId));
const { app, shutdown } = buildApp({
  db,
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
  ...(env.SUPABASE_URL && env.SUPABASE_PUBLIC_KEY ? { supabaseAuth: { url: env.SUPABASE_URL, publicKey: env.SUPABASE_PUBLIC_KEY, ownerId: env.SUPABASE_OWNER_ID, clientIds: (env.SUPABASE_CLIENT_IDS ?? "").split(",").filter(Boolean) } } : {}),
  selectEngine: (definition, input) =>
    engine === "live"
      ? { engine: "live" }
      : {
          engine: "scripted",
          script: definition.checkpoints[0]?.id === "front-page" ? [] : todoScript(definition, input) ?? [
            { operation: "TYPE_TEXT", label: "Member ID" },
            { operation: "CLICK", label: "Search" },
            { operation: "CLICK", label: "View benefits overview" }
          ]
        }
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
console.log(`gateway api listening on http://127.0.0.1:${port} (engine=${engine}, data=${dataDir})`);

const stop = async () => {
  await shutdown();
  await browsers.closeAll();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
