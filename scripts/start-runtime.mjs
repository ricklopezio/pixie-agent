import {prepareHostedRuntime} from './prepare-hosted-runtime.mjs';
try {
  const result=prepareHostedRuntime();
  if(result.backupPath) console.log(`Encrypted ${result.migrated} legacy secret entries. A restricted pre-upgrade backup is retained under the data directory.`);
} catch {
  console.error('Hosted startup preflight failed. Check encryption-key configuration and the offline migration procedure. Runtime was not started.');
  process.exit(1);
}
await import('../apps/api/dist/main.js');
