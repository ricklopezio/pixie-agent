\set ON_ERROR_STOP on
BEGIN;
INSERT INTO pixie_execution.accounts VALUES ('test-tenant','test-account',false);
INSERT INTO pixie_execution.jobs (tenant_id,account_id,caller_id,automation_id,revision,request_hash,effect,input,definition,selection)
SELECT 'test-tenant','test-account','caller','workflow',1,'hash','write','{}','{}','{}' FROM generate_series(1,2);
DO $$
DECLARE j pixie_execution.jobs; n integer;
BEGIN
  SELECT * INTO j FROM pixie_execution.claim('worker-1');
  IF j.id IS NULL THEN RAISE EXCEPTION 'claim failed'; END IF;
  SELECT count(*) INTO n FROM pixie_execution.claim('worker-2');
  IF n<>0 THEN RAISE EXCEPTION 'concurrent account controller'; END IF;
  IF pixie_execution.heartbeat(j.id,gen_random_uuid()) THEN RAISE EXCEPTION 'wrong token accepted'; END IF;
  IF NOT pixie_execution.heartbeat(j.id,j.lease_token) THEN RAISE EXCEPTION 'valid heartbeat rejected'; END IF;
  UPDATE pixie_execution.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=j.id;
  IF pixie_execution.heartbeat(j.id,j.lease_token) THEN RAISE EXCEPTION 'expired lease revived'; END IF;
  IF pixie_execution.recover_expired()<>1 THEN RAISE EXCEPTION 'recovery count'; END IF;
  IF (SELECT state FROM pixie_execution.jobs WHERE id=j.id)<>'needs_review' THEN RAISE EXCEPTION 'write replayable'; END IF;
  SELECT count(*) INTO n FROM pixie_execution.claim('worker-3');
  IF n<>0 THEN RAISE EXCEPTION 'account released before orphan browser is fenced'; END IF;
  IF NOT (SELECT recovery_required FROM pixie_execution.accounts WHERE account_id='test-account') THEN RAISE EXCEPTION 'missing account hold'; END IF;
END $$;
ROLLBACK;
