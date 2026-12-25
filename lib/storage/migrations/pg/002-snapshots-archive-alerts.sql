-- #140 DB-07 operational state, version 2. Forward-only (see 001-authority.sql).
-- Point-in-time snapshots (gzip JSON body and the SHA-256 of the stored bytes), the audit archive journal per lane
-- scope, and the archive alerts outbox. None is append-only: snapshots are pruned (#80) and alert delivery state
-- changes. alerts.seq is allocated max + 1 under the adapter's write lock, like the other logs.

CREATE TABLE snapshots (
  id text PRIMARY KEY, created_at text NOT NULL, trigger text NOT NULL, patients integer NOT NULL, visits integer NOT NULL,
  clinic_id text, sha256 text NOT NULL, quarantined boolean NOT NULL DEFAULT false, body bytea NOT NULL);

CREATE TABLE archive_checkpoints (
  scope text NOT NULL, clinic_id text NOT NULL, state jsonb, pending_body bytea, pending_sha256 text, updated_at text NOT NULL,
  PRIMARY KEY (scope, clinic_id));

CREATE TABLE alerts (
  seq bigint PRIMARY KEY, alert text NOT NULL, severity text NOT NULL, clinic_id text NOT NULL, at text NOT NULL,
  details jsonb NOT NULL, delivery text NOT NULL, attempts integer NOT NULL DEFAULT 0, last_attempt_at text);
CREATE INDEX alerts_delivery ON alerts (delivery, seq);

INSERT INTO meta (key, value) VALUES ('operational_state_schema_version', '1');
