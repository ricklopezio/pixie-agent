-- Private execution store. Run as the deployment owner; do not expose this schema
-- through PostgREST. Worker credentials need explicit grants at deployment time.
BEGIN;
CREATE SCHEMA IF NOT EXISTS pixie_execution;
REVOKE ALL ON SCHEMA pixie_execution FROM PUBLIC;
CREATE TABLE IF NOT EXISTS pixie_execution.accounts (
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  recovery_required boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, account_id)
);
CREATE TABLE IF NOT EXISTS pixie_execution.jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  account_id text NOT NULL,
  caller_id text NOT NULL,
  automation_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  idempotency_key text,
  request_hash text NOT NULL,
  effect text NOT NULL CHECK (effect IN ('read', 'write')),
  input jsonb NOT NULL,
  definition jsonb NOT NULL,
  selection jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN
    ('queued','running','verifying','completed','needs_review','awaiting_auth','failed','cancelled')),
  worker_id text,
  lease_token uuid,
  lease_until timestamptz,
  result jsonb,
  failure jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  FOREIGN KEY (tenant_id, account_id) REFERENCES pixie_execution.accounts
);
ALTER TABLE pixie_execution.jobs ADD COLUMN IF NOT EXISTS operation_version_id text;
ALTER TABLE pixie_execution.jobs ADD COLUMN IF NOT EXISTS adapter_revision_id text;
ALTER TABLE pixie_execution.jobs ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE pixie_execution.jobs ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS jobs_request_identity ON pixie_execution.jobs
  (tenant_id, caller_id, account_id, automation_id, revision, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS jobs_one_controller ON pixie_execution.jobs (tenant_id, account_id)
  WHERE state IN ('running','verifying');
CREATE INDEX IF NOT EXISTS jobs_queue ON pixie_execution.jobs (tenant_id, account_id, created_at, id) WHERE state = 'queued';

CREATE OR REPLACE FUNCTION pixie_execution.claim(p_worker text, p_seconds integer DEFAULT 60)
RETURNS SETOF pixie_execution.jobs LANGUAGE plpgsql AS $$
DECLARE a record; claimed pixie_execution.jobs;
BEGIN
  IF p_worker IS NULL OR btrim(p_worker) = '' OR p_seconds IS NULL OR p_seconds < 1 OR p_seconds > 300 THEN
    RAISE EXCEPTION 'worker and lease duration of 1-300 seconds required';
  END IF;
  -- Lock the account, not just a queued row: separate workers cannot claim two
  -- operations controlling the same authenticated browser.
  FOR a IN SELECT * FROM pixie_execution.accounts WHERE NOT recovery_required ORDER BY tenant_id, account_id LOOP
    PERFORM 1 FROM pixie_execution.accounts locked
      WHERE locked.tenant_id=a.tenant_id AND locked.account_id=a.account_id AND NOT locked.recovery_required
      FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF EXISTS (SELECT 1 FROM pixie_execution.jobs j WHERE j.tenant_id=a.tenant_id AND j.account_id=a.account_id AND j.state IN ('running','verifying')) THEN CONTINUE; END IF;
    UPDATE pixie_execution.jobs SET state='running', started_at=clock_timestamp(), worker_id=p_worker,
      lease_token=gen_random_uuid(), lease_until=clock_timestamp()+make_interval(secs=>p_seconds)
      WHERE id=(SELECT j.id FROM pixie_execution.jobs j WHERE j.tenant_id=a.tenant_id AND j.account_id=a.account_id AND j.state='queued' ORDER BY created_at,id LIMIT 1)
      RETURNING * INTO claimed;
    IF FOUND THEN RETURN NEXT claimed; RETURN; END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION pixie_execution.heartbeat(p_id uuid, p_token uuid, p_seconds integer DEFAULT 60)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF p_seconds IS NULL OR p_seconds < 1 OR p_seconds > 300 THEN RAISE EXCEPTION 'lease duration of 1-300 seconds required'; END IF;
  UPDATE pixie_execution.jobs SET lease_until=clock_timestamp()+make_interval(secs=>p_seconds)
    WHERE id=p_id AND lease_token=p_token AND lease_until>clock_timestamp() AND state IN ('running','verifying');
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION pixie_execution.recover_expired()
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  -- Never silently re-execute an expired write. Fencing rejects late database
  -- updates but cannot undo an external browser action already in progress.
  WITH expired AS (UPDATE pixie_execution.jobs SET state=CASE WHEN effect='write' THEN 'needs_review' ELSE 'failed' END,
    failure=jsonb_build_object('reason','worker lease expired','outcome',CASE WHEN effect='write' THEN 'unknown' ELSE 'interrupted' END),
    finished_at=clock_timestamp(), lease_token=NULL, lease_until=NULL
    WHERE state IN ('running','verifying') AND lease_until<=clock_timestamp()
    RETURNING tenant_id, account_id), held AS (
      UPDATE pixie_execution.accounts a SET recovery_required=true FROM expired e
      WHERE a.tenant_id=e.tenant_id AND a.account_id=e.account_id RETURNING a.account_id
    ) SELECT count(*) INTO n FROM expired;
  RETURN n;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA pixie_execution FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pixie_execution FROM PUBLIC;
COMMIT;
