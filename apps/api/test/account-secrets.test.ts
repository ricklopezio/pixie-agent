import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccountSecrets } from '../src/account-secrets.js';
import { testApp, call, TOKENS, publishEligibility } from './helpers.js';

const key = 'ab'.repeat(32);
test('account secrets are encrypted, tenant-bound, tamper-evident, and never readable without the key', async () => {
  const app = await testApp();
  try {
    const secrets = new AccountSecrets(app.db,key,true);
    secrets.store('tenant_demo','acct_demo',{password:'fixture-private-password'});
    const stored = (app.db.prepare('SELECT value FROM account_secrets').get() as {value:string}).value;
    assert.ok(!stored.includes('fixture-private-password'));
    assert.deepEqual(secrets.load('tenant_demo','acct_demo'),{password:'fixture-private-password'});
    assert.throws(()=>secrets.load('tenant_other','acct_demo'),/unavailable/);
    assert.throws(()=>new AccountSecrets(app.db).load('tenant_demo','acct_demo'),/authenticated/);
    assert.throws(()=>new AccountSecrets(app.db,'cd'.repeat(32)).load('tenant_demo','acct_demo'),/authenticated/);
    app.db.prepare('INSERT INTO account_secrets VALUES (?,?,?)').run('acct_other','password',stored);
    assert.throws(()=>secrets.load('tenant_other','acct_other'),/authenticated/);
    app.db.prepare('UPDATE account_secrets SET ref=? WHERE account_id=?').run('changed','acct_demo');
    assert.throws(()=>secrets.load('tenant_demo','acct_demo'),/authenticated/);
    assert.throws(()=>new AccountSecrets(app.db,undefined,true),/requires/);
    assert.throws(()=>new AccountSecrets(app.db,'invalid'),/32-byte/);
  } finally {await app.shutdown();app.db.close();}
});

test('legacy migration is explicit, atomic, and idempotent', async () => {
  const app = await testApp();
  try {
    new AccountSecrets(app.db).store('tenant_demo','acct_demo',{password:'fixture-legacy'});
    const encrypted = new AccountSecrets(app.db,key);
    assert.throws(()=>encrypted.load('tenant_demo','acct_demo'),/explicit migration/);
    app.db.prepare('INSERT INTO account_secrets VALUES (?,?,?)').run('acct_other','bad','pixie:secret:v1:bad');
    assert.throws(()=>encrypted.encryptLegacy(),/authenticated/);
    assert.equal((app.db.prepare('SELECT value FROM account_secrets WHERE account_id=?').get('acct_demo') as {value:string}).value,'fixture-legacy');
    app.db.prepare('DELETE FROM account_secrets WHERE account_id=?').run('acct_other');
    assert.equal(encrypted.encryptLegacy(),1);
    assert.equal(encrypted.encryptLegacy(),0);
    assert.deepEqual(encrypted.load('tenant_demo','acct_demo'),{password:'fixture-legacy'});
  } finally {await app.shutdown();app.db.close();}
});

test('Studio and worker share encrypted storage without returning plaintext', async () => {
  const app = await testApp({}, { secretEncryptionKey: key });
  try {
    const response = await call(app.app,TOKENS.developer,'PUT','/studio/accounts/acct_demo/secrets',{password:'fixture-worker-secret'});
    assert.equal(response.status,200);
    assert.ok(!JSON.stringify(response.json).includes('fixture-worker-secret'));
    assert.ok(!(app.db.prepare('SELECT value FROM account_secrets').get() as {value:string}).value.includes('fixture-worker-secret'));
    assert.deepEqual(new AccountSecrets(app.db,key).load('tenant_demo','acct_demo'),{password:'fixture-worker-secret'});
    const published = await publishEligibility(app.app,app.runs);
    assert.equal(app.runner.commands.at(-1)?.secrets.password,'fixture-worker-secret');
    const commands = app.runner.commands.length;
    app.db.prepare('UPDATE account_secrets SET value=? WHERE account_id=?').run('pixie:secret:v1:broken','acct_demo');
    const started = await call(app.app,TOKENS.client,'POST',`/v1/automations/${published.id}/runs`,{
      revision:1,accountId:'acct_demo',input:{memberId:'DEMO-1001'}
    });
    await app.runs.waitForTerminal(started.json.id!);
    assert.equal(app.runs.get(started.json.id!)?.state,'failed');
    assert.equal(app.runner.commands.length,commands,'no worker starts with unauthenticated secrets');
  } finally {await app.shutdown();app.db.close();}
});
