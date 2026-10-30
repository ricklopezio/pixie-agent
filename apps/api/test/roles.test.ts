import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApiKey } from '../src/auth.js';
import { openDatabase } from '../src/db.js';
import { testApp, call, TOKENS } from './helpers.js';

test('owner and operator permissions do not promote developers or permit operator authoring', async () => {
  const app = await testApp();
  try {
    const owner = createApiKey(app.db, 'tenant_demo', 'owner', 'owner').token;
    const operator = createApiKey(app.db, 'tenant_demo', 'operator', 'operator').token;
    assert.equal((await call(app.app, operator, 'GET', '/studio/me')).json.role, 'operator');
    assert.equal((await call(app.app, operator, 'GET', '/studio/accounts')).status, 200);
    assert.equal((await call(app.app, operator, 'POST', '/studio/automations', { name: 'denied' })).status, 403);
    assert.equal((await call(app.app, operator, 'PUT', '/studio/accounts/acct_demo/secrets', {password: 'fixture'})).status, 403);
    assert.equal((await call(app.app, operator, 'POST', '/studio/api-keys', { name: 'escalation', role: 'owner' })).status, 403);
    assert.equal((await call(app.app, TOKENS.developer, 'POST', '/studio/api-keys', { name: 'escalation', role: 'operator' })).status, 403);
    assert.equal((await call(app.app, owner, 'POST', '/studio/api-keys', { name: 'operator', role: 'operator' })).status, 201);
    assert.equal((await call(app.app, owner, 'POST', '/studio/api-keys', { name: 'invalid', role: 'superuser' })).status, 400);
    const issued = createApiKey(app.db, 'tenant_demo', 'temporary operator', 'operator');
    const foreign = createApiKey(app.db, 'tenant_other', 'foreign operator', 'operator');
    assert.equal((await call(app.app, issued.token, 'GET', '/studio/me')).status, 200);
    assert.equal((await call(app.app, TOKENS.developer, 'GET', '/studio/api-keys')).status, 403);
    assert.equal((await call(app.app, operator, 'POST', `/studio/api-keys/${issued.id}/revoke`)).status, 403);
    assert.equal((await call(app.app, owner, 'POST', `/studio/api-keys/${foreign.id}/revoke`)).status, 404);
    const own = (await call(app.app, owner, 'GET', '/studio/api-keys'));
    assert.equal(own.status, 200);
    assert.ok(!JSON.stringify(own.json).includes('token_hash'));
    assert.ok(!JSON.stringify(own.json).includes(issued.token));
    const revoked = await call(app.app, owner, 'POST', `/studio/api-keys/${issued.id}/revoke`);
    assert.equal(revoked.status, 200);
    assert.equal((await call(app.app, issued.token, 'GET', '/studio/me')).status, 401);
    assert.equal((await call(app.app, owner, 'POST', `/studio/api-keys/${issued.id}/revoke`)).status, 200);
    assert.equal((app.db.prepare('SELECT count(*) as n FROM key_audit WHERE key_id=?').get(issued.id) as {n: number}).n, 1);
    const ownerId = (app.db.prepare("SELECT id FROM api_keys WHERE name='owner'").get() as {id: string}).id;
    assert.equal((await call(app.app, owner, 'POST', `/studio/api-keys/${ownerId}/revoke`)).status, 409);
    assert.equal((await call(app.app, TOKENS.developer, 'GET', '/studio/me')).json.role, 'developer');
  } finally { await app.shutdown(); app.db.close(); }
});

test('existing API keys migrate without changing identity or privilege', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixie-roles-'));
  const path = join(dir, 'old.sqlite');
  try {
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE tenants (id TEXT PRIMARY KEY,name TEXT NOT NULL);
      INSERT INTO tenants VALUES ('tenant','Tenant');
      CREATE TABLE api_keys (id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id),name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,role TEXT NOT NULL CHECK (role IN ('developer','client')),created_at TEXT NOT NULL);
      INSERT INTO api_keys VALUES ('original','tenant','Developer','hash','developer','2026-01-01');`);
    legacy.close();
    const upgraded = openDatabase(path);
    assert.deepEqual({ ...upgraded.prepare('SELECT id,token_hash,role FROM api_keys').get() }, { id: 'original', token_hash: 'hash', role: 'developer' });
    createApiKey(upgraded, 'tenant', 'Operator', 'operator');
    assert.equal(upgraded.prepare('PRAGMA foreign_key_check').all().length, 0);
    upgraded.close();
    const reopened = openDatabase(path);
    assert.equal((reopened.prepare('SELECT count(*) as n FROM api_keys').get() as {n: number}).n, 2);
    reopened.close();
  } finally { rmSync(dir, {recursive: true,force: true}); }
});
