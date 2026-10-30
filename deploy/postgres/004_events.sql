BEGIN;
CREATE OR REPLACE FUNCTION pixie_execution.append_event(p_id uuid, p_token uuid, p_event jsonb)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF jsonb_typeof(p_event) IS DISTINCT FROM 'object' OR coalesce(p_event->>'type','')='' THEN
    RAISE EXCEPTION 'event type required' USING ERRCODE='22023';
  END IF;
  -- Serialize against finish/recovery so late controllers cannot append evidence.
  PERFORM 1 FROM pixie_execution.jobs WHERE id=p_id AND lease_token=p_token
    AND lease_until>clock_timestamp() AND state IN ('running','verifying') FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO pixie_execution.events(job_id,event) VALUES(p_id,p_event);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION pixie_execution.append_event(uuid,uuid,jsonb) FROM PUBLIC;
COMMIT;
