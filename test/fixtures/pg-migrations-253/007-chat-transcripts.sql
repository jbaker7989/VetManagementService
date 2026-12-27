-- #180 HA-04 typed conversation handover (lib/chatTranscripts.js, docs/devops/chat-transcripts.md). Same shape as the
-- 003 durable-state tables: owner is the chat session's owner, data is the allowlisted schema-v1 handover (counts,
-- outcomes and tool names only; never message text), and expires_at is the retention deadline the expired-state sweep
-- enforces. Additive and forward-only; number 007 is reserved for #180 by the round 16 plan. Grants are re-applied by
-- the migration runner (SELECT, INSERT, UPDATE, DELETE for the app role).
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['chat_transcripts'] LOOP
    EXECUTE format('CREATE TABLE %I (id text PRIMARY KEY, seq bigint NOT NULL, owner text, data jsonb NOT NULL, expires_at bigint NOT NULL)', t);
    EXECUTE format('CREATE INDEX %I ON %I (owner, seq)', t || '_owner', t);
    EXECUTE format('CREATE INDEX %I ON %I (expires_at)', t || '_expiry', t);
  END LOOP;
END $$;
