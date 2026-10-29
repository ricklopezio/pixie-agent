import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Check, Project } from './main.js';
type Out = { log: (s: string) => void; error: (s: string) => void };
const providers = [
  { category: 'Decision engine', provider: 'Jev', required: ['TYPESAFE_API_KEY'], planned: 'Other decision providers' },
  { category: 'Browser runtime', provider: 'Browserbase', required: ['BROWSERBASE_API_KEY', 'BROWSERBASE_PROJECT_ID'], planned: 'Kernel' },
  { category: 'Application backend', provider: 'Supabase publication catalog', required: ['SUPABASE_URL', 'SUPABASE_SECRET_KEY'], planned: 'Supabase job storage, Convex' },
  { category: 'Application hosting', provider: 'Render', required: ['RENDER_API_KEY', 'PIXIE_RENDER_SERVICE_ID'], planned: 'AWS, Azure' }
];
export function providerChecks(env: NodeJS.ProcessEnv = process.env): Check[] {
  return providers.map(p => {
    const missing = p.required.filter(key => !(env[key] || (key === 'TYPESAFE_API_KEY' && env.JEV_API_KEY)));
    return { name: `${p.category}: ${p.provider}`, ok: !missing.length, level: 'warn', detail: missing.length ? `missing ${missing.join(', ')} (optional for local scripted mode)` : 'configured; use backend check for Supabase connectivity' };
  });
}
export function providerCommand(out: Out, json = false): number {
  const checks = providerChecks();
  if (json) out.log(JSON.stringify(checks));
  else checks.forEach((c, i) => out.log(`${c.ok ? 'ready' : 'setup'}  ${c.name}\n       ${c.detail}\n       Planned: ${providers[i]!.planned}`));
  return 0;
}
export class SupabaseCatalog {
  private url: string;
  constructor(private env: NodeJS.ProcessEnv = process.env, private fetcher: typeof fetch = fetch) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env');
    const url = new URL(env.SUPABASE_URL);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) throw new Error('Supabase URL must use HTTPS (except local development)');
    if (url.username || url.password || url.search || url.hash) throw new Error('Supabase URL must not contain credentials, query, or fragment');
    this.url = url.origin;
  }
  private async request(path: string, init: RequestInit = {}) {
    const key = this.env.SUPABASE_SECRET_KEY!;
    const response = await this.fetcher(`${this.url}/rest/v1/${path}`, { ...init, signal: AbortSignal.timeout(15000), headers: {
      apikey: key,
      // Legacy service-role JWTs require Authorization; new sb_secret keys do not.
      ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}),
      'content-type': 'application/json', ...init.headers
    }});
    if (!response.ok) throw new Error(`Supabase returned HTTP ${response.status}. Check project URL, server key, and apply 'pixie backend sql'.`);
    return response;
  }
  async check() { await this.request('pixie_publications?select=automation_id&limit=1'); }
  async publish(id: string, revision: number, artifact: unknown) {
    // Insert-only version history: a conflicting revision must never silently overwrite.
    await this.request('pixie_publications', { method: 'POST', body: JSON.stringify({ automation_id: id, revision, artifact }) });
  }
}
export async function backendCommand(action: string | undefined, id: string | undefined, project: Project, out: Out): Promise<number> {
  if (action === 'sql') {
    out.log(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../deploy/supabase/001_publications.sql'), 'utf8')); return 0;
  }
  if (action === 'check') { await new SupabaseCatalog().check(); out.log('Supabase catalog reachable. Local run state is SQLite. Supabase Auth requires an explicit owner/client allowlist.'); return 0; }
  if (action === 'push' && id) {
    const base = project.apiUrl.replace(/\/+$/, '');
    const headers = { authorization: `Bearer ${process.env.GATEWAY_DEV_TOKEN ?? 'dev-token-local'}` };
    const response = await fetch(`${base}/studio/automations/${encodeURIComponent(id)}/export`, { headers, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Workflow export failed with HTTP ${response.status}`);
    const artifact = await response.json() as Record<string, unknown>;
    const publishedResponse = await fetch(`${base}/v1/automations`, { headers, signal: AbortSignal.timeout(15000) });
    if (!publishedResponse.ok) throw new Error('Cannot verify published revision');
    const rows = await publishedResponse.json() as { id: string; latestRevision?: number; revisions?: { revision: number }[] }[];
    const row = rows.find(r => r.id === id);
    const revision = row?.latestRevision ?? Math.max(0, ...(row?.revisions ?? []).map(r => r.revision));
    if (!revision) throw new Error('Test and publish the workflow locally before exporting it to Supabase');
    await new SupabaseCatalog().publish(id, revision, artifact);
    out.log(`Published ${id} revision ${revision} to your Supabase catalog. Runtime hosting is separate.`); return 0;
  }
  out.error('usage: pixie backend check | sql | push <published-workflow-id>'); return 2;
}
