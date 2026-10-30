// The worker independently revalidates identity, role, and account permissions.
export function createProxy(env: (name: string) => string | undefined, fetcher: typeof fetch = fetch) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, idempotency-key, pixie-contract-version, mcp-protocol-version, mcp-session-id',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Expose-Headers': 'mcp-session-id'
  };
  return async (request: Request) => {
    if (request.method === 'OPTIONS') return new Response(null, {status:204, headers:cors});
    const fail = (status: number, error: string) => Response.json({error}, {status, headers:cors});
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return fail(401, 'Sign in with Supabase');
    let user: {id?: string};
    try {
      const auth = await fetcher(`${env('SUPABASE_URL')}/auth/v1/user`, {
        headers:{authorization, apikey:env('SUPABASE_ANON_KEY')!}, signal:AbortSignal.timeout(5000)
      });
      if (!auth.ok) return fail(401, 'Invalid or expired session');
      user = await auth.json();
    } catch { return fail(503, 'Authentication service unavailable'); }
    const allowed = [env('PIXIE_OWNER_ID'), ...['PIXIE_CLIENT_IDS', 'PIXIE_OPERATOR_IDS'].flatMap(key =>
      (env(key) ?? '').split(',').map(id => id.trim()))].filter(Boolean);
    if (!user.id || !allowed.includes(user.id)) return fail(403, 'Not authorized for this installation');
    const url = new URL(request.url);
    const path = url.pathname.replace(/^.*?\/pixie(?=\/|$)/, '') || '/';
    if (!/^\/(studio|v1|mcp)(\/|$)/.test(path) || path.includes('..')) return fail(404, 'Unknown API route');
    try {
      const target = new URL(env('PIXIE_WORKER_URL')!);
      target.pathname = path;
      target.search = url.search;
      const headers = new Headers({authorization, 'x-pixie-proxy-secret':env('PIXIE_PROXY_SECRET')!});
      for (const key of ['content-type','idempotency-key','pixie-contract-version','accept','mcp-protocol-version','mcp-session-id']) {
        const value = request.headers.get(key); if (value) headers.set(key,value);
      }
      const upstream = await fetcher(target, {method:request.method, headers,
        body:['GET','HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
        redirect:'error', signal:AbortSignal.timeout(25000)});
      const responseHeaders = new Headers(cors);
      for (const key of ['content-type','mcp-session-id']) {
        const value = upstream.headers.get(key); if (value) responseHeaders.set(key,value);
      }
      return new Response(upstream.body,{status:upstream.status,headers:responseHeaders});
    } catch { return fail(502,'Execution service unavailable'); }
  };
}
