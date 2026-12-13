import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personalRenderEnvironment } from '../scripts/personal-render-environment.mjs';
const fixture = Object.fromEntries(['SUPABASE_URL','SUPABASE_PUBLIC_KEY','SUPABASE_OWNER_ID','BROWSERBASE_API_KEY','BROWSERBASE_PROJECT_ID','PIXIE_SECRET_ENCRYPTION_KEY','GATEWAY_OWNER_TOKEN','GATEWAY_DEV_TOKEN','GATEWAY_CLIENT_TOKEN','GATEWAY_OTHER_CLIENT_TOKEN'].map(key => [key, 'fixture']));
test('personal deployment isolates identity, forwards only allowlisted secrets, and keeps browser settings public', () => {
  const values = personalRenderEnvironment({ ...fixture, RENDER_API_KEY: 'never-forward', PLAID_PRODUCTION_SECRET: 'never-forward', SUPABASE_SECRET_KEY: 'runtime-only', OPENAI_API_KEY: 'openai-server-only', NOTTE_API_KEY: 'notte-server-only', SMOL_CLOUD_TOKEN: 'smol-server-only', TRACEROOT_API_KEY: 'traceroot-server-only' });
  assert.equal(values.RENDER_API_KEY, undefined);
  assert.equal(values.PLAID_PRODUCTION_SECRET, undefined);
  assert.equal(values.SUPABASE_SECRET_KEY, 'runtime-only');
  for (const key of ['OPENAI_API_KEY','NOTTE_API_KEY','SMOL_CLOUD_TOKEN','TRACEROOT_API_KEY']) assert.ok(values[key]);
  assert.equal(values.PIXIE_HOSTED, '0');
  assert.equal(values.PIXIE_DEPLOYMENT_MODE, 'hybrid');
  assert.equal(values.GATEWAY_DATA_DIR, '/var/data/pixie');
  assert.equal(values.VITE_PIXIE_API_URL, '');
  assert.deepEqual(Object.keys(values).filter(key => key.startsWith('VITE_')).sort(), ['VITE_PIXIE_API_URL','VITE_SUPABASE_PUBLIC_KEY','VITE_SUPABASE_URL']);
  assert.throws(() => personalRenderEnvironment({ ...fixture, GATEWAY_OWNER_TOKEN: '' }), /Missing/);
});
