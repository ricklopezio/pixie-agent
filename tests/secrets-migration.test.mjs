import {test} from 'node:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {openDatabase} from '../apps/api/dist/db.js';
import {bootstrap} from '../apps/api/dist/app.js';
import {AccountSecrets} from '../apps/api/dist/account-secrets.js';

test('offline secret migration encrypts persisted data and compacts plaintext fixture pages', () => {
  const dir=mkdtempSync(join(tmpdir(),'pixie-secret-migrate-'));
  const path=join(dir,'gateway.sqlite');
  try {
    const db=openDatabase(path);
    bootstrap(db,{developer:'fixture-dev',client:'fixture-client',otherTenantClient:'fixture-other'},'http://127.0.0.1');
    new AccountSecrets(db).store('tenant_demo','acct_demo',{password:'offline-fixture-secret-94835'});
    db.close();
    const env={PATH:process.env.PATH,PIXIE_SQLITE_PATH:path,PIXIE_SECRET_ENCRYPTION_KEY:'ab'.repeat(32)};
    const output=execFileSync(process.execPath,['scripts/encrypt-account-secrets.mjs','--offline'],{env,encoding:'utf8'});
    assert.ok(!output.includes('offline-fixture-secret-94835'));
    assert.ok(!readFileSync(path).includes(Buffer.from('offline-fixture-secret-94835')));
    const repeated=execFileSync(process.execPath,['scripts/encrypt-account-secrets.mjs','--offline'],{env,encoding:'utf8'});
    assert.match(repeated,/Encrypted 0 legacy/);
    const reopened=openDatabase(path);
    try { assert.equal(new AccountSecrets(reopened,env.PIXIE_SECRET_ENCRYPTION_KEY).load('tenant_demo','acct_demo').password,'offline-fixture-secret-94835'); }
    finally {reopened.close();}
  } finally {rmSync(dir,{recursive:true,force:true});}
});
