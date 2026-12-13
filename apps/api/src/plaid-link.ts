import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AccountSecrets } from "./account-secrets.js";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";
import type { BankTransaction, TransactionsProvider } from "./finance.js";
import type { TaskClassifier } from "./jev-classifier.js";
import { PlaidSandboxProvider } from "./plaid-sandbox.js";

interface Connection { id: string; account_id: string; bank_account_id: string; name: string; mask: string | null; subtype: string | null; connected_at: string; seed_requested: number; seed_verified: number }
/** Real Sandbox Link and exchange. Access tokens stay encrypted in the account secret store. */
export class PlaidSandboxLink implements TransactionsProvider {
  readonly mode = "sandbox" as const;
  classifier?: TaskClassifier;
  private readonly mutations = new Set<string>();
  constructor(private readonly db: DatabaseSync, private readonly credentials: { clientId: string; secret: string }, private readonly secrets: AccountSecrets, private readonly fetcher: typeof fetch = fetch, private readonly fallback?: TransactionsProvider) {
    if (!secrets.encryptionConfigured) throw new Error("Plaid Link requires encrypted access-token storage");
    db.exec(`CREATE TABLE IF NOT EXISTS plaid_link_requests(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,account_id TEXT NOT NULL,key_id TEXT NOT NULL,expires_at TEXT NOT NULL,state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS plaid_connections(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,account_id TEXT NOT NULL,bank_account_id TEXT NOT NULL,name TEXT NOT NULL,mask TEXT,subtype TEXT,connected_at TEXT NOT NULL,UNIQUE(tenant_id,account_id));`);
    const columns = db.prepare("PRAGMA table_info(plaid_connections)").all() as { name: string }[];
    for (const column of ["seed_requested", "seed_verified"]) if (!columns.some(row => row.name === column)) db.exec(`ALTER TABLE plaid_connections ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
  }
  private account(principal: Principal, account: string) {
    if (!canAccessAccount(principal, account) || !this.db.prepare("SELECT 1 FROM accounts WHERE id=? AND tenant_id=?").get(account, principal.tenantId)) throw new Error("Account unavailable");
  }
  private async call(path: string, body: Record<string, unknown>) {
    const response = await this.fetcher(`https://sandbox.plaid.com/${path}`, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20_000), body: JSON.stringify({ client_id: this.credentials.clientId, secret: this.credentials.secret, ...body }) });
    if (!response.ok) {
      // A prior successful remove may have lost its local acknowledgement. Plaid's explicit
      // ITEM_NOT_FOUND is proof that the item is already inaccessible, not a transport failure.
      if (path === "item/remove" && response.status === 400) {
        const error = await response.json().catch(() => null) as { error_code?: string } | null;
        if (error?.error_code === "ITEM_NOT_FOUND") return { already_removed: true };
      }
      throw new Error("Plaid Sandbox request unavailable");
    }
    return response.json() as Promise<Record<string, unknown>>;
  }
  async create(principal: Principal, accountId: string) {
    this.account(principal, accountId);
    const requestId = randomUUID();
    const data = z.object({ link_token: z.string().startsWith("link-sandbox-"), expiration: z.iso.datetime() }).parse(await this.call("link/token/create", { user: { client_user_id: `${principal.tenantId}:${accountId}` }, client_name: "Pixie Personal", products: ["transactions"], transactions: { days_requested: 180 }, country_codes: ["US"], language: "en", account_filters: { depository: { account_subtypes: ["checking", "savings"] } } }));
    const expires = new Date(Math.min(Date.parse(data.expiration), Date.now() + 30 * 60_000)).toISOString();
    this.db.prepare("INSERT INTO plaid_link_requests VALUES (?,?,?,?,?,'pending')").run(requestId, principal.tenantId, accountId, principal.keyId, expires);
    return { requestId, linkToken: data.link_token, expiration: expires, mode: this.mode, synthetic: true };
  }
  async exchange(principal: Principal, input: { requestId: string; publicToken: string; bankAccountId?: string; seedDemo?: boolean }) {
    if (!input.publicToken.startsWith("public-sandbox-")) throw new Error("Sandbox public token required");
    const request = this.db.prepare("SELECT account_id,expires_at FROM plaid_link_requests WHERE id=? AND tenant_id=? AND key_id=? AND state='pending'").get(input.requestId, principal.tenantId, principal.keyId) as { account_id: string; expires_at: string } | undefined;
    if (!request || Date.parse(request.expires_at) <= Date.now()) throw new Error("Link request expired or unavailable");
    this.account(principal, request.account_id);
    const mutationKey = `${principal.tenantId}:${request.account_id}`;
    if (this.mutations.has(mutationKey)) throw new Error("Bank connection is being changed");
    this.mutations.add(mutationKey);
    const reserved = this.db.prepare("UPDATE plaid_link_requests SET state='exchanging' WHERE id=? AND state='pending'").run(input.requestId);
    if (!reserved.changes) { this.mutations.delete(mutationKey); throw new Error("Link request already used"); }
    try {
      const data = z.object({ access_token: z.string().startsWith("access-sandbox-") }).parse(await this.call("item/public_token/exchange", { public_token: input.publicToken }));
      const accounts = z.object({ accounts: z.array(z.object({ account_id: z.string(), name: z.string().max(200), mask: z.string().nullable(), subtype: z.string().nullable() })) }).parse(await this.call("accounts/get", { access_token: data.access_token }));
      const account = input.bankAccountId ? accounts.accounts.find(row => row.account_id === input.bankAccountId) : accounts.accounts.length === 1 ? accounts.accounts[0] : undefined;
      if (!account || !["checking", "savings"].includes(account.subtype ?? "")) throw new Error("Select exactly one available Sandbox checking or savings account");
      if (input.seedDemo) {
        const transactions = [];
        const asOf = new Date();
        for (let monthsAgo = 3; monthsAgo >= 1; monthsAgo--) {
          for (const [description, day, amount] of [["PG&E", 8, [164.32, 178.46, 192.18][3 - monthsAgo]], ["Netflix", 12, 17.99], ["AT&T", 15, 85]] as const) {
            const date = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - monthsAgo, day)).toISOString().slice(0, 10);
            transactions.push({ description, amount, date_posted: date, date_transacted: date, iso_currency_code: "USD", account_id: account.account_id });
          }
        }
        await this.call("sandbox/transactions/create", { access_token: data.access_token, transactions });
      }
      this.secrets.storeService(principal.tenantId, request.account_id, "plaid-sandbox", data.access_token);
      this.db.prepare("INSERT INTO plaid_connections(id,tenant_id,account_id,bank_account_id,name,mask,subtype,connected_at,seed_requested,seed_verified) VALUES (?,?,?,?,?,?,?,?,?,0) ON CONFLICT(tenant_id,account_id) DO UPDATE SET bank_account_id=excluded.bank_account_id,name=excluded.name,mask=excluded.mask,subtype=excluded.subtype,connected_at=excluded.connected_at,seed_requested=excluded.seed_requested,seed_verified=0").run(randomUUID(), principal.tenantId, request.account_id, account.account_id, account.name, account.mask, account.subtype, new Date().toISOString(), input.seedDemo ? 1 : 0);
      this.db.prepare("UPDATE plaid_link_requests SET state='complete' WHERE id=?").run(input.requestId);
      return { connected: true, accountId: request.account_id, mode: this.mode, synthetic: true, demoTransactionsSeeded: false, demoTransactionSeedRequestAccepted: Boolean(input.seedDemo), demoTransactionsStatus: input.seedDemo ? "pending" : "not_requested", accounts: [{ id: account.account_id, name: account.name, mask: account.mask, subtype: account.subtype }] };
    } catch { this.db.prepare("UPDATE plaid_link_requests SET state='failed' WHERE id=?").run(input.requestId); throw new Error("Sandbox connection could not be completed; start a new Link request"); }
    finally { this.mutations.delete(mutationKey); }
  }
  async disconnect(principal: Principal, accountId: string, confirmed: boolean) {
    if (principal.role !== "owner" || confirmed !== true) throw new Error("Owner confirmation required");
    this.account(principal, accountId);
    const mutationKey = `${principal.tenantId}:${accountId}`;
    if (this.mutations.has(mutationKey)) throw new Error("Bank connection is being changed");
    this.mutations.add(mutationKey);
    try {
      const token = this.secrets.loadService(principal.tenantId, accountId, "plaid-sandbox");
      const connection = this.db.prepare("SELECT id FROM plaid_connections WHERE tenant_id=? AND account_id=?").get(principal.tenantId, accountId) as { id: string } | undefined;
      if (connection && !token) throw new Error("Stored bank connection cannot be revoked");
      // Only successful provider revocation permits local cleanup. Failure leaves the connection visible.
      if (token) await this.call("item/remove", { access_token: token });
      if (this.secrets.loadService(principal.tenantId, accountId, "plaid-sandbox") !== token) throw new Error("Bank connection changed during revocation");
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.prepare("DELETE FROM plaid_connections WHERE tenant_id=? AND account_id=?").run(principal.tenantId, accountId);
        this.db.prepare("DELETE FROM service_secrets WHERE tenant_id=? AND account_id=? AND namespace='plaid-sandbox'").run(principal.tenantId, accountId);
        this.db.prepare("UPDATE plaid_link_requests SET state='cancelled' WHERE tenant_id=? AND account_id=? AND state IN ('pending','exchanging')").run(principal.tenantId, accountId);
        this.db.exec("COMMIT");
      } catch (error) { this.db.exec("ROLLBACK"); throw error; }
      return { disconnected: true, accountId, mode: this.mode, preservedTasks: true, alreadyDisconnected: !connection && !token };
    } finally { this.mutations.delete(mutationKey); }
  }
  connections(principal: Principal) {
    return (this.db.prepare("SELECT * FROM plaid_connections WHERE tenant_id=?").all(principal.tenantId) as unknown as Connection[]).filter(row => canAccessAccount(principal, row.account_id)).map(row => ({ accountId: row.account_id, name: row.name, mask: row.mask, subtype: row.subtype, connectedAt: row.connected_at, demoTransactionsStatus: row.seed_requested ? row.seed_verified ? "verified" : "pending" : "not_requested" }));
  }
  async transactions(asOf: Date, principal?: Principal): Promise<BankTransaction[]> {
    if (!principal) throw new Error("Scoped principal required for linked Sandbox discovery");
    const connections = (this.db.prepare("SELECT * FROM plaid_connections WHERE tenant_id=?").all(principal.tenantId) as unknown as Connection[]).filter(row => canAccessAccount(principal, row.account_id));
    if (!connections.length) return this.fallback ? this.fallback.transactions(asOf, principal) : [];
    const rows = await Promise.all(connections.map(async connection => {
      const accessToken = this.secrets.loadService(principal.tenantId, connection.account_id, "plaid-sandbox");
      if (!accessToken) throw new Error("Sandbox connection needs reconnection");
      const provider = new PlaidSandboxProvider({ ...this.credentials, accessToken }, this.fetcher);
      const transactions = (await provider.transactions(asOf)).filter(row => row.accountId === connection.bank_account_id).map(row => ({ ...row, accountId: connection.account_id }));
      if (connection.seed_requested && !connection.seed_verified && ["PG&E", "Netflix", "AT&T"].every(merchant => transactions.filter(row => row.merchant === merchant && !row.pending).length >= 3)) {
        this.db.prepare("UPDATE plaid_connections SET seed_verified=1 WHERE id=?").run(connection.id);
      }
      return transactions;
    }));
    return rows.flat();
  }
}

