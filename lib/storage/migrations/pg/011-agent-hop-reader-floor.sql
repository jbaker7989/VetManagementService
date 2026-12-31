-- min-app-version: 1.0.0
-- #342: keep hop writes gated after 010 until activation confirms the reader floor and excludes legacy sessions.
CREATE VIEW agent_hop_write_gate AS
SELECT EXISTS (
  SELECT FROM schema_migrations
  WHERE version = '011-agent-hop-reader-floor.sql' AND min_app_version = '1.1.0'
) AS enabled;
