# Spec: DEP-02, remove the unwired send-email and web-fetch skills (#207)

**Issue:** [#207](https://github.com/jbaker7989/VetManagementService/issues/207) · **Feature:** #175 DEP-001 · **Depends on:** none · **Round:** 12

## Story
As a security reviewer, I want no agent-facing description of capabilities the agent does not have.

## Background
`agent-home/skills/send-email/SKILL.md` and `agent-home/skills/web-fetch/SKILL.md` describe outbound email and web
capabilities that this deployment has never wired. Every runtime loader strips them (`skillsOverride` returning no
skills), but the files still ship in `agent-home` and the Docker image. The `.dockerignore` `*.md` rule matches only
root-level files, so the SKILL.md files are copied into the image. If an override broke, pi's default discovery would
load both skills from `agent-home/skills/`. Deprecation row 2 (`deprecations.md`) names the replacement: code-driven
delivery through the outbox (MA-34, #165).

## Acceptance criteria (issue checklist → round 12 plan AC)
- **AC1. Delete both skill directories and every claim about them.** `agent-home/skills/send-email` and
  `agent-home/skills/web-fetch` are deleted, with the README line and the runtime comment that refers to them (issue
  item 1). The deprecation table records the release. The shipped source, runtime loading paths and the effective
  Docker context carry no obsolete skill metadata.
- **AC2. Owner messages are sent only by code through the delivery outbox (MA-34, #165)** (issue item 2). The active
  clinic (chat), intake and Rx agents, and the draft-only specialists, have no email or fetch tool or skill. Delivery
  reuses the outbox and its existing approval requirements; no live transport is added. #165 keeps the remaining
  approved-reminder delivery work.
- **AC3. The clinical eval replay still passes** (issue item 3; the eval gate covers agent-home changes). Record the
  baseline threshold and result. The Rx replay also runs, because the shipped agent home changes.

## Out of scope
- New delivery transports, owner-reminder sending (#165) and any change to the outbox's claim or approval logic.
- `agent-home/mcp/SKILL.md` is the MCP server's setup guide for staff, not an agent skill; it stays.
- Historical product/security documents that describe the skills as they were at the time they were written.
