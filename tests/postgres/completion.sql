\set ON_ERROR_STOP on
BEGIN;
INSERT INTO pixie_execution.accounts VALUES ('finish-test','account',false);
INSERT INTO pixie_execution.jobs (tenant_id,account_id,caller_id,automation_id,revision,request_hash,effect,input,definition,selection)
VALUES ('finish-test','account','caller','workflow',1,'hash','read','{}','{}','{}');
DO $$
DECLARE j pixie_execution.jobs;
BEGIN
  SELECT * INTO j FROM pixie_execution.claim('worker');
  IF pixie_execution.finish(j.id,j.lease_token,'completed','{}') THEN RAISE EXCEPTION 'verification bypass'; END IF;
  IF pixie_execution.begin_verification(j.id,gen_random_uuid()) THEN RAISE EXCEPTION 'wrong controller'; END IF;
  IF NOT pixie_execution.begin_verification(j.id,j.lease_token) THEN RAISE EXCEPTION 'verification failed'; END IF;
  UPDATE pixie_execution.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=j.id;
  IF pixie_execution.finish(j.id,j.lease_token,'completed','{}') THEN RAISE EXCEPTION 'stale completion accepted'; END IF;
  UPDATE pixie_execution.jobs SET lease_until=clock_timestamp()+interval '1 minute' WHERE id=j.id;
  IF NOT pixie_execution.finish(j.id,j.lease_token,'completed','{"accepted":true}') THEN RAISE EXCEPTION 'completion rejected'; END IF;
  IF pixie_execution.finish(j.id,j.lease_token,'failed') THEN RAISE EXCEPTION 'terminal overwrite'; END IF;
  IF (SELECT count(*) FROM pixie_execution.events WHERE job_id=j.id)<>2 THEN RAISE EXCEPTION 'incorrect event count'; END IF;
END $$;
ROLLBACK;
