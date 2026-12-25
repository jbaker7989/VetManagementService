-- #135 DB-02 authority schema, version 1. Run only by migratePostgres() as the schema-owning migrator;
-- the runner applies the app-role grants after every migration. Forward-only: never edit an applied file
-- (ready() verifies its checksum); add 002-*.sql instead.
--
-- Every table on the SQLite base schema, with typed key columns. Document payloads are JSONB (data);
-- tables SQLite stores fully typed stay fully typed. Log sequences (seq/sequence/position) are plain
-- bigint keys allocated max+1 under the adapter's write lock, never IDENTITY: identity values are lost
-- on rollback and retry, and the archive halts on any audit sequence gap.

CREATE TABLE meta (key text PRIMARY KEY, value text NOT NULL);

-- One row per hash-chained log. Every writer locks this table first (LOCK TABLE ... EXCLUSIVE, before any
-- snapshot), so chain heads and committed sequences advance in strict commit order across processes.
CREATE TABLE chain_heads (name text PRIMARY KEY, hash text);
INSERT INTO chain_heads (name, hash) VALUES ('agent_messages', NULL), ('controlled_substance_log', NULL);

CREATE TABLE records (
  collection text NOT NULL, id text NOT NULL, position bigint NOT NULL,
  patient_id text, status text, data jsonb NOT NULL,
  PRIMARY KEY (collection, id));
CREATE INDEX records_order ON records (collection, position);
CREATE INDEX records_patient ON records (collection, patient_id);

CREATE TABLE revisions (
  seq bigint PRIMARY KEY, revision_id text NOT NULL, kind text NOT NULL,
  collection text, record_id text, event_id text, data jsonb NOT NULL);
CREATE INDEX revisions_id ON revisions (revision_id);

CREATE TABLE audit_events (
  sequence bigint PRIMARY KEY, event_id text NOT NULL UNIQUE, request_id text NOT NULL,
  action text NOT NULL, fingerprint text NOT NULL, data jsonb NOT NULL);
CREATE INDEX audit_events_request ON audit_events (request_id, action);

CREATE TABLE requests (
  request_id text PRIMARY KEY, fingerprint text NOT NULL, event_id text NOT NULL, created_at text NOT NULL,
  data jsonb NOT NULL);

CREATE TABLE leases (
  kind text NOT NULL, lease_key text NOT NULL, owner text NOT NULL, fence bigint NOT NULL,
  expires_at bigint NOT NULL, state text NOT NULL, PRIMARY KEY (kind, lease_key));
CREATE INDEX leases_expiry ON leases (kind, state, expires_at);

CREATE TABLE legacy_import_rows (
  row_key text PRIMARY KEY, payload_hash text NOT NULL, event_id text NOT NULL UNIQUE, batch_id text NOT NULL,
  source_ref text NOT NULL, imported_at text NOT NULL);

CREATE TABLE agent_messages (
  seq bigint PRIMARY KEY, message_id text NOT NULL UNIQUE, conversation_id text NOT NULL,
  run_id text, from_agent text NOT NULL, to_agent text NOT NULL, kind text NOT NULL, content text NOT NULL,
  initiator jsonb NOT NULL, created_at text NOT NULL, event_id text NOT NULL, prev_hash text NOT NULL, hash text NOT NULL UNIQUE);
CREATE INDEX agent_messages_conversation ON agent_messages (conversation_id, seq);

-- Mutable derived index; the permanent agent_messages table stays append-only.
CREATE TABLE agent_conversations (
  conversation_id text PRIMARY KEY, run_id text, from_agent text NOT NULL, to_agent text NOT NULL,
  patient_id text, visit_id text, initiator jsonb NOT NULL, outcome text NOT NULL,
  started_at text NOT NULL, last_seq bigint NOT NULL);
CREATE INDEX agent_conversations_started ON agent_conversations (started_at DESC, conversation_id DESC);

CREATE TABLE controlled_substance_log (
  seq bigint PRIMARY KEY, entry_id text NOT NULL UNIQUE, visit_id text NOT NULL, patient_id text NOT NULL,
  drug_name text NOT NULL, fda_reference text, schedule text NOT NULL, quantity double precision NOT NULL, units text NOT NULL,
  prescribed_by text NOT NULL, dea_registration text NOT NULL, prescribed_at text NOT NULL, approved_by text NOT NULL,
  event_id text NOT NULL, prev_hash text NOT NULL, hash text NOT NULL UNIQUE);

CREATE TABLE catalog_flags (
  position bigint NOT NULL UNIQUE, id text PRIMARY KEY, catalog_version text NOT NULL, patient_id text NOT NULL,
  visit_id text NOT NULL, medication_index integer NOT NULL, cfr text NOT NULL, change text NOT NULL,
  confidence text NOT NULL, prescribed_by text, created_at text NOT NULL,
  UNIQUE (catalog_version, visit_id, medication_index, cfr));

CREATE TABLE catalog_flag_acks (
  flag_id text NOT NULL REFERENCES catalog_flags (id), actor_id text NOT NULL, created_at text NOT NULL,
  PRIMARY KEY (flag_id, actor_id));

-- Append-only, first line of defence: owner-level triggers (the app role also lacks UPDATE/DELETE/TRUNCATE grants).
CREATE FUNCTION reject_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['revisions', 'audit_events', 'agent_messages', 'controlled_substance_log', 'catalog_flags', 'catalog_flag_acks'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only()', t);
  END LOOP;
END $$;

-- K3: meta clinic_id is write-once. Rewriting the same value is a no-op; changing or deleting it is rejected.
CREATE FUNCTION clinic_id_write_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'clinic binding is write-once' USING ERRCODE = '23514';
  END IF;
  IF NEW.key IS DISTINCT FROM OLD.key OR NEW.value IS DISTINCT FROM OLD.value THEN
    RAISE EXCEPTION 'clinic binding is write-once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clinic_id_write_once BEFORE UPDATE OR DELETE ON meta
  FOR EACH ROW WHEN (OLD.key = 'clinic_id') EXECUTE FUNCTION clinic_id_write_once();

INSERT INTO meta (key, value) VALUES
  ('storage_schema_version', '1'), ('lease_schema_version', '1'), ('legacy_import_schema_version', '1'),
  ('agent_message_schema_version', '1'), ('controlled_substance_schema_version', '1');
