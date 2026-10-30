BEGIN;
-- Called only by the authenticated gateway after resolving the published version
-- and validating permissions/input. Never accept an agent-supplied definition.
CREATE OR REPLACE FUNCTION pixie_execution.submit(p_job jsonb)
RETURNS TABLE(job jsonb, reused boolean) LANGUAGE plpgsql AS $$
DECLARE saved pixie_execution.jobs;
BEGIN
  IF jsonb_typeof(p_job) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_job->'input') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_job->'definition') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_job->'selection') IS DISTINCT FROM 'object'
    OR coalesce(p_job->>'idempotency_key','absent')=''
    OR coalesce(p_job->>'request_hash','')='' THEN
    RAISE EXCEPTION 'invalid job submission' USING ERRCODE='22023';
  END IF;
  INSERT INTO pixie_execution.jobs
    (tenant_id,account_id,caller_id,automation_id,revision,idempotency_key,request_hash,effect,input,definition,selection,operation_version_id,adapter_revision_id)
    VALUES (p_job->>'tenant_id',p_job->>'account_id',p_job->>'caller_id',p_job->>'automation_id',
      (p_job->>'revision')::integer,p_job->>'idempotency_key',p_job->>'request_hash',p_job->>'effect',
      p_job->'input',p_job->'definition',p_job->'selection',p_job->>'operation_version_id',p_job->>'adapter_revision_id')
    ON CONFLICT (tenant_id,caller_id,account_id,automation_id,revision,idempotency_key)
      WHERE idempotency_key IS NOT NULL DO NOTHING
    RETURNING * INTO saved;
  IF FOUND THEN
    INSERT INTO pixie_execution.events(job_id,event) VALUES(saved.id,'{"type":"state","state":"queued"}');
    RETURN QUERY SELECT to_jsonb(saved),false;
    RETURN;
  END IF;
  SELECT * INTO STRICT saved FROM pixie_execution.jobs j
    WHERE j.tenant_id=p_job->>'tenant_id' AND j.account_id=p_job->>'account_id'
      AND j.caller_id=p_job->>'caller_id' AND j.automation_id=p_job->>'automation_id'
      AND j.revision=(p_job->>'revision')::integer AND j.idempotency_key=p_job->>'idempotency_key';
  IF saved.request_hash IS DISTINCT FROM p_job->>'request_hash' OR saved.input IS DISTINCT FROM p_job->'input' THEN
    RAISE EXCEPTION 'idempotency key already used with different input' USING ERRCODE='23505';
  END IF;
  RETURN QUERY SELECT to_jsonb(saved),true;
END $$;
REVOKE ALL ON FUNCTION pixie_execution.submit(jsonb) FROM PUBLIC;
COMMIT;
