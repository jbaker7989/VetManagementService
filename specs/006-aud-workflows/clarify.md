# Clarify #17

Cycle 2 selects #17, #19 and #25 after the cycle-1 independent review. #25 outranks #24 because it is an authentication bypass. Run and query identity are server-derived; local mode gets no history permission. Archive retention remains unapproved.

Decisions taken during implementation:
- **Executor.** Agent-session changes are executed by `system/agent` (clinic from VET_CLINIC_ID). MCP operations are executed by the configured integration, which is also the run's initiator (anonymous in local mode). The cycle-1 assertion "actor = initiator for approved changes" is superseded by the pinned cycle-2 contract.
- **Proposals.** A proposal is listed synchronously (preserves existing callers) but cannot be decided until its `workflow.proposal` event commits. If that commit fails, it is settled not-approved and can never apply.
- **Withheld records.** If an approved change commits but its terminal or tool-result evidence cannot, the agent is told the change was saved and the record is withheld. Its promise always settles.
- **Recovery scope.** The web server's restart recovery closes only chat/intake runs and proposals, plus delivery attempts lacking outcomes, so a concurrently running MCP process is never touched. MCP runs that die by SIGKILL stay open; they are visible as unended runs and are not fabricated closed.
- **Decision runId.** The decision runId comes from the gate (`describe`), never from the request. This needed a one-line `runId` pass-through in `lib/httpAudit.js` `buildAuditInput`, outside the listed #17 files. Flagged to the coordinator for the #19 overlap.
