import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDeployment } from '../src/deployment-config.js';
test('hybrid runtime refuses missing encryption, weak keys, or shared role keys', () => {
  const env = { PIXIE_DEPLOYMENT_MODE: 'hybrid', GATEWAY_DEV_TOKEN: 'd'.repeat(40), GATEWAY_CLIENT_TOKEN: 'c'.repeat(40), GATEWAY_OTHER_CLIENT_TOKEN: 'o'.repeat(40), GATEWAY_OWNER_TOKEN: 'w'.repeat(40), PIXIE_SECRET_ENCRYPTION_KEY: 'aa'.repeat(32), SUPABASE_URL: 'https://example.supabase.co', SUPABASE_PUBLIC_KEY: 'public', SUPABASE_OWNER_ID: 'owner', GATEWAY_DATA_DIR: '/var/data/pixie' };
  validateDeployment(env);
  assert.throws(() => validateDeployment({ ...env, PIXIE_SECRET_ENCRYPTION_KEY: '' }));
  assert.throws(() => validateDeployment({ ...env, GATEWAY_DEV_TOKEN: 'dev-token-local' }));
  assert.throws(() => validateDeployment({ ...env, GATEWAY_OWNER_TOKEN: env.GATEWAY_DEV_TOKEN }));
});
