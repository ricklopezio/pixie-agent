import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderEnvironment} from '../scripts/render-environment.mjs';
const fixture = {
  SUPABASE_URL: 'https://fixture.supabase.co/', SUPABASE_PUBLIC_KEY: 'public-fixture',
  SUPABASE_OWNER_ID: 'owner-fixture', PIXIE_PROXY_SECRET: 'proxy-fixture',
  BROWSERBASE_API_KEY: 'browser-fixture', BROWSERBASE_PROJECT_ID: 'project-fixture',
  PIXIE_SECRET_ENCRYPTION_KEY: 'ab'.repeat(32), JEV_API_KEY: 'decision-fixture'
};
test('Render deployment forwards private runtime configuration without leaking it into build settings', () => {
  const values = renderEnvironment({...fixture, PIXIE_EXECUTION_STORE: 'postgres', PIXIE_DATABASE_URL: 'postgres://fixture',
    SUPABASE_OPERATOR_IDS: 'operator-fixture', SUPABASE_CLIENT_ACCOUNT_SCOPES: '{"client":["acct_melio"]}', RENDER_API_KEY: 'deployment-only', DEVMAIL_PASS: 'not-forwarded'});
  assert.equal(values.PIXIE_SECRET_ENCRYPTION_KEY, fixture.PIXIE_SECRET_ENCRYPTION_KEY);
  assert.equal(values.PIXIE_DATABASE_URL, 'postgres://fixture');
  assert.equal(values.SUPABASE_OPERATOR_IDS, 'operator-fixture');
  assert.equal(values.SUPABASE_CLIENT_ACCOUNT_SCOPES, '{"client":["acct_melio"]}');
  assert.equal(values.TYPESAFE_API_KEY, fixture.JEV_API_KEY);
  assert.equal(values.RENDER_API_KEY, undefined);
  assert.equal(values.DEVMAIL_PASS, undefined);
  assert.deepEqual(Object.keys(values).filter(key => key.startsWith('VITE_')).sort(),
    ['VITE_PIXIE_API_URL', 'VITE_SUPABASE_PUBLIC_KEY', 'VITE_SUPABASE_URL']);
  assert.equal(values.VITE_PIXIE_API_URL, 'https://fixture.supabase.co/functions/v1/pixie');
});
test('incomplete hosted configuration is rejected before provisioning', () => {
  assert.throws(() => renderEnvironment({...fixture, PIXIE_SECRET_ENCRYPTION_KEY: ''}), /Missing PIXIE_SECRET_ENCRYPTION_KEY/);
  assert.throws(() => renderEnvironment({...fixture, PIXIE_SECRET_ENCRYPTION_KEY: 'secret-invalid'}), /64 hexadecimal/);
  assert.throws(() => renderEnvironment({...fixture, PIXIE_EXECUTION_STORE: 'postgres'}), /PIXIE_DATABASE_URL/);
  assert.throws(() => renderEnvironment({...fixture, JEV_API_KEY: ''}), /Live execution requires/);
  assert.equal(renderEnvironment({...fixture, JEV_API_KEY: '', GATEWAY_ENGINE: 'scripted'}).GATEWAY_ENGINE, 'scripted');
});
