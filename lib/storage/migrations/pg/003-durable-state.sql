-- #139 DB-06 durable session and workflow state (K1, K5). Forward-only; numbered 003 by the round 9 plan
-- (#140 owns 002). Mutable, short-lived rows: every row has expires_at (ms epoch) and the expiry sweep removes it.
-- seq keeps insertion order (allocated max+1 under the adapter's writer lock, like the log sequences). OIDC states
-- and staff sessions are keyed by a SHA-256 of their secret; nonces and PKCE verifiers are sealed under the state.
-- None of these tables is append-only: the app role needs UPDATE and DELETE on them (granted by the runner).
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['oidc_states', 'staff_sessions', 'chat_sessions', 'pending_intakes', 'pending_approvals', 'proposal_outcomes'] LOOP
    EXECUTE format('CREATE TABLE %I (id text PRIMARY KEY, seq bigint NOT NULL, owner text, data jsonb NOT NULL, expires_at bigint NOT NULL)', t);
    EXECUTE format('CREATE INDEX %I ON %I (owner, seq)', t || '_owner', t);
    EXECUTE format('CREATE INDEX %I ON %I (expires_at)', t || '_expiry', t);
  END LOOP;
END $$;

-- Rate-limit windows are disposable counters: UNLOGGED (not WAL-logged, emptied after a crash), shared by every
-- replica, and updated by one atomic upsert per request.
CREATE UNLOGGED TABLE rate_windows (key text PRIMARY KEY, count bigint NOT NULL, reset_at bigint NOT NULL, expires_at bigint NOT NULL);
CREATE INDEX rate_windows_expiry ON rate_windows (expires_at);

INSERT INTO meta (key, value) VALUES ('durable_state_schema_version', '1');
