import './load-env.mjs';
import { personalRenderEnvironment } from './personal-render-environment.mjs';
import { appendFileSync, readFileSync } from 'node:fs';
const env = process.env;
const name = 'pixie-personal';
const values = personalRenderEnvironment(env);
const bundle = Boolean(env.PIXIE_RELEASE_OBJECT && env.PIXIE_RELEASE_SHA256);
if (bundle) {
  values.PIXIE_RELEASE_OBJECT = env.PIXIE_RELEASE_OBJECT;
  values.PIXIE_RELEASE_SHA256 = env.PIXIE_RELEASE_SHA256;
  values.NODE_VERSION = '24.12.0';
}
const bootstrap = Buffer.from(readFileSync('scripts/release-bootstrap.mjs', 'utf8')).toString('base64');
const headers = { authorization: `Bearer ${env.RENDER_API_KEY}`, 'content-type': 'application/json' };
async function api(path, options = {}) {
  const response = await fetch(`https://api.render.com/v1${path}`, { ...options, headers });
  if (!response.ok) {
    const body = await response.json();
    let message = String(body.message ?? body.error ?? "Request rejected");
    for (const value of Object.values(values)) if (value && value.length > 8) message = message.split(value).join("[redacted]");
    throw new Error(`Render ${path}: HTTP ${response.status}: ${message}`);
  }
  return response.json();
}
const owners = await api('/owners');
const ownerId = env.RENDER_OWNER_ID ?? (owners.length === 1 ? owners[0].owner.id : undefined);
if (!ownerId) throw new Error('Choose a Render workspace');
const services = await api('/services?limit=100');
const existing = services.find(row => row.service.name === name);
if (existing) {
  console.log(JSON.stringify({ status: 'existing', id: existing.service.id, url: existing.service.serviceDetails.url }));
  process.exit(0);
}
const result = await api('/services', { method: 'POST', body: JSON.stringify({
  type: 'web_service', name, ownerId, repo: bundle ? "https://github.com/render-examples/express-hello-world" : env.PIXIE_REPO_URL,
  branch: 'main', autoDeployTrigger: 'off',
  envVars: Object.entries(values).map(([key, value]) => ({ key, value })),
  serviceDetails: { runtime: bundle ? 'node' : 'docker', plan: 'starter', region: 'ohio', healthCheckPath: '/ready', numInstances: 1,
    envSpecificDetails: bundle ? {
      buildCommand: `node --input-type=module -e 'await import("data:text/javascript;base64,${bootstrap}")'`,
      startCommand: 'node scripts/start-native.mjs'
    } : { dockerfilePath: './Dockerfile', dockerContext: '.' },
    disk: { name: 'pixie-personal-data', mountPath: '/var/data', sizeGB: 1 } }
}) });
const service = result.service ?? result;
appendFileSync('.env', `\nRENDER_SERVICE_ID=${service.id}\nPIXIE_WORKER_URL=${service.serviceDetails.url}\n`);
console.log(JSON.stringify({ status: 'created', id: service.id, url: service.serviceDetails.url, deployId: result.deployId }));
