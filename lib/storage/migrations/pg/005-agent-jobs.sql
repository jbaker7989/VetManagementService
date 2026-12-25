-- MA-15 agent jobs: the same shape as the 003 durable-state tables. owner is 'open' while a job is queued or running,
-- then the visit id. Numbered 005 because 004 is taken by the roster and catalog migration (#138).
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['agent_jobs'] LOOP
    EXECUTE format('CREATE TABLE %I (id text PRIMARY KEY, seq bigint NOT NULL, owner text, data jsonb NOT NULL, expires_at bigint NOT NULL)', t);
    EXECUTE format('CREATE INDEX %I ON %I (owner, seq)', t || '_owner', t);
    EXECUTE format('CREATE INDEX %I ON %I (expires_at)', t || '_expiry', t);
  END LOOP;
END $$;
