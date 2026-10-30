BEGIN;
-- Trusted operator attestations. These are not model-generated success results.
CREATE TABLE IF NOT EXISTS pixie_execution.reconciliations (
  job_id uuid PRIMARY KEY REFERENCES pixie_execution.jobs,
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  outcome text NOT NULL CHECK (outcome IN ('applied','not_applied','read_interrupted')),
  fencing_evidence text NOT NULL CHECK (length(btrim(fencing_evidence)) > 0),
  state_evidence text NOT NULL CHECK (length(btrim(state_evidence)) > 0),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION pixie_execution.reconcile(
  p_tenant text, p_job uuid, p_actor text, p_outcome text,
  p_fencing text, p_evidence text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE j pixie_execution.jobs; account text;
BEGIN
  SELECT account_id INTO account FROM pixie_execution.jobs WHERE id=p_job AND tenant_id=p_tenant;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Coordinate with claims: no new controller can start during release.
  PERFORM 1 FROM pixie_execution.accounts WHERE tenant_id=p_tenant AND account_id=account
    AND recovery_required FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM pixie_execution.jobs WHERE tenant_id=p_tenant AND account_id=account
    AND state IN ('running','verifying')) THEN RETURN false; END IF;
  SELECT * INTO j FROM pixie_execution.jobs WHERE id=p_job AND tenant_id=p_tenant FOR UPDATE;
  IF j.state NOT IN ('failed','needs_review') OR NOT (
    COALESCE(j.failure->>'outcome'='unknown',false) OR
    COALESCE(j.failure->>'reason'='worker lease expired',false)) THEN RETURN false; END IF;
  IF (j.effect='read' AND p_outcome IS DISTINCT FROM 'read_interrupted') OR
    (j.effect='write' AND (p_outcome IS NULL OR p_outcome NOT IN ('applied','not_applied'))) THEN
    RAISE EXCEPTION 'reconciliation outcome does not match operation effect';
  END IF;
  INSERT INTO pixie_execution.reconciliations(job_id,actor_id,outcome,fencing_evidence,state_evidence)
    VALUES(p_job,p_actor,p_outcome,p_fencing,p_evidence) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO pixie_execution.events(job_id,event) VALUES(p_job,jsonb_build_object(
    'type','reconciled','actorId',p_actor,'outcome',p_outcome));
  IF NOT EXISTS (SELECT 1 FROM pixie_execution.jobs unresolved WHERE
    unresolved.tenant_id=p_tenant AND unresolved.account_id=account
    AND unresolved.state IN ('failed','needs_review')
    AND (unresolved.failure->>'outcome'='unknown' OR unresolved.failure->>'reason'='worker lease expired')
    AND NOT EXISTS (SELECT 1 FROM pixie_execution.reconciliations r WHERE r.job_id=unresolved.id)) THEN
    UPDATE pixie_execution.accounts SET recovery_required=false
      WHERE tenant_id=p_tenant AND account_id=account;
    INSERT INTO pixie_execution.events(job_id,event) VALUES(p_job,'{"type":"account_recovery_released"}');
  END IF;
  -- Preserve the failed result, snapshot, and idempotency key. Never replay.
  RETURN true;
END $$;
REVOKE ALL ON pixie_execution.reconciliations FROM PUBLIC;
REVOKE ALL ON FUNCTION pixie_execution.reconcile(text,uuid,text,text,text,text) FROM PUBLIC;
COMMIT;
