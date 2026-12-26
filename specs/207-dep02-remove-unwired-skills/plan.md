# Plan: DEP-02 (#207)

## Design
Deletion only. No new interfaces or transports.

| Area | Change |
|---|---|
| `agent-home/skills/send-email/`, `agent-home/skills/web-fetch/` | Deleted (the whole `agent-home/skills/` directory goes). |
| `lib/agentSession.js` | Comment on `skillsOverride` no longer names the skills; the override stays fail-closed. |
| `lib/deliveryOutbox.js` | `UNSUPPORTED_DELIVERY_PROVIDERS` email/web reasons no longer mention the skills. |
| `README.md` | "The send-email and web-fetch skills are not wired up" replaced with the fact: no email or web tool, owner delivery is code-only through the outbox. |
| `docs/product/02-planning-and-alignment/deprecations.md` | Row 2 **Removed** in round 12, with a "Removed in round 12" list. |

## Interfaces kept
- `createDeliveryOutbox({ dataStore, actor, transports })`: production wires `transports: {}` (`server.js` recovery
  only); an email/web request records a `denied` intent with reason `unsupported` and nothing is sent.
- `skillsOverride: () => ({ skills: [], diagnostics: [] })` in all four loaders (clinic, Rx, Rx eval, specialists).
- Agent manifests (`agent-home/agents/*/agent.json`) are unchanged: clinic has the five record tools, Rx has the four
  read-only tools, and specialists have none.

## Tests (constitution III), all in `test/dep02-unwired-skills.test.js`
- Unit (AC1, AC2): shipped inventory. No `agent-home/skills`, no `name: send-email|web-fetch` skill frontmatter in the
  effective Docker context (Dockerfile COPY sources filtered by `.dockerignore`), no shipped source mentions the skills,
  no manifest tool names email/fetch/http, and outbox reasons make no skill claim.
- Integration (AC1, AC2): child process with network trap and isolated HOME. pi's default skill discovery over
  agent-home (no override) finds neither skill; real clinic chat and intake sessions, the Rx loader and a specialist
  session have no skills and no email or fetch tool; a real SQLite outbox denies email and web, records `denied` intents
  and sends nothing.
- End-to-end (AC2, AC3): `scripts/eval.js --synthetic` (the normal eval CLI over the real clinic session) with a
  scripted model that tries `send_email` and `web_fetch` with synthetic owner delivery instructions. Both calls fail as
  unknown tools, no network is attempted, no record is written, and the case is scored at the committed thresholds.
  At the coordinator's request the test does not repeat the full replay. The 36-case clinical replay and the Rx replay
  are separate AC3 evidence (`npm run test:eval -- --replay`, already covered by `test/eval-replay.test.js`).

## Verification
Targeted test file; `npm test` on SQLite and with `VET_PG_TEST_URL` (an isolated PostgreSQL container); clinical and Rx
replays; `npm run test:docker`; `node scripts/audit-gate.js`; `git diff --check`.
