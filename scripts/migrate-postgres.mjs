import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Pool } from 'pg';

const migrationsDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../deploy/postgres');

/** One connection owns the advisory lock; schema changes and ledger entry commit together. */
export async function loadMigrations(directory = migrationsDirectory) {
  const files = (await readdir(directory)).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name)).sort();
  if (!files.length) throw new Error('No execution migrations found');
  return Promise.all(files.map(async name => {
    const source = await readFile(resolve(directory, name), 'utf8');
    // Repository migrations have a transaction wrapper for direct psql usage.
    // Own that transaction here so the checksum ledger commits with the DDL.
    const start = /^(?:\s*--[^\n]*\n)*\s*BEGIN;\s*/i.exec(source);
    const end = /\s*COMMIT;(?:\s*--[^\n]*(?:\n|$))*\s*$/i.exec(source);
    if (!start || !end || end.index < start[0].length) throw new Error(`Unsupported transaction wrapper: ${name}`);
    const body = source.slice(start[0].length, end.index);
    if (/\b(?:BEGIN|COMMIT|ROLLBACK)\s*;/i.test(body)) {
      // PL/pgSQL BEGIN blocks do not have a semicolon immediately after BEGIN.
      throw new Error(`Unsupported transaction wrapper: ${name}`);
    }
    return { name, body, checksum: createHash('sha256').update(source).digest('hex') };
  }));
}

export async function migratePostgres(pool, directory = migrationsDirectory) {
  const migrations = await loadMigrations(directory);
  const client = await pool.connect();
  let locked = false;
  const applied = [];
  try {
    await client.query("SET lock_timeout='10s'");
    await client.query('SELECT pg_advisory_lock(1768978808,1)');
    locked = true;
    await client.query(`CREATE SCHEMA IF NOT EXISTS pixie_execution;
      REVOKE ALL ON SCHEMA pixie_execution FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS pixie_execution.schema_migrations (
        name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp());
      REVOKE ALL ON pixie_execution.schema_migrations FROM PUBLIC;`);
    const previous = await client.query('SELECT name,checksum FROM pixie_execution.schema_migrations ORDER BY name');
    for (const row of previous.rows) {
      const migration = migrations.find(item => item.name === row.name);
      if (!migration || row.checksum !== migration.checksum) throw new Error(`Applied migration differs from checkout: ${row.name}`);
    }
    const last = previous.rows.at(-1)?.name;
    for (const migration of migrations) {
      if (previous.rows.some(row => row.name === migration.name)) continue;
      if (last && migration.name < last) throw new Error(`Out-of-order migration: ${migration.name}`);
      await client.query('BEGIN');
      try {
        await client.query(migration.body);
        await client.query('INSERT INTO pixie_execution.schema_migrations(name,checksum) VALUES ($1,$2)', [migration.name, migration.checksum]);
        await client.query('COMMIT');
        applied.push(migration.name);
      } catch (error) { await client.query('ROLLBACK'); throw error; }
    }
    return applied;
  } finally {
    try { if (locked) await client.query('SELECT pg_advisory_unlock(1768978808,1)'); }
    finally { client.release(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.env.PIXIE_DATABASE_URL) throw new Error('Set server-only PIXIE_DATABASE_URL using the deployment migration role');
  const pool = new Pool({ connectionString: process.env.PIXIE_DATABASE_URL, max: 1 });
  try {
    const applied = await migratePostgres(pool);
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Execution schema is current');
  } catch (error) {
    // Database errors can contain connection details or SQL values; keep CLI output bounded.
    console.error(`Migration failed (${error.code ?? 'validation'}). Check migration history and deployment logs; no credentials printed.`);
    process.exitCode = 1;
  } finally { await pool.end(); }
}
