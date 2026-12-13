import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
// Shell > customer project's .env > framework checkout .env. Never copy secrets.
export function loadEnvironment(cwd = process.cwd(), root = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  config({ path: resolve(cwd, '.env'), quiet: true });
  process.env.TYPESAFE_API_KEY ||= process.env.JEV_API_KEY;
  if (cwd !== root) config({ path: resolve(root, '.env'), quiet: true });
  process.env.TYPESAFE_API_KEY ||= process.env.JEV_API_KEY;
}
loadEnvironment();
