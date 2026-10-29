// Authenticated API front door. The worker revalidates user identity and permissions.
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, idempotency-key, mcp-protocol-version, mcp-session-id', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS' };
Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, {status:204, headers:cors});
  const fail = (status: number, error: string) => Response.json({error}, {status,headers:cors});
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return fail(401, 'Sign in with Supabase');
  const auth = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, {headers:{authorization, apikey:Deno.env.get('SUPABASE_ANON_KEY')!}});
  if (!auth.ok) return fail(401, 'Invalid or expired session');
  const user = await auth.json();
  const allowed = [Deno.env.get('PIXIE_OWNER_ID'), ...(Deno.env.get('PIXIE_CLIENT_IDS') ?? '').split(',')].filter(Boolean);
  if (!allowed.includes(user.id)) return fail(403, 'Not authorized for this installation');
  const url = new URL(request.url);
  const path = url.pathname.replace(/^.*?\/pixie(?=\/|$)/, '') || '/';
  if (!/^\/(studio|v1|mcp)(\/|$)/.test(path) || path.includes('..')) return fail(404, 'Unknown API route');
  const target = new URL(Deno.env.get('PIXIE_WORKER_URL')!);
  target.pathname = path;
  target.search = url.search;
  const headers = new Headers({authorization, 'x-pixie-proxy-secret':Deno.env.get('PIXIE_PROXY_SECRET')!});
  for (const key of ['content-type','idempotency-key','accept','mcp-protocol-version','mcp-session-id']) {
    const value=request.headers.get(key); if(value) headers.set(key,value);
  }
  try {
    const upstream=await fetch(target, {method:request.method,headers,body:['GET','HEAD'].includes(request.method)?undefined:await request.arrayBuffer(),redirect:'error',signal:AbortSignal.timeout(25000)});
    const responseHeaders=new Headers(cors);
    for(const key of ['content-type','mcp-session-id']) { const value=upstream.headers.get(key); if(value) responseHeaders.set(key,value); }
    return new Response(upstream.body,{status:upstream.status,headers:responseHeaders});
  } catch { return fail(502,'Execution service unavailable'); }
});
