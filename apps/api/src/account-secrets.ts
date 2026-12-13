import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const PREFIX = 'pixie:secret:v1:';
export class AccountSecrets {
  private readonly key?: Buffer;
  constructor(private readonly db: DatabaseSync, keyHex?: string, requireEncryption = false) {
    if (keyHex !== undefined && !/^[a-f0-9]{64}$/i.test(keyHex)) throw new Error('Secret encryption requires a 32-byte hexadecimal key');
    if (requireEncryption && !keyHex) throw new Error('Hosted execution requires PIXIE_SECRET_ENCRYPTION_KEY');
    this.key = keyHex ? Buffer.from(keyHex,'hex') : undefined;
  }
  get encryptionConfigured() { return Boolean(this.key); }
  private assertAccount(tenant: string, account: string) {
    if (!this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND tenant_id=?').get(account,tenant)) throw new Error('account unavailable');
  }
  private encode(tenant: string, account: string, ref: string, value: string) {
    if (!this.key) return value;
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',this.key,nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([tenant,account,ref])));
    const encrypted = Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
    return PREFIX+Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64');
  }
  private decode(tenant: string, account: string, ref: string, value: string) {
    if (!value.startsWith(PREFIX)) {
      if (this.key) throw new Error('Legacy plaintext secrets require explicit migration');
      return value;
    }
    try {
      if (!this.key) throw new Error('key unavailable');
      const packed = Buffer.from(value.slice(PREFIX.length),'base64');
      if (packed.length < 28) throw new Error('invalid envelope');
      const decipher = createDecipheriv('aes-256-gcm',this.key,packed.subarray(0,12));
      decipher.setAAD(Buffer.from(JSON.stringify([tenant,account,ref])));
      decipher.setAuthTag(packed.subarray(12,28));
      return Buffer.concat([decipher.update(packed.subarray(28)),decipher.final()]).toString('utf8');
    } catch { throw new Error('Stored secret cannot be authenticated'); }
  }
  store(tenant: string, account: string, values: Record<string,string>) {
    this.assertAccount(tenant,account);
    const entries = Object.entries(values);
    if (entries.some(([ref,value]) => !ref.trim() || typeof value !== 'string')) throw new Error('Secret names and string values are required');
    const encrypted = entries.map(([ref,value]) => [ref,this.encode(tenant,account,ref,value)]);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [ref,value] of encrypted) this.db.prepare('INSERT OR REPLACE INTO account_secrets(account_id,ref,value) VALUES (?,?,?)').run(account,ref!,value!);
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }
  load(tenant: string, account: string): Record<string,string> {
    this.assertAccount(tenant,account);
    const rows = this.db.prepare('SELECT ref,value FROM account_secrets WHERE account_id=?').all(account) as {ref:string;value:string}[];
    return Object.fromEntries(rows.map(row => [row.ref,this.decode(tenant,account,row.ref,row.value)]));
  }
  /** Service credentials are deliberately excluded from load(), which feeds browser workers. */
  storeService(tenant: string, account: string, namespace: string, value: string) {
    this.assertAccount(tenant, account);
    if (!this.key) throw new Error('Service secrets require encryption');
    this.db.exec('CREATE TABLE IF NOT EXISTS service_secrets(tenant_id TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),namespace TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant_id,account_id,namespace))');
    this.db.prepare('INSERT OR REPLACE INTO service_secrets VALUES (?,?,?,?)').run(tenant, account, namespace, this.encode(tenant, account, `service:${namespace}`, value));
  }
  loadService(tenant: string, account: string, namespace: string): string | undefined {
    this.assertAccount(tenant, account);
    if (!this.key) throw new Error('Service secrets require encryption');
    this.db.exec('CREATE TABLE IF NOT EXISTS service_secrets(tenant_id TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),namespace TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(tenant_id,account_id,namespace))');
    const row = this.db.prepare('SELECT value FROM service_secrets WHERE tenant_id=? AND account_id=? AND namespace=?').get(tenant, account, namespace) as { value: string } | undefined;
    return row ? this.decode(tenant, account, `service:${namespace}`, row.value) : undefined;
  }
  /** Explicit offline migration; caller stops runtime and backs up the database. */
  encryptLegacy(): number {
    if (!this.key) throw new Error('Encryption key required for migration');
    const rows = this.db.prepare('SELECT a.tenant_id,s.account_id,s.ref,s.value FROM account_secrets s JOIN accounts a ON a.id=s.account_id').all() as {tenant_id:string;account_id:string;ref:string;value:string}[];
    this.db.exec('BEGIN IMMEDIATE');
    let count=0;
    try {
      for (const row of rows) {
        if (row.value.startsWith(PREFIX)) { this.decode(row.tenant_id,row.account_id,row.ref,row.value); continue; }
        this.db.prepare('UPDATE account_secrets SET value=? WHERE account_id=? AND ref=?')
          .run(this.encode(row.tenant_id,row.account_id,row.ref,row.value),row.account_id,row.ref);
        count++;
      }
      this.db.exec('COMMIT'); return count;
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
