import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';

// Dedicated disposable database only. No host ports or production credentials.
const args = ['exec', '-i', 'pixie-postgres-acceptance', 'psql', '-X', '-qAt', '-U', 'postgres', '-d', 'pixie_test', '-v', 'ON_ERROR_STOP=1'];
const sql = (input) => execFileSync('docker', args, { input, encoding: 'utf8' }).trim();
assert.equal(sql('SELECT count(*) FROM pixie_execution.jobs;'), '0', 'use an empty acceptance database');
const tenant = `concurrency-${process.pid}`;
sql(`INSERT INTO pixie_execution.accounts VALUES ('${tenant}','a',false),('${tenant}','b',false);
  INSERT INTO pixie_execution.jobs (tenant_id,account_id,caller_id,automation_id,revision,request_hash,effect,input,definition,selection)
  SELECT '${tenant}',account,'caller','workflow',1,'hash','read','{}','{}','{}' FROM (VALUES ('a'),('a'),('b')) AS accounts(account);`);
const holder = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
const closed = once(holder, 'close');
let stderr = '';
holder.stderr.on('data', (data) => { stderr += data; });
try {
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`claim barrier timed out: ${stderr}`)), 10000);
    let output = '';
    holder.stdout.on('data', (data) => {
      output += data;
      if (output.includes('CLAIM_HELD')) { clearTimeout(timeout); resolve(output); }
    });
    holder.once('error', (error) => { clearTimeout(timeout); reject(error); });
  });
  holder.stdin.write("BEGIN; SELECT account_id FROM pixie_execution.claim('holder');\n\\echo CLAIM_HELD\n");
  assert.match(await ready, /^a\s/m);
  // Separate connection must skip the uncommitted account lock and progress on b.
  assert.equal(sql("SELECT account_id FROM pixie_execution.claim('other');"), 'b');
  assert.equal(sql("SELECT count(*) FROM pixie_execution.claim('third');"), '0');
  holder.stdin.end('COMMIT;\n');
  assert.equal((await closed)[0], 0, stderr);
  assert.equal(sql("SELECT count(*) FROM pixie_execution.claim('after-commit');"), '0');
  assert.equal(sql("SELECT count(*) FROM pixie_execution.jobs WHERE state='running';"), '2');
  console.log('PASS: separate connections serialize each account while allowing other accounts to progress');
} finally {
  if (holder.exitCode === null) { holder.stdin.end('ROLLBACK;\n'); await closed; }
  sql(`DELETE FROM pixie_execution.jobs WHERE tenant_id='${tenant}'; DELETE FROM pixie_execution.accounts WHERE tenant_id='${tenant}';`);
}