export function registerPlaidLinkRoutes(app: FastifyInstance, db: DatabaseSync, service?: PlaidSandboxLink) {
  app.get("/v1/finance/plaid/connections", { preHandler: requireRole(db, "any") }, async req => ({ connections: service?.connections(req.principal) ?? [], mode: "sandbox", configured: Boolean(service) }));
  app.post("/v1/finance/plaid/link", { preHandler: requireRole(db, "developer") }, async (req, reply) => {
    const body = z.object({ accountId: z.string().min(1) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Account required" });
    if (!service) return reply.code(503).send({ error: "Plaid Sandbox Link unavailable" });
    try { return await service.create(req.principal, body.data.accountId); } catch { return reply.code(400).send({ error: "Sandbox Link could not start for this account" }); }
  });
  app.post("/v1/finance/plaid/exchange", { preHandler: requireRole(db, "developer") }, async (req, reply) => {
    const body = z.object({ requestId: z.string().uuid(), publicToken: z.string().min(1).max(500), bankAccountId: z.string().min(1).max(200).optional(), seedDemo: z.boolean().optional() }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Sandbox Link result required" });
    if (!service) return reply.code(503).send({ error: "Plaid Sandbox Link unavailable" });
    try { return await service.exchange(req.principal, body.data); } catch { return reply.code(400).send({ error: "Sandbox Link exchange failed; start a new connection" }); }
  });
  app.post("/v1/finance/plaid/disconnect", { preHandler: requireRole(db, "owner") }, async (req, reply) => {
    const body = z.object({ accountId: z.string().min(1).max(200), confirmed: z.literal(true) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Confirm the bank account to disconnect" });
    if (!service) return reply.code(503).send({ error: "Plaid Sandbox connection management unavailable" });
    try { return await service.disconnect(req.principal, body.data.accountId, body.data.confirmed); }
    catch (error) { return reply.code(error instanceof Error && error.message === "Account unavailable" ? 404 : 502).send({ error: "Bank connection could not be revoked. Its local connection has not been reported as removed." }); }
  });
}
