\set ON_ERROR_STOP on
BEGIN;
INSERT INTO pixie_execution.accounts VALUES ('admission','account',false);
DO $$
DECLARE payload jsonb; first_job jsonb; second_job jsonb; was_reused boolean;
BEGIN
  payload='{"tenant_id":"admission","account_id":"account","caller_id":"caller","automation_id":"workflow","revision":1,"idempotency_key":"same","request_hash":"hash","effect":"write","input":{"name":"test"},"definition":{},"selection":{}}';
  SELECT job,reused INTO first_job,was_reused FROM pixie_execution.submit(payload);
  IF was_reused THEN RAISE EXCEPTION 'first request reused'; END IF;
  SELECT job,reused INTO second_job,was_reused FROM pixie_execution.submit(payload);
  IF NOT was_reused OR first_job->>'id'<>second_job->>'id' THEN RAISE EXCEPTION 'duplicate created'; END IF;
  IF (SELECT count(*) FROM pixie_execution.events WHERE job_id=(first_job->>'id')::uuid)<>1 THEN RAISE EXCEPTION 'duplicate audit'; END IF;
  BEGIN
    PERFORM pixie_execution.submit(jsonb_set(payload,'{input,name}','"changed"'));
    RAISE EXCEPTION 'conflicting input accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  -- A different caller has a separate identity scope.
  SELECT job,reused INTO second_job,was_reused FROM pixie_execution.submit(jsonb_set(payload,'{caller_id}','"other"'));
  IF was_reused OR first_job->>'id'=second_job->>'id' THEN RAISE EXCEPTION 'caller scopes collided'; END IF;
END $$;
-- A storage fault in the event insert rolls back the entire submission.
CREATE FUNCTION pg_temp.reject_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'injected event failure'; END $$;
CREATE TRIGGER reject_test_event BEFORE INSERT ON pixie_execution.events FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_event();
DO $$
DECLARE before_count integer;
BEGIN
  SELECT count(*) INTO before_count FROM pixie_execution.jobs;
  BEGIN
    PERFORM pixie_execution.submit('{"tenant_id":"admission","account_id":"account","caller_id":"caller","automation_id":"workflow","revision":1,"request_hash":"hash","effect":"read","input":{},"definition":{},"selection":{}}');
    RAISE EXCEPTION 'expected storage failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'injected event failure' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM pixie_execution.jobs)<>before_count THEN RAISE EXCEPTION 'partial job persisted'; END IF;
END $$;
ROLLBACK;
