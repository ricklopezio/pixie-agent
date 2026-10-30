import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../apps/api/dist/db.js';
import {bootstrap} from '../apps/api/dist/app.js';
import {AccountSecrets} from '../apps/api/dist/account-secrets.js';
import {prepareHostedRuntime} from '../scripts/prepare-hosted-runtime.mjs';
test('hosted startup requires explicit migration and preserves a verified restricted backup',()=>{
 const dir=mkdtempSync(join(tmpdir(),'pixie-hosted-start-'));
 const path=join(dir,'gateway.sqlite');
 const env={PIXIE_HOSTED:'1',GATEWAY_DATA_DIR:dir,PIXIE_SECRET_ENCRYPTION_KEY:'ab'.repeat(32)};
 try {
  const db=openDatabase(path);bootstrap(db,{developer:'fixture',client:'fixture-c',otherTenantClient:'fixture-o'},'http://localhost');
  new AccountSecrets(db).store('tenant_demo','acct_demo',{password:'hosted-startup-fixture-secret'});db.close();
  assert.throws(()=>prepareHostedRuntime(env),/explicit offline migration/);
  const original=readFileSync(path);
  assert.throws(()=>prepareHostedRuntime({...env,PIXIE_SECRET_ENCRYPTION_KEY:'invalid'}),/encryption key/);
  assert.deepEqual(readFileSync(path),original);
  const result=prepareHostedRuntime({...env,PIXIE_MIGRATE_ACCOUNT_SECRETS:'1'});
  assert.equal(result.migrated,1);assert.equal(statSync(result.backupPath).mode & 0o777,0o600);
  const backup=openDatabase(result.backupPath);
  assert.equal(new AccountSecrets(backup).load('tenant_demo','acct_demo').password,'hosted-startup-fixture-secret');backup.close();
  const current=openDatabase(path);
  assert.equal(new AccountSecrets(current,env.PIXIE_SECRET_ENCRYPTION_KEY).load('tenant_demo','acct_demo').password,'hosted-startup-fixture-secret');current.close();
  assert.ok(!readFileSync(path).includes(Buffer.from('hosted-startup-fixture-secret')));
  assert.deepEqual(prepareHostedRuntime(env),{migrated:0});
  assert.throws(()=>prepareHostedRuntime({...env,PIXIE_SECRET_ENCRYPTION_KEY:'cd'.repeat(32)}),/authenticated/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
