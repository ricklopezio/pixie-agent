import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerChecks, SupabaseCatalog } from '../src/setup.js';

test('provider readiness accepts JEV alias and never exposes credential values', () => {
 const rows = providerChecks({ JEV_API_KEY: 'secret-value', SUPABASE_SECRET_KEY: 'another-secret' });
 assert.equal(rows[0]?.ok, true);
 assert.equal(rows[2]?.ok, false);
 assert.match(rows[2]!.detail, /SUPABASE_URL/);
 assert.doesNotMatch(JSON.stringify(rows), /secret-value|another-secret/);
});
test('Supabase uses secret key server-side, insert-only publication, and sanitized errors', async () => {
 const calls: {url: string; init?: RequestInit}[] = [];
 const fetcher: typeof fetch = async (url, init) => { calls.push({url: String(url), init}); return new Response(null, {status: 201}); };
 const catalog = new SupabaseCatalog({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_private' }, fetcher);
 await catalog.check(); await catalog.publish('demo', 1, {files: {}});
 assert.equal(calls[1]?.init?.method, 'POST');
 assert.equal((calls[1]?.init?.headers as Record<string,string>).apikey, 'sb_secret_private');
 assert.equal((calls[1]?.init?.headers as Record<string,string>).authorization, undefined);
 assert.equal((calls[1]?.init?.headers as Record<string,string>).Prefer, undefined);
 assert.equal(JSON.parse(String(calls[1]?.init?.body)).revision, 1);
 const bad = new SupabaseCatalog({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'hidden' }, async () => new Response('hidden details', {status: 401}));
 await assert.rejects(bad.check(), /HTTP 401/);
 await assert.rejects(bad.check(), e => !String(e).includes('hidden'));
 assert.throws(() => new SupabaseCatalog({SUPABASE_URL:'http://public.example',SUPABASE_SECRET_KEY:'key'}), /HTTPS/);
});
