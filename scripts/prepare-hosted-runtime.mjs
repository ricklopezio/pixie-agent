import {existsSync,mkdirSync,chmodSync,openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openDatabase} from '../apps/api/dist/db.js';
import {AccountSecrets} from '../apps/api/dist/account-secrets.js';

/** Must run before the only runtime process starts, with the previous runtime stopped. */
export function prepareHostedRuntime(env=process.env) {
  if(env.PIXIE_HOSTED!=='1') return {migrated:0};
  const key=env.PIXIE_SECRET_ENCRYPTION_KEY;
  if(!key || !/^[a-f0-9]{64}$/i.test(key)) throw new Error('Hosted runtime requires a 64-character hexadecimal encryption key');
  const dir=resolve(env.GATEWAY_DATA_DIR??'artifacts/gateway');
  const path=join(dir,'gateway.sqlite');
  if(!existsSync(path)) return {migrated:0};
  let backupPath;
  const source=new DatabaseSync(path,{readOnly:true});
  try {
    if(!source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_secrets'").get()) return {migrated:0};
    const plaintext=source.prepare("SELECT count(*) AS count FROM account_secrets WHERE value NOT LIKE 'pixie:secret:v1:%'").get().count;
    if(!plaintext) {
      const secrets=new AccountSecrets(source,key,true);
      for(const account of source.prepare('SELECT DISTINCT a.id,a.tenant_id FROM accounts a JOIN account_secrets s ON s.account_id=a.id').all()) {
        secrets.load(account.tenant_id,account.id);
      }
      return {migrated:0};
    }
    if(env.PIXIE_MIGRATE_ACCOUNT_SECRETS!=='1') throw new Error('Legacy secrets require an explicit offline migration before runtime startup');
    const backups=join(dir,'upgrade-backups');mkdirSync(backups,{recursive:true,mode:0o700});chmodSync(backups,0o700);
    backupPath=join(backups,`before-secret-encryption-${randomUUID()}.sqlite`);
    closeSync(openSync(backupPath,'wx',0o600));
    source.prepare('VACUUM INTO ?').run(backupPath);
    const backup=new DatabaseSync(backupPath,{readOnly:true});
    try {
      if(backup.prepare('PRAGMA integrity_check').get().integrity_check!=='ok') throw new Error('Backup integrity check failed');
    } finally {backup.close();}
  } finally {source.close();}
  const db=openDatabase(path);
  try {
    db.exec('PRAGMA secure_delete=ON');
    const migrated=new AccountSecrets(db,key,true).encryptLegacy();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
    return {migrated,backupPath};
  } finally {db.close();}
}
