# Development plan, round 6: #72, #82, #35, #54, #134

**Date:** 2026-12-24 · **Base:** `main` at f8dd66b · **Total:** 21 points

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #72 | Bug: Ask Rx returns no options when the species is recorded as a synonym | Bug, P1 | 2 | Codex A |
| 2 | #82 | Bug: behind the proxy all users share one rate-limit bucket and audit IPs are the proxy's | Bug, P1, security | 3 | Codex B |
| 3 | #35 | Explicit discounts and credits; disallow negative charges | Story | 3 | Codex C |
| 4 | #54 | MA-12: Agent conversation viewer in the History panel | Story, P1 | 5 | Codex D |
| 5 | #134 | DB-01: Async authority port and shared contract suite | Story, P0 | 8 | Codex E |

**Why these.**
- **The bugs.** #72 is the last open item on the roadmap's NOW "Close safety gaps" line. #82 is the remaining NOW "Reliability" item: per-user rate limits behind the proxy.
- **#134** is the first, P0 story of the new PostgreSQL feature (#133). It has to land before #135 to #145, and on its own, because it touches every storage call.
- **#54** finishes Epic B (compliance) of MA-001: admins can review agent conversations and the chain check without the API.
- **#35** stops bills going negative, an open money-correctness defect from testing #27 and #32.
- **Not chosen.** #58 (agent switches) waits for #55 (registry). The other DB stories wait for #134.

All five run **in parallel** from the local `r6/integration` branch (`main` plus this plan). Claude merges in the order above. **#134 merges last**, and during that merge Claude converts any storage calls the earlier stories added to the async port (contract K4).

## How every worker works (SDD + TDD)
Same as rounds 1 to 4. Codex develops and Claude validates.

1. **Spec folder:** `specs/<issue, three digits>-<slug>/` containing `spec.md`, `plan.md`, `tasks.md` and `converge.md`.
2. **Failing tests first**, run and recorded in `tasks.md`, then the implementation.
3. **Green before reporting:**
   - `npm test`
   - `npm run test:eval -- --replay`
   - `npm run test:eval -- --suite rx --replay`
   - `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` for UI work
   - `npm run test:archive` for storage work
4. **Edit only the files listed for your story**, plus new ones. Ask (`orca orchestration ask`) before touching anything else.
   - Every new HTTP route goes in `ROUTE_INVENTORY` in `lib/httpAudit.js`.
   - New env vars go in `.env.example`.
   - Both are pre-authorised, additive only.
5. **One local commit**, ending `Co-Authored-By: Codex <noreply@openai.com>`. No push, PR or issue changes.
6. **Never** print or copy `.env`. Never touch `agent-home/memory/*.json`. No personal data in requests to outside services. No GitHub repository settings, labels, secrets or issues.
7. **Eval replays:** if a recorded eval replay breaks because prompt text changed, ask before re-recording.

## Shared contracts

