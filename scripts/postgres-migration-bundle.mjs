import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadMigrations } from './migrate-postgres.mjs';

// For a linked Supabase Management API session without exposing a database password.
// The entire bundle is one transaction, including DDL and checksum ledger updates.
export async function migrationBundle() {
  const migrations = await loadMigrations();
  const literal = value => `'${value.replaceAll("'", "''")}'`;
  const expected = JSON.stringify(migrations.map(({name,checksum}) => ({name,checksum})));
  const checks = `DO $guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pixie_execution.schema_migrations applied
    LEFT JOIN jsonb_to_recordset(${literal(expected)}::jsonb) AS expected(name text, checksum text) USING (name)
    WHERE expected.name IS NULL OR expected.checksum <> applied.checksum
  ) THEN RAISE EXCEPTION 'Applied execution migration differs from checkout'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(${literal(expected)}::jsonb) AS expected(name text, checksum text)
    WHERE NOT EXISTS (SELECT 1 FROM pixie_execution.schema_migrations applied WHERE applied.name=expected.name)
      AND expected.name < (SELECT max(name) FROM pixie_execution.schema_migrations)
  ) THEN RAISE EXCEPTION 'Out-of-order execution migration'; END IF;
END $guard$;`;
  return `BEGIN;
SET LOCAL lock_timeout='10s';
SELECT pg_advisory_xact_lock(1768978808,1);
CREATE SCHEMA IF NOT EXISTS pixie_execution;
REVOKE ALL ON SCHEMA pixie_execution FROM PUBLIC;
CREATE TABLE IF NOT EXISTS pixie_execution.schema_migrations (
  name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp());
REVOKE ALL ON pixie_execution.schema_migrations FROM PUBLIC;
${checks}
${migrations.map(({name,checksum,body}) => `DO $apply$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pixie_execution.schema_migrations WHERE name=${literal(name)}) THEN
    EXECUTE ${literal(body)};
    INSERT INTO pixie_execution.schema_migrations(name,checksum) VALUES (${literal(name)},${literal(checksum)});
  END IF;
END $apply$;`).join('\n')}
COMMIT;
`;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.stdout.write(await migrationBundle());
}
