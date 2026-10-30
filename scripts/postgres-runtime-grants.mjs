import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Existing dedicated role only; no password, role creation, or ownership transfer. */
export function runtimeGrants(role) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(role ?? '')) throw new Error('Supply a lowercase PostgreSQL role identifier');
  return `BEGIN;
DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${role}' AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls)
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='${role}'))
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='pixie_execution' AND nspowner=(SELECT oid FROM pg_roles WHERE rolname='${role}'))
  THEN RAISE EXCEPTION 'Use an existing dedicated non-privileged runtime role'; END IF;
END $check$;
REVOKE ALL ON SCHEMA pixie_execution FROM "${role}";
REVOKE ALL ON ALL TABLES IN SCHEMA pixie_execution FROM "${role}";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA pixie_execution FROM "${role}";
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pixie_execution FROM "${role}";
GRANT USAGE ON SCHEMA pixie_execution TO "${role}";
GRANT SELECT, INSERT, UPDATE ON pixie_execution.accounts, pixie_execution.jobs TO "${role}";
GRANT SELECT, INSERT ON pixie_execution.events, pixie_execution.reconciliations TO "${role}";
GRANT USAGE ON SEQUENCE pixie_execution.events_id_seq TO "${role}";
GRANT EXECUTE ON FUNCTION
  pixie_execution.submit(jsonb), pixie_execution.claim(text,integer),
  pixie_execution.heartbeat(uuid,uuid,integer), pixie_execution.recover_expired(),
  pixie_execution.begin_verification(uuid,uuid), pixie_execution.finish(uuid,uuid,text,jsonb,jsonb),
  pixie_execution.append_event(uuid,uuid,jsonb), pixie_execution.resume_read(text,uuid),
  pixie_execution.cancel(text,uuid), pixie_execution.reconcile(text,uuid,text,text,text,text)
TO "${role}";
COMMIT;
`;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.stdout.write(runtimeGrants(process.argv[2]));
}
