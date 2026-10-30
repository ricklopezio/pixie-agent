BEGIN;
CREATE TABLE IF NOT EXISTS pixie_execution.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES pixie_execution.jobs(id),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS events_job ON pixie_execution.events (job_id,id);

CREATE OR REPLACE FUNCTION pixie_execution.begin_verification(p_id uuid, p_token uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pixie_execution.jobs SET state='verifying'
    WHERE id=p_id AND state='running' AND lease_token=p_token AND lease_until>clock_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO pixie_execution.events(job_id,event) VALUES(p_id,'{"type":"state","state":"verifying"}');
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION pixie_execution.finish(
  p_id uuid, p_token uuid, p_state text, p_result jsonb DEFAULT NULL, p_failure jsonb DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('completed','needs_review','awaiting_auth','failed','cancelled') THEN
    RAISE EXCEPTION 'terminal state required';
  END IF;
  IF p_state='completed' AND (p_result IS NULL OR p_result='null'::jsonb OR p_failure IS NOT NULL) THEN
    RAISE EXCEPTION 'completed jobs require a verified result and no failure';
  END IF;
  IF p_state<>'completed' AND p_result IS NOT NULL THEN
    RAISE EXCEPTION 'unaccepted results cannot be published';
  END IF;
  -- The trusted runtime performs verification; the store enforces lifecycle and
  -- lease fencing, rather than trusting late results from an expired controller.
  UPDATE pixie_execution.jobs SET state=p_state, result=p_result, failure=p_failure,
    finished_at=clock_timestamp(), lease_token=NULL, lease_until=NULL
    WHERE id=p_id AND lease_token=p_token AND lease_until>clock_timestamp()
      AND state IN ('running','verifying') AND (p_state<>'completed' OR (state='verifying' AND NOT cancel_requested));
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO pixie_execution.events(job_id,event)
    VALUES(p_id,jsonb_build_object('type','state','state',p_state));
  RETURN true;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA pixie_execution FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA pixie_execution FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pixie_execution FROM PUBLIC;
COMMIT;
