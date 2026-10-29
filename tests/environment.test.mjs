import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
test('environment loader prefers customer config, preserves shell, supports JEV alias', () => {
 const dir=mkdtempSync(join(tmpdir(),'pixie-env-'));
 try {
  writeFileSync(join(dir,'.env'),'JEV_API_KEY=fixture-only\nGATEWAY_PORT=9991\n');
  const script=`import {loadEnvironment} from ${JSON.stringify(pathToFileURL(resolve('scripts/load-env.mjs')).href)}; loadEnvironment(); console.log(JSON.stringify({key:process.env.TYPESAFE_API_KEY,port:process.env.GATEWAY_PORT}));`;
  const r=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:dir,env:{PATH:process.env.PATH,GATEWAY_PORT:'9992'},encoding:'utf8'});
  assert.equal(r.status,0,r.stderr); assert.deepEqual(JSON.parse(r.stdout),{key:'fixture-only',port:'9992'});
 } finally {rmSync(dir,{recursive:true,force:true});}
});
