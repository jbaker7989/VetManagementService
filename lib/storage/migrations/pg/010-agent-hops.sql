-- min-app-version: 1.0.0
-- #56 MA-14: agent-to-agent hop tree. Additive and nullable: rows written before this migration keep null hop fields
-- and their stored hashes (lib/agentMessages.js hashes the fields only when set). Adding a nullable column without a
-- default rewrites no row, so the append-only UPDATE/DELETE triggers are untouched.
-- The agent message boundary enforces the allowed depth range for new messages.
ALTER TABLE agent_messages ADD COLUMN parent_message_id text;
ALTER TABLE agent_messages ADD COLUMN depth integer;
