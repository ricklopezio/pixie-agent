import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdtemp, appendFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { migratePostgres } from '../../scripts/migrate-postgres.mjs';

test('migration lock, checksum validation, and transactional rollback', { skip: !process.env.PIXIE_TEST_DATABASE_URL }, async () => {
  const url = new URL(process.env.PIXIE_TEST_DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  assert.equal(url.pathname,'/pixie_test');
  const pool = new Pool({connectionString:url.toString(),max:2});
  const dir = await mkdtemp(join(tmpdir(),'pixie-migration-'));
  try {
    const concurrent = await Promise.all([migratePostgres(pool),migratePostgres(pool)]);
    assert.equal(concurrent.filter(result => result.length).length <= 1,true);
    assert.deepEqual(await migratePostgres(pool),[]);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pixie_execution.schema_migrations')).rows[0].n,6);
    await cp(new URL('../../deploy/postgres/',import.meta.url),dir,{recursive:true});
    await appendFile(join(dir,'001_execution.sql'),'\n-- drift fixture\n');
    await assert.rejects(migratePostgres(pool,dir),/Applied migration differs/);
    await cp(new URL('../../deploy/postgres/001_execution.sql',import.meta.url),join(dir,'001_execution.sql'));
    await writeFile(join(dir,'999_failure.sql'),`BEGIN;
      CREATE TABLE pixie_execution.rollback_fixture (id int);
      SELECT 1/0;
      COMMIT;`);
    await assert.rejects(migratePostgres(pool,dir),{code:'22012'});
    assert.equal((await pool.query("SELECT to_regclass('pixie_execution.rollback_fixture') AS table")).rows[0].table,null);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM pixie_execution.schema_migrations WHERE name='999_failure.sql'")).rows[0].n,0);
    assert.deepEqual(await migratePostgres(pool),[], 'failed migration releases its lock and transaction');
  } finally { await pool.end(); await rm(dir,{recursive:true,force:true}); }
});