**K1: Species canonicalisation (#72 owns).**
- New module `lib/rx/species.js` exports `canonicalSpecies(text) → { species: string | null, reason: null | "unrecognized" | "ambiguous" }`.
- It uses the catalog's own vocabulary (`speciesIn`, `lib/rx/ecfrParser.js`) plus a small explicit synonym table: `canine`, `puppy` → dog; `feline`, `kitten` → cat; plurals; and breed-plus-species text such as "Labrador retriever dog".
- It is used before validation and before any Rx model call, and on the Rx proposal route (`server.js` around line 556).
- `lib/rx/foodAnimals.js` (#52) is **not** changed.

**K2: Rate-limit key (#82 owns).**
- `lib/rateLimiter.js` gains a `keyFor(req, res)` option.
- The chat and upload limiters key on `actor:<id>` for a signed-in staff actor, `client:<id>` for a machine client, and `ip:<req.ip>` only for anonymous callers.
- Ask Rx keeps its existing actor key.
- `TRUST_PROXY` is validated at startup and is the only input to `app.set("trust proxy", …)`.

**K3: Cost types (#35 owns).**
- `COST_TYPES` gains `discount`.
- `vet-fee`, `medication`, `procedure` and `other` amounts must be at least 0.
- A `discount` amount must be below 0 and needs a `reason` of 3 to 200 characters.
- The office charge base is the **gross** vet fee (discounts don't reduce it).
- `totalCost` below $0 is refused, so there are no credit balances in this story.
- The rules are enforced in `lib/billing.js` (`costsError`), the zod `CostEntry` in `lib/schema.js` (used by the tool and MCP schemas) and the store.

**K4: The storage port boundary (#134 owns; everyone else reads it).**
- Until #134 merges, all `authority.read` and `authority.write` callbacks stay **synchronous**, as today. Do not add `await` inside them: with SQLite the transaction would commit early.
- New transaction operations are added to `lib/storage/sqliteAuthority.js` and listed in `lib/storage/authorityPort.js` in the same style. #134's contract suite must cover every port operation that exists on `main`. At integration, Claude adds the ones introduced by #54.

**K5: Agent conversation index (#54 owns).**
- New additive table `agent_conversations`, keyed on `conversation_id`. Columns:
  - `conversation_id`
  - `run_id`
  - `from_agent`
  - `to_agent`
  - `patient_id`
  - `visit_id`
  - `initiator`
  - `outcome`
  - `started_at`
  - `last_seq`
- The table is written in the **same transaction** as the agent-message append.
- `INSERT` creates the row on the first message, and the row is updated with `outcome` and `last_seq` on the last.
- It is **not** append-only, because it is a derived index; it is rebuilt from `agent_messages` plus the Rx consultation audit events by `ready()` if missing.
- `agent_messages` itself is unchanged (append-only).

## Stories

### #72 Bug: species synonyms (Codex A, 2 pts)
**What to build:**
- The K1 module.
- `lib/rxAgent.js` canonicalises `patient.species` before the request is built and before `validateRecommendation`.
  - If the result is `null`, it refuses **before any model call** with the issue's message ("species not recognized; update the patient's species") as a 422, and records no agent message.
- `validateRecommendation` compares canonical forms.
- The Rx proposal species check (`server.js` around line 556) uses `canonicalSpecies`.

**Tests:** every species listed in the issue, plus `Bovine` and `equine`. One e2e test through `/api/visits/:id/rx-consultations` with a `canine` patient returns options, using the fake Rx agent.

**Files:** `lib/rx/species.js` (new), `lib/rxAgent.js`, `lib/rx/recommendation.js`, `server.js` (that check only), tests.

### #82 Bug: per-user rate limits behind the proxy (Codex B, 3 pts)
**What to build:**
- **`TRUST_PROXY`:** unset means no trust. Allowed values are a hop count from 1 to 5, `loopback`, or a comma list of CIDRs, validated so that anything else stops startup.
- **nginx:** `deploy/local-proxy.conf` (and any other proxy config in `deploy/`) adds `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and `X-Real-IP $remote_addr;`.
- **Limiter keys:** K2 keys on the chat and upload limiters.
- **Audit IPs:** audit IPs use `req.ip`, which is now correct behind a trusted proxy.

**Tests:**
- Two staff actors behind one IP have separate chat buckets.
- An anonymous caller falls back to the IP.
- A spoofed `X-Forwarded-For` is ignored when `TRUST_PROXY` is unset and honoured for the configured hop.
- An invalid `TRUST_PROXY` stops startup.
- The Docker proxy rehearsal (`test/docker/*`) still passes. Read it, but don't run it locally unless Docker is available.

**Files:** `server.js` (limiter wiring and `trust proxy`), `lib/rateLimiter.js`, `lib/startupChecks.js` or a new `lib/trustProxy.js`, `deploy/*.conf`, `.env.example`, `README.md` env table, `docs/devops/production-runbook.md` (proxy section), tests.

### #35 Explicit discounts and credits (Codex C, 3 pts)
**What to build:**
- **Billing rules:** K3 rules in billing, the schema, the tool and MCP schemas (through `CostEntry`) and the store, with clear refusal messages in the same style as the whole-cents rule.
- **Approval card (#32):** discount lines are highlighted, showing the reason. The bill preview shows the gross subtotal, the discounts and the total.
- **Older bills:** existing bills are never rewritten. A bill with a negative non-discount line can still be read, and is only refused when new costs are written. Add a test for this.

**Decisions** (they answer the issue's open questions, so record them in `converge.md`):
- There are no credit balances in this story. Refunds need a later story.
- There is no per-role discount limit yet. That is also a follow-up.

**Files:** `lib/billing.js`, `lib/schema.js` (`CostEntry` only), `lib/store.js` (the costs path in `applyVisit` only), `public/app.js` (bill and approval rendering only), `agent-home/brain/brain.md` (one line telling the agent to use the discount type), tests. If this prompt change alters a recorded replay, ask before re-recording.

### #54 MA-12: Agent conversation viewer (Codex D, 5 pts)
**What to build:**
- **The K5 index:** writes go through `appendAgentMessage` in `lib/store.js`, using sync transaction operations (K4), plus a rebuild in `ready()`.
- **API:** `GET /api/audit/agent-messages` gains validated filters: `patientId`, `visitId`, `agent` (from or to), `kind`, `from` and `to` dates (at most 366 days apart), and `conversationId`.
  - A new `GET /api/audit/agent-conversations` lists the K5 rows, newest first, with cursor paging.
  - Both routes are admin or `audit-read` only, and both are audited (`agent_messages_read`, with the filter names and the count, never the values).
- **UI:** an "Agent conversations" tab in the History panel, for admins only.
  - The list shows the date, agent pair, patient, visit, initiator and outcome.
  - Opening one shows its messages in order as **escaped plain text**, with message IDs and hashes.
  - A chain-status banner comes from `verifyAgentMessages()`.
  - A broken chain shows the first broken row and writes an `agent_messages.chain_broken` alert audit event, once per broken row.

**Tests:**
- The filters, including rejection of invalid values.
- Paging.
- XSS: a message containing `<script>` renders as text.
- A tampered chain produces the banner and one alert.
- Non-admins get 403.
- Browser tests for the tab.

**Files:** `lib/store.js` (`appendAgentMessage`, `listAgentMessages` and new list or rebuild helpers only), `lib/storage/sqliteAuthority.js` (DDL and new transaction operations only), `lib/storage/authorityPort.js` (docs), `lib/auditHistory.js`, `lib/httpAudit.js`, `public/app.js` (History panel only), `public/styles.css` if needed, tests.

### #134 DB-01: Async authority port and shared contract suite (Codex E, 8 pts)
Implement the issue exactly (`gh issue view 134`).

**What to build:**
- **The async port:** `tx` operations return promises, and `read(work)` and `write(work)` accept async `work`.
  - The SQLite adapter must keep one transaction open across the awaits. Use `BEGIN IMMEDIATE`, run `await work(tx)`, then `COMMIT`, and on a throw run `ROLLBACK`.
  - Do this safely with node:sqlite's synchronous API: no other statement may interleave on the same connection while a transaction is open. Serialise transactions through an in-process mutex.
- **Callers:** every call site in `lib/store.js` and `lib/clinicBindingGuard.js` becomes `async (t) => { await t.op(...) }`.
- **Contract suite:** `test/storage-contract/*.test.js`, written once and run against an adapter factory, so #135 can add PostgreSQL. It covers:
  - atomicity and rollback on throw (including a throw after an await)
  - append-only rejection on every append-only table
  - request idempotency
  - event order and paging in both directions (#37)
  - leases and fencing
  - every hash-chain head (agent messages and the controlled-substance log)
  - catalog flags and acknowledgements
  - the crash hooks (`beforeCommit` and `afterCommit`)
  - mutual exclusion: two concurrent writes never interleave
- **No behaviour change:** every existing suite stays green.

**Files:** `lib/storage/sqliteAuthority.js`, `lib/storage/authorityPort.js`, `lib/store.js` (call sites only, no logic changes), `lib/clinicBindingGuard.js`, `test/storage-contract/` (new), and existing tests only where they call the authority directly.

## Integration (Claude)
1. Review each branch for bugs and edge cases. Send fixes back to the same worker.
2. Merge onto `r6/integration` in the order #72 → #82 → #35 → #54 → #134. When merging #134, convert #54's new transaction operations and call sites to async, and add them to the contract suite.
3. After each merge, run every suite, plus `actionlint` and the audit gate. At the end, also run `npm run test:docker` and `npm run test:archive`.
4. Fill in Results, push, open the PR, wait for CI (test, eval, docker and audit), merge, and close the five issues with evidence.

## Risks
- **#134 is broad.** Merging it last means its call-site conversion runs against the other four stories' code. The full suites, plus the new contract suite, are the safety net.
- **The async SQLite mutex** must not deadlock re-entrant calls, such as a store method calling another inside `write`. Workers must avoid nested `authority.write`. #134 will add a test that a nested call fails with a clear error instead of hanging.
- **#82's limiter key change** could let a stolen staff session evade the IP limit. That's acceptable, because sessions are already bound and audited, and the IP key still applies to anonymous traffic.

## Results
All five stories were built in parallel by Codex workers, test-first, each with an SDD folder under `specs/`. Claude validated each branch by running the suites and reviewing the code, then sent confirmed bugs back to the same worker. The stories were merged onto `r6/integration` in the order #82, #35, #54, #134, #72. #72 merged last because it was waiting on its review fix; it does not touch storage, so the order was safe.

| Check (merged branch) | Result |
|---|---|
| `npm test` (includes the new storage contract suite) | 1015/1015, plus 1 to-do (#131) |
| Clinical eval replay | 36/36 (capture 100%, safety 100%) |
| Rx eval replay | 24/24, every metric 1.0 |
| Browser suite (serial) | 33/33 |
| `npm run test:archive` | 16/16 |
| `npm run test:docker` | 19/19 |
| `actionlint` and audit gate | clean, pass |

**Review findings fixed before merge**
- **#72 (Medium, safety).** The catalog's livestock vocabulary mapped dog breeds to the wrong animal: "Pit bull" and "Bull Terrier" became cattle, and "Kids" became goat. Weak sex, age and production terms now count only when they are the entire value, so a breed name alone is refused and "Bull Terrier dog" is a dog.
- **#82 (Medium, security).** `TRUST_PROXY` accepted `/0` subnets (trust everyone), which re-enabled `X-Forwarded-For` spoofing. These are now refused at startup.
- **#82 (Low).** A blank `TRUST_PROXY` stopped startup. It now means no trust.

**Approved deviations**
- **#72.** The species refusal has its own 422 mapping, with the issue's message. The `unsupported-hedgehog` Rx eval now exercises the real pre-model refusal; recordings and thresholds are unchanged.
- **#134.** `lib/workflowAudit.js` and `lib/deliveryOutbox.js` now await lease operations, with no logic changes.
- **#35.** Browser runs inside the worker hit Chrome contention from five parallel workers. Claude reran the suite serially, and it is green.

**Integration changes by Claude**
- #54's five transaction operations were converted to the async port:
  - `agentConversationContext` awaits its lookups.
  - The rebuild and the startup hook await every operation.
- They are registered in `AUTHORITY_TX_METHODS`, with promise and behaviour tests added to the contract suite.

**Decisions recorded (#35)**
- No credit balances; refunds need a later story.
- No per-role discount limit yet.
- The office charge is based on the gross vet fee.

