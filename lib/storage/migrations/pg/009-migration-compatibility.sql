-- min-app-version: 1.0.0
ALTER TABLE schema_migrations
  ADD COLUMN min_app_version text,
  ADD COLUMN applied_app_version text,
  ADD COLUMN contract_release text;
