// Render native build entry point. No credentials are embedded in the command.
import { createHash } from 'node:crypto';
import { writeFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const env = process.env;
for (const name of ['SUPABASE_URL','SUPABASE_SECRET_KEY','PIXIE_RELEASE_OBJECT','PIXIE_RELEASE_SHA256']) {
  if (!env[name]) throw new Error(`Missing ${name}`);
}
const response = await fetch(`${env.SUPABASE_URL}/storage/v1/object/authenticated/pixie-personal-releases/${env.PIXIE_RELEASE_OBJECT}`, { headers: { apikey: env.SUPABASE_SECRET_KEY } });
if (!response.ok) throw new Error(`Private release download failed: ${response.status}`);
const bytes = Buffer.from(await response.arrayBuffer());
if (createHash('sha256').update(bytes).digest('hex') !== env.PIXIE_RELEASE_SHA256) throw new Error('Release checksum mismatch');
writeFileSync('/tmp/pixie-release.tar.gz', bytes);
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command} failed`);
}
run('tar', ['-xzf', '/tmp/pixie-release.tar.gz']);
run('npm', ['ci', '--include=dev']);
run('npm', ['run', 'build']);
const runtime = `${process.cwd()}/.runtime`;
run('sh', ['-c', 'curl -LsSf https://astral.sh/uv/0.9.7/install.sh | sh'], { env: { ...env, UV_INSTALL_DIR: `${runtime}/bin`, UV_NO_MODIFY_PATH: '1' } });
const pythonEnv = { ...env, UV_PYTHON_INSTALL_DIR: `${runtime}/python`, UV_PYTHON: '3.12', UV_PYTHON_DOWNLOADS: 'automatic' };
run(`${runtime}/bin/uv`, ['python', 'install', '3.12'], { env: pythonEnv });
const pythonDir = readdirSync(`${runtime}/python`).find(name => name.startsWith('cpython-3.12') && name.includes('linux'));
if (!pythonDir) throw new Error('Managed Python installation was not found');
const pythonBin = `${runtime}/python/${pythonDir}/bin`;
pythonEnv.UV_PYTHON = `${pythonBin}/python3.12`;
pythonEnv.PATH = `${runtime}/bin:${pythonBin}:${env.PATH}`;
delete pythonEnv.VIRTUAL_ENV;
run(`${runtime}/bin/uv`, ['sync', '--frozen', '--no-dev', '--python', pythonEnv.UV_PYTHON], { cwd: 'workers/jev', env: pythonEnv });
