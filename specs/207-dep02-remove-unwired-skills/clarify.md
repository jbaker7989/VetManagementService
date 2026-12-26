# Clarifications: DEP-02 (#207)

1. **Keep `skillsOverride`?** Yes. With the files gone it no longer hides anything, but it stays as a fail-closed rule: no
   discovered skill (for example one added under a developer's `~/.pi`) may reach a clinical session. The comment
   now says that, without naming the retired skills.
2. **"Runtime claims" beyond the comment.** `UNSUPPORTED_DELIVERY_PROVIDERS` in `lib/deliveryOutbox.js` said each skill
   "is removed from agent sessions". That is a runtime string that refers to the skills, so it now says no agent tool or
   skill can send or fetch and that delivery is code-only through the outbox. Channels, providers and `supported:false`
   are unchanged.
3. **Release value for the deprecation table.** The plan's convention (row 3) records the round: "Removed in round 12
   (the release is the round 12 merge commit)". Codex fills the merge commit during integration if needed.
4. **Docker context.** `.dockerignore` `*.md` is anchored to the context root (Go `filepath.Match`, no `**`), so
   `agent-home/skills/*/SKILL.md` was in the context. Verified with a throwaway build that lists the effective context
   (evidence `docker-context.log`); the unit test applies the same anchored rules.
5. **Historical docs** (`docs/security/*`, PRD FR-15, personas) are dated records of earlier state and are not edited.
   `deprecations.md` is the forward-looking record and is updated.
