import './load-env.mjs';
import { readFileSync } from 'node:fs';
import { personalRenderEnvironment } from './personal-render-environment.mjs';
const env = process.env;
if (!env.RENDER_SERVICE_ID || !env.PIXIE_RELEASE_OBJECT || !env.PIXIE_RELEASE_SHA256) throw new Error('Deployment settings are missing');
const headers = { Authorization: `Bearer ${env.RENDER_API_KEY}`, 'content-type': 'application/json' };
async function api(path, method, body) {
  const response = await fetch(`https://api.render.com/v1${path}`, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Render update rejected: HTTP ${response.status}`);
  return response.json();
}
const values = { ...personalRenderEnvironment(env), NODE_VERSION: '24.12.0', PIXIE_RELEASE_OBJECT: env.PIXIE_RELEASE_OBJECT, PIXIE_RELEASE_SHA256: env.PIXIE_RELEASE_SHA256 };
await api(`/services/${env.RENDER_SERVICE_ID}/env-vars`, 'PUT', Object.entries(values).map(([key, value]) => ({ key, value })));
const bootstrap = Buffer.from(readFileSync('scripts/release-bootstrap.mjs', 'utf8')).toString('base64');
await api(`/services/${env.RENDER_SERVICE_ID}`, 'PATCH', { serviceDetails: { envSpecificDetails: {
  buildCommand: `node --input-type=module -e 'await import("data:text/javascript;base64,${bootstrap}")'`, startCommand: 'node scripts/start-native.mjs'
} } });
const deploy = await api(`/services/${env.RENDER_SERVICE_ID}/deploys`, 'POST', {});
console.log(JSON.stringify({ status: deploy.status, deployId: deploy.id, url: env.PIXIE_WORKER_URL }));
