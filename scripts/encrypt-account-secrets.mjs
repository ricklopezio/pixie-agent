import { existsSync } from 'node:fs';
import { openDatabase } from '../apps/api/dist/db.js';
import { AccountSecrets } from '../apps/api/dist/account-secrets.js';

if (!process.argv.includes('--offline') || !process.env.PIXIE_SQLITE_PATH || !process.env.PIXIE_SECRET_ENCRYPTION_KEY) {
  throw new Error('Stop the runtime and back up its database. Supply --offline, PIXIE_SQLITE_PATH, and PIXIE_SECRET_ENCRYPTION_KEY.');
}
if (!existsSync(process.env.PIXIE_SQLITE_PATH)) throw new Error('Existing SQLite database required');
const db = openDatabase(process.env.PIXIE_SQLITE_PATH);
try {
  db.exec('PRAGMA secure_delete=ON');
  const count = new AccountSecrets(db,process.env.PIXIE_SECRET_ENCRYPTION_KEY,true).encryptLegacy();
  // Retire old plaintext pages/WAL in this offline database. Existing backups
  // and filesystem snapshots remain the operator's retention responsibility.
  db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
  console.log(`Encrypted ${count} legacy account secret entries. Restart with the same encryption key.`);
} catch {
  console.error('Secret migration failed. Keep runtime stopped and inspect the backup/configuration; no secret values printed.');
  process.exitCode=1;
} finally {db.close();}
