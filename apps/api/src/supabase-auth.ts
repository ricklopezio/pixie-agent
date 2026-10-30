import type { FastifyInstance } from 'fastify';
import type { Principal } from './auth.js';
export interface SupabaseAuthOptions { url: string; publicKey: string; ownerId?: string; clientIds?: string[]; clientAccountScopes?: Record<string, string[]>; operatorIds?: string[]; tenantId?: string; fetcher?: typeof fetch }
/** Optional, immutable per-installation scopes for hosted machine identities. */
export function parseClientAccountScopes(value: string | undefined): Record<string, string[]> | undefined {
 if (!value) return undefined;
 let parsed: unknown;
 try { parsed = JSON.parse(value); } catch { throw new Error('SUPABASE_CLIENT_ACCOUNT_SCOPES must be a JSON object of user IDs to account ID arrays'); }
 if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
   Object.entries(parsed).some(([id, accounts]) => !id || !Array.isArray(accounts) || accounts.length > 100 || accounts.some(account => typeof account !== 'string' || !account))) {
  throw new Error('SUPABASE_CLIENT_ACCOUNT_SCOPES must be a JSON object of user IDs to account ID arrays');
 }
 return parsed as Record<string, string[]>;
}

/** Customer installation allowlist. Authentication alone never grants access. */
export function registerSupabaseAuth(app: FastifyInstance, options: SupabaseAuthOptions) {
 const url = new URL(options.url);
 if (url.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(url.hostname)) throw new Error('Supabase Auth requires HTTPS');
 const fetcher=options.fetcher ?? fetch;
 app.addHook('onRequest', async req => {
  const header=req.headers.authorization;
  // Only JWT-looking tokens are candidates. Existing installation API keys remain supported.
  if (!header?.startsWith('Bearer eyJ')) return;
  try {
   const response=await fetcher(`${url.origin}/auth/v1/user`,{headers:{apikey:options.publicKey,authorization:header},signal:AbortSignal.timeout(5000)});
   if (!response.ok) return;
   const user=await response.json() as {id?:string};
   if (!user.id) return;
   const role=user.id===options.ownerId ? 'owner' : options.operatorIds?.includes(user.id) ? 'operator' : options.clientIds?.includes(user.id) ? 'client' : null;
   if (!role) return;
   const accountIds = role === 'client' && options.clientAccountScopes && Object.hasOwn(options.clientAccountScopes, user.id) ? options.clientAccountScopes[user.id] : undefined;
   req.supabasePrincipal={...(accountIds === undefined ? {} : {accountIds}),keyId:`supabase:${user.id}:${role}`,tenantId:options.tenantId ?? 'tenant_demo',role,name:'Supabase user'};
  } catch { /* Fail closed; no remote errors or tokens enter logs. */ }
 });
}
declare module 'fastify' { interface FastifyRequest { supabasePrincipal?: Principal } }
