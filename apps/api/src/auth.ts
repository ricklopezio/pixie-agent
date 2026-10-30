import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyReply, FastifyRequest } from "fastify";
import { now } from "./db.js";

export type Role = "owner" | "operator" | "developer" | "client";

export interface Principal {
  keyId: string;
  tenantId: string;
  role: Role;
  name: string;
  /** Undefined means installation-wide access within the tenant; [] denies all accounts. */
  accountIds?: string[];
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createApiKey(db: DatabaseSync, tenantId: string, name: string, role: Role, token = `gw_${role}_${randomBytes(18).toString("base64url")}`, accountIds?: string[]) {
  if (accountIds !== undefined) {
    if (role !== 'client' || !Array.isArray(accountIds) || accountIds.length > 100 ||
      accountIds.some(id => typeof id !== 'string' || !db.prepare('SELECT 1 FROM accounts WHERE id=? AND tenant_id=?').get(id, tenantId))) {
      throw new Error('accountIds must list accounts in this tenant and is supported only for client keys');
    }
  }
  const id = randomUUID();
  db.prepare(`INSERT INTO api_keys (id, tenant_id, name, token_hash, role, created_at, account_ids) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, tenantId, name, hashToken(token), role, now(), accountIds === undefined ? null : JSON.stringify([...new Set(accountIds)]));
  return { id, token };
}

export function authenticate(db: DatabaseSync, request: FastifyRequest): Principal | null {
  if (request.supabasePrincipal) return request.supabasePrincipal;
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const row = db
    .prepare(`SELECT id, tenant_id, role, name, account_ids FROM api_keys WHERE token_hash = ? AND revoked_at IS NULL`)
    .get(hashToken(header.slice(7).trim())) as { id: string; tenant_id: string; role: Role; name: string; account_ids: string | null } | undefined;
  return row ? { keyId: row.id, tenantId: row.tenant_id, role: row.role, name: row.name, ...(row.account_ids === null ? {} : { accountIds: JSON.parse(row.account_ids) as string[] }) } : null;
}

export function canAccessAccount(principal: Principal, accountId: string): boolean {
  return principal.accountIds === undefined || principal.accountIds.includes(accountId);
}

export function requireRole(db: DatabaseSync, role: Role | "any") {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = authenticate(db, request);
    if (!principal) return reply.code(401).send({ error: "missing or invalid bearer token" });
    if (role !== "any" && principal.role !== role && !(role === "developer" && principal.role === "owner") && !(role === "client" && ["owner", "developer"].includes(principal.role) && request.supabasePrincipal)) return reply.code(403).send({ error: `requires a ${role} key` });
    request.principal = principal;
  };
}

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal;
  }
}
