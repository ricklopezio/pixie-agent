BEGIN;
ALTER TABLE pixie_execution.jobs ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION pixie_execution.resume_read(p_tenant text, p_id uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pixie_execution.jobs j SET state='queued',failure=NULL,result=NULL,finished_at=NULL,
    started_at=NULL,cancel_requested=false
    WHERE j.id=p_id AND j.tenant_id=p_tenant AND j.state='awaiting_auth' AND j.effect='read'
      AND EXISTS (SELECT 1 FROM pixie_execution.accounts a WHERE a.tenant_id=j.tenant_id
        AND a.account_id=j.account_id AND NOT a.recovery_required);
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO pixie_execution.events(job_id,event)
    VALUES(p_id,'{"type":"resumed","strategy":"restart_read_from_snapshot"}');
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION pixie_execution.cancel(p_tenant text, p_id uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE previous text;
BEGIN
  SELECT state INTO previous FROM pixie_execution.jobs WHERE id=p_id AND tenant_id=p_tenant FOR UPDATE;
  IF NOT FOUND OR previous NOT IN ('queued','running','verifying','awaiting_auth') THEN RETURN false; END IF;
  IF previous IN ('queued','awaiting_auth') THEN
    UPDATE pixie_execution.jobs SET state='cancelled',finished_at=clock_timestamp(),cancel_requested=true,
      failure='{"reason":"cancelled before execution"}' WHERE id=p_id;
  ELSE
    -- Retain the lease until the controller stops and releases its browser.
    UPDATE pixie_execution.jobs SET cancel_requested=true WHERE id=p_id;
  END IF;
  INSERT INTO pixie_execution.events(job_id,event)
    VALUES(p_id,jsonb_build_object('type','cancel_requested','previousState',previous));
  RETURN true;
END $$;

-- Any terminal unknown write outcome holds the account, not just lease expiry.
CREATE OR REPLACE FUNCTION pixie_execution.hold_uncertain_account()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.effect='write' AND NEW.state='needs_review' AND NEW.failure->>'outcome'='unknown' THEN
    UPDATE pixie_execution.accounts SET recovery_required=true
      WHERE tenant_id=NEW.tenant_id AND account_id=NEW.account_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hold_uncertain_account ON pixie_execution.jobs;
CREATE TRIGGER hold_uncertain_account AFTER UPDATE ON pixie_execution.jobs
  FOR EACH ROW EXECUTE FUNCTION pixie_execution.hold_uncertain_account();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pixie_execution FROM PUBLIC;
COMMIT;
