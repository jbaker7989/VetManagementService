-- min-app-version: 1.0.0
-- #258: expiring staff request receipts survive worker completion and share the job-admission writer.
CREATE TABLE agent_rerun_receipts (
  id text PRIMARY KEY,
  seq bigint NOT NULL,
  owner text,
  data jsonb NOT NULL,
  expires_at bigint NOT NULL
);
CREATE INDEX agent_rerun_receipts_owner ON agent_rerun_receipts (owner, seq);
CREATE INDEX agent_rerun_receipts_expiry ON agent_rerun_receipts (expires_at);
