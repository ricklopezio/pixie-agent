import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProxy } from '../../../supabase/functions/pixie/proxy.ts';

test('Edge gateway authenticates operators and preserves contract and MCP protocol headers', async () => {
  let id = 'operator';
  const settings: Record<string,string> = {SUPABASE_URL:'https://example.supabase.co',SUPABASE_ANON_KEY:'public',
    PIXIE_OWNER_ID:'owner',PIXIE_OPERATOR_IDS:' operator ',PIXIE_CLIENT_IDS:'client',
    PIXIE_WORKER_URL:'https://worker.example',PIXIE_PROXY_SECRET:'private-proxy-fixture'};
  const forwarded: {url:string; headers:Headers; body: unknown}[] = [];
  const proxy = createProxy(key => settings[key], async (url, options) => {
    if (String(url).includes('/auth/v1/user')) return Response.json({id});
    forwarded.push({url:String(url),headers:new Headers(options?.headers),body:options?.body});
    return Response.json({id:'run-fixture'}, {status:202,headers:{'mcp-session-id':'fixture-session'}});
  });
  const request = () => new Request('https://edge.example/functions/v1/pixie/v1/repositories/vendors/operations/create/runs?version=2', {
    method:'POST',headers:{authorization:'Bearer eyJ.fixture.signature','content-type':'application/json',
      'pixie-contract-version':'2','idempotency-key':'one','mcp-session-id':'fixture-session','x-pixie-proxy-secret':'attacker'},body:'{"input":{}}'
  });
  const response = await proxy(request());
  assert.equal(response.status,202);
  assert.equal(forwarded[0].url,'https://worker.example/v1/repositories/vendors/operations/create/runs?version=2');
  assert.equal(forwarded[0].headers.get('pixie-contract-version'),'2');
  assert.equal(forwarded[0].headers.get('idempotency-key'),'one');
  assert.equal(forwarded[0].headers.get('x-pixie-proxy-secret'),'private-proxy-fixture');
  assert.equal(response.headers.get('access-control-expose-headers'),'mcp-session-id');
  assert.equal(response.headers.get('mcp-session-id'),'fixture-session');
  id='stranger'; assert.equal((await proxy(request())).status,403); assert.equal(forwarded.length,1);
  assert.equal((await proxy(new Request('https://edge.example/functions/v1/pixie/mcp'))).status,401);
  const outage=createProxy(key=>settings[key],async()=>{throw new Error('private details');});
  const failed=await outage(request()); assert.equal(failed.status,503); assert.doesNotMatch(await failed.text(),/private details/);
});

test('hosted REST requests reach the real gateway and enforce verified client account scope', async () => {
  const {testApp, publishEligibility} = await import('./helpers.js');
  let user = 'restricted';
  const authFetch: typeof fetch = async () => Response.json({id:user});
  const built = await testApp({}, {supabaseAuth:{url:'https://example.supabase.co',publicKey:'public',
    clientIds:['restricted','allowed'],clientAccountScopes:{restricted:[],allowed:['acct_demo']},fetcher:authFetch}});
  try {
    const {id} = await publishEligibility(built.app,built.runs);
    const settings: Record<string,string> = {SUPABASE_URL:'https://example.supabase.co',SUPABASE_ANON_KEY:'public',
      PIXIE_CLIENT_IDS:'restricted,allowed',PIXIE_WORKER_URL:'https://worker.example',PIXIE_PROXY_SECRET:'proxy-fixture'};
    const proxy = createProxy(key=>settings[key],async(url,options)=>{
      if(String(url).includes('/auth/v1/user')) return Response.json({id:user});
      const target=new URL(String(url));
      const result=await built.app.inject({method:'POST',url:target.pathname+target.search,
        headers:Object.fromEntries(new Headers(options?.headers)),
        payload:Buffer.from(options!.body as ArrayBuffer).toString('utf8')});
      return new Response(result.body,{status:result.statusCode,headers:{'content-type':'application/json'}});
    });
    const request=()=>new Request(`https://edge.example/functions/v1/pixie/v1/repositories/${id}/operations/get/runs`,{
      method:'POST',headers:{authorization:'Bearer eyJ.fixture.signature','pixie-contract-version':'1','content-type':'application/json'},
      body:JSON.stringify({accountId:'acct_demo',input:{memberId:'DEMO-1001'}})});
    assert.equal((await proxy(request())).status,404);
    user='allowed';
    const allowed=await proxy(request()); assert.equal(allowed.status,202);
    const run=await allowed.json() as {id:string};
    assert.equal((await built.runs.waitForTerminal(run.id))?.state,'completed');
  } finally {await built.shutdown();built.db.close();}
});
