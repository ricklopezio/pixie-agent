import './load-env.mjs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
const publicUrl = process.env.PIXIE_LOCAL_PUBLIC_URL ?? 'http://127.0.0.1:4180';
const child = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/main.ts'], {
  cwd: resolve(import.meta.dirname, '..'), stdio: 'inherit', env: { ...process.env,
    PIXIE_HOSTED: '0', PIXIE_EXECUTION_STORE: 'sqlite', GATEWAY_ENGINE: 'scripted',
    GATEWAY_HOST: '127.0.0.1', GATEWAY_PORT: '4180', PORT: '4180', GATEWAY_LOG: '0',
    GATEWAY_DATA_DIR: resolve(import.meta.dirname, '../.pixie/local'),
    GATEWAY_PUBLIC_URL: publicUrl, GATEWAY_STUDIO_URL: publicUrl,
    PLAID_PROVIDER: process.env.PLAID_SANDBOX_ACCESS_TOKEN ? 'sandbox' : 'mock'
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', code => process.exit(code ?? 1));
