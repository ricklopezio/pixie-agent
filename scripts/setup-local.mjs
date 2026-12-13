import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { parse } from 'dotenv';
const root = resolve(import.meta.dirname, '..');
const path = resolve(root, '.env');
let content = existsSync(path) ? readFileSync(path, 'utf8') : readFileSync(resolve(root, '.env.example'), 'utf8');
const env = parse(content);
const changes = {};
for (const key of ['GATEWAY_OWNER_TOKEN','GATEWAY_DEV_TOKEN','GATEWAY_CLIENT_TOKEN','GATEWAY_OTHER_CLIENT_TOKEN']) {
  if (!env[key] || env[key].includes('token-local')) changes[key] = randomBytes(32).toString('hex');
}
if (!env.PIXIE_SECRET_ENCRYPTION_KEY) changes.PIXIE_SECRET_ENCRYPTION_KEY = randomBytes(32).toString('hex');
for (const [key, value] of Object.entries(changes)) {
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  content = pattern.test(content) ? content.replace(pattern, `${key}=${value}`) : `${content}\n${key}=${value}\n`;
}
writeFileSync(path, content, {mode: 0o600}); chmodSync(path, 0o600);
console.log('Private .env is ready. Existing provider credentials were preserved; installation keys were generated only where missing or local defaults.');
console.log('Use GATEWAY_OWNER_TOKEN from that file to sign in to Studio. No credentials were printed.');
