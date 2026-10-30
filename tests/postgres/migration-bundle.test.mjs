import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {Pool} from 'pg';
import {migrationBundle} from '../../scripts/postgres-migration-bundle.mjs';
import {migratePostgres} from '../../scripts/migrate-postgres.mjs';

test('Supabase migration bundle is atomic, repeatable, and rejects checksum drift', {skip:!process.env.PIXIE_TEST_DATABASE_URL}, async()=>{
 const url=new URL(process.env.PIXIE_TEST_DATABASE_URL);
 assert.ok(['localhost','127.0.0.1'].includes(url.hostname) && url.pathname==='/pixie_test');
 const admin=new Pool({connectionString:url.href});
 const name=`pixie_bundle_${randomBytes(8).toString('hex')}`;
 let pool;
 try {
  await admin.query(`CREATE DATABASE ${name}`);
  url.pathname=`/${name}`;pool=new Pool({connectionString:url.href,max:1});
  const bundle=await migrationBundle();
  // Inject a failure before commit; no partially installed schema survives.
  await assert.rejects(pool.query(bundle.replace('COMMIT;', 'SELECT 1/0; COMMIT;')));
  await pool.query('ROLLBACK');
  assert.equal((await pool.query("SELECT to_regnamespace('pixie_execution') AS schema")).rows[0].schema,null);
  await pool.query(bundle);
  await pool.query(bundle);
  assert.deepEqual(await migratePostgres(pool),[]);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM pixie_execution.schema_migrations')).rows[0].n,6);
  await pool.query("UPDATE pixie_execution.schema_migrations SET checksum='changed' WHERE name='001_execution.sql'");
  await assert.rejects(pool.query(bundle),/differs from checkout/);
  await pool.query('ROLLBACK');
 } finally {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.end();
 }
});
