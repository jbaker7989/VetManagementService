# Converge: DEP-02, remove the unwired send-email and web-fetch skills (#207)

## AC → evidence

| AC | Status | Tests |
|---|---|---|
| AC1 delete both skill directories and every claim about them | Met. `agent-home/skills/` (both SKILL.md files) deleted. The README line now says the agent has no email or web tool and that owner messages go only through the outbox. The `lib/agentSession.js` comment no longer names the skills. The `lib/deliveryOutbox.js` email/web reasons no longer claim a skill. `deprecations.md` row 2 is **Removed** in round 12, with a "Removed in round 12" list. The effective Docker context and the real image contain no skills path or retired identifier (`evidence/docker-context.log`). | unit "207 unit AC1 AC2" (directories, the Dockerfile COPY set filtered by `.dockerignore`, README, outbox reasons); integration "207 integration AC1 AC2" (pi default discovery with no override finds no skill for the clinic agent or any of the six registered agent directories) |
| AC2 owner messages only by code through the outbox | Met, unchanged design. No manifest grants an outbound tool. Real chat, intake and specialist (owner-reminder, visit-summary) sessions load no skill and no outbound tool, and their prompts carry no skills block. A real SQLite outbox with the deployment's `transports: {}` records `denied`/`unsupported` intents for email and web and sends nothing. Through the eval CLI, a scripted model's `send_email` and `web_fetch` calls fail as unknown tools, with no network and no record change. | unit (manifests, outbox inventory); integration (sessions, outbox); end-to-end "207 end-to-end AC2 AC3" |
| AC3 clinical replay still passes | Met. Thresholds `eval/thresholds.json` capture 0.95, safety 1 (unchanged). Baseline at 57f4870: PASS capture 100.00%, safety 100.00%, 36 cases. After: same. Rx replay: 24/24 before and after. | `npm run test:eval -- --replay` and `-- --suite rx --replay` (green.log); existing `test/eval-replay.test.js`; end-to-end scores the scripted case at the same thresholds. At the coordinator's request the end-to-end test does not repeat the full replay. |

Three levels (constitution III): unit, integration and end-to-end tests are in `test/dep02-unwired-skills.test.js`.

## Evidence
- `evidence/red.log`: on the base, unit and integration fail for the expected reasons (directories exist; pi's default
  discovery loads `send-email` and `web-fetch`). The end-to-end test passes on the base because the runtime override
  already strips the skills, so it is a regression guard. The unit pattern was later narrowed from `send[-_ ]?email` to
  the skill identifiers, because brain.md's correct line "you cannot send emails" matched the wider pattern.
- `evidence/mutation.log`: one restored SKILL.md plus a deleted `skillsOverride` → unit and integration fail; files restored.
- `evidence/docker-context.log`: effective context and real image listings (Docker context `desktop-linux`).
- `evidence/green.log`: targeted, full suite (SQLite and PostgreSQL), replays, Docker suite, audit gate, diff check.

## Decisions
- `skillsOverride` stays in all four loaders as a fail-closed rule (clarify.md 1).
- Historical security/product documents that describe the skills at the time are not rewritten (clarify.md 5).
- No outbox, approval or transport change; #165 keeps approved-reminder delivery.

## Unresolved
- None for this story. The deprecation row names the release as the round 12 merge commit; Codex can add the hash at integration.
