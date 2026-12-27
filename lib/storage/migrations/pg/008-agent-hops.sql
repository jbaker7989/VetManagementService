-- #56 MA-14: agent-to-agent hop tree (008: 007 is #180/#253's chat_transcripts; the two are independent, so either
-- deployment order applies each exactly once). Additive and nullable: rows written before this migration keep null hop fields
-- and their stored hashes (lib/agentMessages.js hashes the fields only when set). Adding a nullable column without a
-- default rewrites no row, so the append-only UPDATE/DELETE triggers are untouched.
ALTER TABLE agent_messages ADD COLUMN parent_message_id text;
ALTER TABLE agent_messages ADD COLUMN depth integer CHECK (depth IS NULL OR depth BETWEEN 1 AND 2);
