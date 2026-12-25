-- #138 DB-05 roster and versioned reference data, version 4. Forward-only (see 001-authority.sql).
-- Veterinarians are never deleted (deactivate with active = false) and never change id: owner-level triggers here, and
-- the runner also revokes DELETE and TRUNCATE from the app role. Catalog versions and their child rows are loaded once
-- from the reviewed artefacts and never updated or deleted; catalog_active is the one moving pointer row (never deleted)
-- and catalog_activations appends one row per activation. activation seq is allocated max + 1 under the writer lock.

CREATE TABLE veterinarians (
  id text PRIMARY KEY, position bigint NOT NULL UNIQUE, clinic_id text, name text NOT NULL, specialty text, staff_id text UNIQUE,
  dea_registration text, dea_expires_at text, active boolean NOT NULL DEFAULT true, revision integer NOT NULL,
  created_at text NOT NULL, updated_at text NOT NULL, CHECK ((dea_registration IS NULL) = (dea_expires_at IS NULL)));

CREATE FUNCTION veterinarians_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'veterinarians cannot be deleted; deactivate instead' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'veterinarian id is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER veterinarians_guard BEFORE UPDATE OR DELETE ON veterinarians FOR EACH ROW EXECUTE FUNCTION veterinarians_guard();
CREATE TRIGGER veterinarians_no_truncate BEFORE TRUNCATE ON veterinarians FOR EACH STATEMENT EXECUTE FUNCTION veterinarians_guard();

CREATE TABLE catalog_versions (
  catalog_version text PRIMARY KEY, manifest_hash text NOT NULL, manifest jsonb NOT NULL, artifacts jsonb NOT NULL, diff jsonb,
  content_meta jsonb NOT NULL, drug_count integer NOT NULL, loaded_at text NOT NULL);
CREATE TABLE catalog_drugs (
  catalog_version text NOT NULL REFERENCES catalog_versions (catalog_version), position integer NOT NULL, cfr text NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY (catalog_version, cfr), UNIQUE (catalog_version, position));
CREATE TABLE dea_controlled_names (
  catalog_version text NOT NULL REFERENCES catalog_versions (catalog_version), position integer NOT NULL, name text NOT NULL,
  schedule text NOT NULL, citation text NOT NULL, kind text NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY (catalog_version, name), UNIQUE (catalog_version, position));
CREATE TABLE extra_label_drugs (
  catalog_version text NOT NULL REFERENCES catalog_versions (catalog_version), position integer NOT NULL, name text NOT NULL,
  PRIMARY KEY (catalog_version, name), UNIQUE (catalog_version, position));
CREATE TABLE name_exclusions (
  catalog_version text NOT NULL REFERENCES catalog_versions (catalog_version), position integer NOT NULL, name text NOT NULL,
  PRIMARY KEY (catalog_version, name), UNIQUE (catalog_version, position));
CREATE TABLE catalog_active (
  id smallint PRIMARY KEY CHECK (id = 1), catalog_version text NOT NULL REFERENCES catalog_versions (catalog_version),
  activated_at text NOT NULL, activated_by text NOT NULL, seq bigint NOT NULL);
CREATE TABLE catalog_activations (
  seq bigint PRIMARY KEY, catalog_version text NOT NULL REFERENCES catalog_versions (catalog_version),
  previous_version text, activated_at text NOT NULL, activated_by text NOT NULL, event_id text);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['catalog_versions', 'catalog_drugs', 'dea_controlled_names', 'extra_label_drugs', 'name_exclusions', 'catalog_activations'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only()', t);
  END LOOP;
END $$;
CREATE TRIGGER no_delete BEFORE DELETE OR TRUNCATE ON catalog_active FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only();

INSERT INTO meta (key, value) VALUES ('roster_catalog_schema_version', '1');
