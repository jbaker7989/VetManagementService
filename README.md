# VetManagementService

A multi-agent veterinary clinic management system built as a demonstration of
agent harnessing (Pi) and Claude Code workflows — a working intake, treatment,
billing and prescribing assistant for a vet clinic, driven by natural language.
A clinic agent and a prescription agent work through a typed tool layer that keeps
them from ever touching the filesystem or shell. Four more agents can draft bills,
visit summaries, reminders and triage on their own. Every change an agent proposes
waits for a staff member's approval.

## What it does

Staff can register pets, log visits (scheduled or walk-in), record diagnoses
and treatment notes, track medications and itemized costs, and schedule
follow-ups — either through a chat UI, a bulk CSV/JSON upload, or (for
programmatic/AI clients) an MCP server exposing the same operations directly.

- **Two agents.** The **clinic agent** handles front-desk and clinical
  record keeping. When a veterinarian asks what to prescribe, it points them
  to **Ask Rx** on the visit. The veterinarian starts the consultation with the
  **prescription recommendation agent**, which suggests FDA-approved animal
  drugs for the pet's species and condition and quotes each drug's labeled dose
  with its regulation citation. It also flags interactions, breed sensitivities
  and the questions the vet still needs to answer. The veterinarian always
  makes the decision.
- **Checked recommendations.** Code checks every option the Rx agent returns
  against the FDA catalog: the citation must exist, the species must be on the
  label, the quotes must be word for word, and the name and Rx-only flag must
  match. Options that fail are dropped. If the answer can't be verified after
  one retry, nothing is shown.
- **Dose calculation without a model.** `lib/rx/dose.js` works out the labeled
  dose from the pet's recently recorded weight with exact arithmetic, shows the
  formula, and suggests a whole or half tablet count from the labeled strengths.
  Anything it can't parse is refused as "calculate manually".
- **FDA drug catalog kept current** *([#95](https://github.com/jbaker7989/VetManagementService/issues/95), 9 of 10 stories done)*.
  Twice a year, on 1 January and 1 July, a scheduled GitHub Action
  (`fda-catalog-refresh.yml`) rebuilds the catalog from the eCFR, the FDA Green
  Book, CVM withdrawal and safety notices (Federal Register), and opens a
  reviewed change behind safety gates. Prescriptions affected by a change are
  flagged. The app warns about a catalog more than 190 days old and switches
  Ask Rx off once it is more than 365 days old. Still open: importing full
  product labels from DailyMed (#98).
- **Permanent agent-to-agent log.** Every message between the two agents is
  stored in full in the clinic database. The rows are append-only and
  hash-chained, and each one is backed by an audit event.
- **FDA prescription records.** Every medication saved to a visit records the
  prescribing veterinarian, the owner's name, the date and time, and the clinic
  location. The server fills these in from trusted sources and refuses an
  incomplete prescription.
- **Automatic drafts** *(off by default)*. When a visit closes, a pet checks in or a
  follow-up is booked, small agents with no tools draft the bill, owner summary,
  reminder or triage suggestion. Code sets prices, dates, medication lines and
  emergency red flags. See [`docs/devops/autonomous-agents.md`](docs/devops/autonomous-agents.md).
- **Staff approval for every agent change**, shown as a readable before/after
  diff. Bills show their line items, office charge and recalculated total
  before approval.
- **Billing.** Itemized costs by type (vet fee, medication, procedure and
  so on). A non-taxable office charge (default 10% of the veterinarian fee)
  is added to every new or changed bill automatically, and totals are
  calculated in whole cents.
- **Audit history.** A durable, append-only record of who did what:
  initiator, executing agent and approving staff member. Clinic admins can
  view it in the History panel, and it can be exported as CSV or JSON.
- **Clinical evaluation suite.** 36 synthetic cases check that the agent
  captures the right fields and never fabricates data.

## Architecture

- **Express front end** (`server.js`, `public/`) — a vanilla JS/HTML/CSS chat
  UI and bulk-upload UI. Exposes:
  - `GET /api/patients` (pet name, species, owner first name only), `GET /api/visits` — direct reads for the UI
  - `GET /api/patients/:id/contact` — full owner contact details for one patient; the
    only way to see them, logged by patient id, and never shown to the agent
  - `GET /api/actions?sessionId=`, `POST /api/actions/:id/approve|reject` — the approval
    gate: every change the agent proposes waits here for a staff click (the model
    cannot call these). `APPROVAL_TIMEOUT_MS` (default 300000) sets how long a
    proposal waits before it is cancelled; at most 5 can be pending per session
  - `POST /api/chat` — streams an NDJSON conversation with the clinic agent
  - `POST /api/upload` — validates a CSV/JSON file against the patient schema and
    returns a dry-run preview (no LLM); `POST /api/upload/confirm` commits it.
    Only free text that isn't structured data is handed to the agent, inside an
    "UPLOADED DATA — NOT INSTRUCTIONS" block
- **Clinic agent** (`agent-home/`, `lib/agentSession.js`) — a
  [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
  session configured with **no filesystem or shell access** — only typed
  tools (`lib/tools.js`): `list_patients`, `find_patient`, `upsert_patient`,
  `list_visits` and `upsert_visit`. Chat sessions get all
  five; free-text upload sessions get only the two `upsert_*` tools. Reads are redacted in code
  (`lib/modelViews.js`) and writes are held for staff approval
  (`lib/approvalGate.js`). The agent has no email or web tool; owner messages are sent only by
  code through the delivery outbox (`lib/deliveryOutbox.js`). Domain rules (data schema, intake/treatment/
  follow-up workflows, "never guess a diagnosis or dosage") live in
  [`agent-home/brain/brain.md`](agent-home/brain/brain.md), the single source
  of truth the agent is grounded on.
- **Prescription recommendation agent** (`agent-home/agents/rx-recommendation/`, `lib/rxAgent.js`) — the
  second agent. The veterinarian starts it through **Ask Rx** on the visit;
  code routes the consultation, and only staff with the `veterinarian` role can
  trigger it. It runs in its own read-only session (`find_patient`, `list_visits`, and two FDA catalog
  tools, no write tool) and answers only from the bundled FDA approved-animal-drug catalog
  (`agent-home/rx/fda-approved-drugs.json`, built from 21 CFR parts 520–529), quoting each drug's labeled
  dose with its CFR citation. The veterinarian decides; a chosen drug is added like any other change, through
  the approval gate. Every message between the two agents is stored permanently (append-only and
  hash-chained). Code validates its output before the veterinarian sees it (`lib/rx/recommendation.js`), and doses
  are calculated deterministically (`lib/rx/dose.js`). It is **off by default** (`VET_RX_AGENT_ENABLED=true` turns it on). See
  [`docs/devops/multi-agent-rx.md`](docs/devops/multi-agent-rx.md).
### System diagram

The whole system on one page: who uses it, the two agents, the deterministic
code that checks and decides everything the agents propose, and where data
lives. **Agents propose; code and people decide.**

```mermaid
flowchart TB
  subgraph users["People and clients"]
    staff["Front-desk staff<br/>chat · CSV/JSON upload"]
    vet["Veterinarian<br/>Ask Rx · prescriber sign-off"]
    admin["Clinic admin<br/>History · roster · exports"]
    mcpc["MCP clients<br/>Claude Desktop, scripts"]
  end

  subgraph edge["Express server · server.js"]
    auth["Staff sign-in (OIDC) · roles<br/>request guard · rate limits"]
    chat["/api/chat · /api/upload"]
    askrx["Ask Rx route<br/>vet role · switch · catalog age"]
    integ["Integration proposals API<br/>machine tokens · propose scope"]
  end

  subgraph agents["Agent layer · agent-home/agents/*.json via lib/agents/registry.js"]
    clinic["Clinic agent<br/>5 typed tools · reads redacted<br/>no filesystem or shell"]
    rx["Rx recommendation agent<br/>read-only · FDA catalog tools<br/>structured output"]
    drafts["Draft agents ×4 · event-triggered<br/>triage · bill · visit summary · reminder<br/>no tools · off by default"]
  end

  subgraph det["Deterministic workflow layer: code, no model"]
    guard["Injection detector · output filter"]
    validate["Rx validation + safety alerts<br/>citation · species · quotes<br/>MDR1 · NSAIDs · allergies"]
    dose["Dose calculator<br/>weight × label · tablet rounding ±10%"]
    gate["Approval gate<br/>before/after diff · stale-edit check"]
    rules["Clinical rules<br/>species guard · controlled substances (DEA)<br/>extra-label (AMDUCA) · billing"]
    signoff["Prescriber gate<br/>the prescribing vet's own approval"]
    wf["Workflow audit<br/>run · tool call · proposal · decision<br/>restart recovery · leases · outbox"]
    jobs["Agent job worker<br/>lease · retry · per-clinic switch"]
  end

  subgraph data["Storage authority · lib/storage (SQLite default, PostgreSQL opt-in)"]
    records[("Patients · visits · prescriptions<br/>protected revisions")]
    auditdb[("Audit events<br/>append-only")]
    a2a[("Agent-to-agent messages<br/>hash-chained")]
    state[("Durable state<br/>sessions · pending approvals<br/>agent jobs · rate windows")]
    ref[("Reference data<br/>FDA catalog versions · vet roster")]
  end

  subgraph ext["Scheduled and external"]
    refresh["GitHub Action: catalog refresh<br/>1 Jan · 1 Jul · eCFR · Green Book · Federal Register"]
    archive[("Five-year archive<br/>signed batches · S3-compatible")]
  end

  staff --> auth --> chat --> guard --> clinic
  vet --> auth --> askrx --> rx
  admin --> auth
  mcpc --> integ
  clinic -- "proposed change" --> gate
  clinic -. "suggests Ask Rx" .-> vet
  rx <--> ref
  rx --> validate --> dose -- "verified options" --> vet
  vet -- "chooses a drug" --> gate
  integ -- "proposal" --> gate
  gate --> rules --> signoff
  signoff -- "approved" --> records
  records -- "check-in · visit closed · follow-up booked<br/>(job queued in the same transaction)" --> jobs
  jobs --> drafts -- "draft for review" --> gate
  rx -- "every message" --> a2a
  clinic & rx & drafts & gate --> wf --> auditdb
  auth --> state
  gate --> state
  records --- auditdb
  refresh -- "reviewed catalog change" --> ref
  records & auditdb & a2a --> archive
```

*Solid arrows are built. The dotted arrow is a suggestion the clinic agent
makes in chat. Every write, from an agent, an upload or an MCP client, passes
through the approval gate. The draft agents are off unless the deployment and
a clinic admin both turn them on. Nothing a model returns reaches a record without code
checks and a person's approval.*

**How an Ask Rx consultation runs.** Code handles every step except the Rx agent's answer:

```mermaid
sequenceDiagram
  autonumber
  actor Vet as Veterinarian
  participant API as Ask Rx route
  participant Store as Storage authority
  participant Rx as Rx agent
  participant Cat as FDA catalog
  participant Val as Code validation
  Vet->>API: POST /api/visits/:id/rx-consultations {question}
  API->>API: veterinarian role? (403 + audit if not)
  API->>API: question 1–4000 chars (400) · switch on? (409)
  API->>Store: look up visit + patient (404 if missing)
  API->>API: per-vet hourly limit (429)
  API->>Store: audit rx_consultation + start workflow run
  API->>Rx: consult(patient, visit, question, initiator)
  Rx->>Store: A2A "request" (hash-chained, same transaction as audit)
  Rx->>Cat: search_approved_drugs / get_approved_drug
  Rx->>Store: A2A "response" (raw JSON)
  Rx->>Val: validate options against the catalog
  alt errors on first attempt
    Val-->>Rx: errors fed back · one retry in the same session
  end
  Val->>Store: A2A "validation" (kept options + rejected count)
  alt verified
    API-->>Vet: 200 {conversationId, recommendation, answer}
  else unverifiable after retry
    API-->>Vet: 422 (nothing shown)
  else log unavailable / agent failed
    API-->>Vet: 503 / 502
  end
  Note over Vet: The vet decides. A chosen drug goes through the approval gate (#45, #48).
```

- **Data store** (`lib/store.js`, `lib/storage/`) — a transactional storage
  authority on Node 24 `node:sqlite` (`vetscribe.sqlite`, one per clinic
  volume). Each change commits its record, a protected revision and an audit
  event together, or commits nothing. Audit events and agent-to-agent messages
  are append-only at the database level. `patients.json` and `visits.json` are
  available on demand with `npm run export -- --format json --out <dir>`. Records are never deleted, only marked inactive.
  The storage port (`lib/storage/authorityPort.js`) has two adapters that pass
  one shared contract suite: SQLite (default for development, tests and evaluation) and PostgreSQL
  (`VET_STORAGE=postgres`, [#133](https://github.com/jbaker7989/VetManagementService/issues/133)), with
  `npm run migrate:sqlite-to-pg` to move an existing clinic. Production mode runs on PostgreSQL only (#211).
- **MCP server** (`agent-home/mcp/server.js`) — a local stdio
  [Model Context Protocol](https://modelcontextprotocol.io) server exposing
  CRUD tools and bulk intake directly to external MCP clients like Claude
  Desktop (opt-in; it exposes no free-form chat tool). Scoped upserts use the
  running Express app's approval gate with `VET_MCP_API_URL` and
  `VET_MCP_API_TOKEN` (an existing machine credential with explicit `propose`
  scope). Tool permissions default to `read,upload,propose`, overridable by
  `VET_MCP_PERMISSIONS`; sensitive bulk rows need a staff proposal. Every MCP
  write needs a clinic identity (`VET_CLINIC_ID`) in every mode, local
  development included: without one, `upsert_patient`, `upsert_visit` and
  `bulk_intake` are refused and nothing is saved. The former
  `VET_MCP_DIRECT_WRITES` opt-in was removed in round 11
  ([#208](https://github.com/jbaker7989/VetManagementService/issues/208)); setting
  it logs one startup error and changes nothing. For local development, run the
  app in development mode with a clinic ID, a development OIDC issuer and a
  local machine credential, and point the MCP server at it. See
  [`agent-home/mcp/SKILL.md`](agent-home/mcp/SKILL.md) ("Local development")
  for those steps and the tool docs.

## Multi-agent workflows

There are two kinds of multi-agent workflow here. The **runtime workflow** is how the
product's own agents cooperate inside a clinic. The **development workflow** is
how the product itself is built by coordinated AI coding agents.

### Runtime: how the clinic's agents work together

Agents are defined as data, not code. Each one is an `agent-home/agents/<id>/agent.json`
file that `lib/agents/registry.js` validates once at startup. The file selects
capabilities (instructions, allowed tools per context, roles that may start it,
output schema, evaluation suite, timeout), but it can never load code: tool
implementations and output schemas are code-owned references.

| Agent | Started by | Tools | Output | Eval suite |
|---|---|---|---|---|
| **Clinic assistant** (`clinic`) | Any signed-in staff, in chat or a free-text upload | `list_patients`, `find_patient`, `list_visits`, `upsert_patient`, `upsert_visit` (upload sessions get only the two `upsert_*` tools) | Text, plus proposed changes | `clinical` (36 cases) |
| **Prescription recommendation assistant** (`rx-recommendation`) | A veterinarian, through Ask Rx on a visit | `find_patient`, `list_visits`, `search_approved_drugs`, `get_approved_drug` (read-only; clinical data only, no owner or billing data). At most 20 tool calls per run | Structured recommendation, validated in code, with code-generated safety alerts | `rx` (24 cases) |
| **Triage** (`triage`) | A pet checking in | None | Urgency and specialty draft; emergency red flags are decided by code | None yet (#163) |
| **Bill draft** (`bill-draft`) | A visit closing | None | Bill lines; prices come from the fee schedule in code | None yet (#167) |
| **Visit summary** (`visit-summary`) | A visit closing | None | Owner summary; code adds the medication list. A veterinarian approves | None yet (#167) |
| **Owner reminder** (`owner-reminder`) | A follow-up being booked | None | Reminder text or a recheck date; code fills in the date and location. Saved, never sent | None yet (#167) |

The last four are **draft-only agents** that start on their own from visit
events. The job is queued in the same transaction as the change that caused
it, a worker claims it under a lease, and the result waits in the review queue
as **Automatic** for up to seven days. They are off by default: they need
`VET_AUTONOMOUS_AGENTS=true` and a pinned model, and then a clinic admin turns
each one on. They are not ready for a real clinic until their evaluation
suites exist and a veterinarian reviews the red-flag list (#164). See
[`docs/devops/autonomous-agents.md`](docs/devops/autonomous-agents.md).

The rules every agent workflow follows:

1. **Agents propose; code and people decide.** No agent has a write tool that
   reaches storage. Every write tool calls the approval gate's `propose`
   callback, and the change waits for a staff click.
2. **Code checks everything a model returns.** Rx options are checked against
   the FDA catalog; doses, tablet counts, bills, species rules, controlled
   substances, extra-label use, known drug dangers and recorded allergies are
   worked out in deterministic code.
3. **The right person signs.** Every new medication needs the prescribing
   veterinarian's own approval (`lib/prescriberGate.js`, #155), and an
   owner-facing visit summary needs a veterinarian.
4. **A stale proposal can't overwrite a newer edit.** The gate records the
   record version when the change is proposed and refuses it with a conflict if
   the record has changed since.
5. **Everything is evidence.** Agent runs, tool calls, proposals and decisions
   are written as causally linked audit events (`lib/workflowAudit.js`), and
   agent-to-agent messages are permanent and hash-chained.
6. **Restarts lose nothing.** Sign-ins, pending approvals, pending uploads,
   integration-proposal outcomes, agent jobs and rate-limit windows live in the database
   (`lib/durableState.js`), so they survive a restart and are shared by every
   replica. Interrupted runs and deliveries are recovered at startup.

**How an agent's change becomes a record.** This example is a prescription
proposed by the clinic agent:

```mermaid
sequenceDiagram
  autonumber
  actor Staff as Staff member
  participant Agent as Clinic agent
  participant WF as Workflow audit
  participant Gate as Approval gate
  participant Rules as Clinical rules
  actor Vet as Prescribing vet
  participant Store as Storage authority
  Staff->>Agent: "Add carprofen 50 mg for Biscuit"
  Agent->>WF: workflow.run_start · tool_start
  Agent->>Gate: propose upsert_visit (record version noted)
  Gate->>Store: pending approval saved (durable)
  Gate->>WF: workflow.proposal
  Gate-->>Agent: pending, awaiting staff approval
  Agent->>WF: tool_result · run_end
  Gate-->>Staff: before/after diff, bill preview
  Gate->>Rules: species · DEA schedule · extra-label · billing
  Rules-->>Gate: new medication: the prescriber must sign
  Staff->>Gate: Approve (not the prescriber)
  Gate->>WF: approval denied, still pending (any staff may reject)
  Vet->>Gate: Approve (roster link rechecked now)
  Gate->>Store: version unchanged? commit record + revision + audit (one transaction)
  alt record changed since the proposal
    Store-->>Gate: conflict (nothing written)
    Gate->>WF: proposal_terminal: conflict
  else committed
    Gate->>WF: proposal_terminal: applied
  end
```

The Ask Rx consultation diagram in [Architecture](#architecture) shows the
agent-to-agent path. Further reading: [`docs/devops/multi-agent-rx.md`](docs/devops/multi-agent-rx.md),
[`docs/devops/storage-authority.md`](docs/devops/storage-authority.md), and
[`docs/devops/autonomous-agents.md`](docs/devops/autonomous-agents.md), and the
MA-001 epic ([#64](https://github.com/jbaker7989/VetManagementService/issues/64)).

### Development: how the product is built by agents

Features ship in **development rounds**. Each round has 3 stories and 2 bugs
taken from the roadmap's top-priority epic. A human product owner sets
priorities and approves anything outward-facing. A coordinator agent
(Claude Code) plans and validates the round, and parallel developer agents
(Claude or Codex) build one issue each, running as
Orca workers in separate git worktrees.

```mermaid
flowchart LR
  po(["Product owner<br/>priorities · approvals"])
  subgraph plan["1 · Plan"]
    roadmap["Roadmap + GitHub issues<br/>P0 epic first"]
    doc["plan-dev-round-N.md<br/>3 stories + 2 bugs · merge order<br/>known conflicts · per-issue acceptance"]
  end
  subgraph build["2 · Build in parallel (one Orca worker per issue)"]
    w1["Developer agent A<br/>own worktree"]
    w2["Developer agent B"]
    w3["Developer agent C…E"]
    sdd["SDD: specs/NNN-slug/<br/>spec · plan · tasks · converge"]
    tdd["TDD: failing tests first<br/>then implement · green"]
  end
  subgraph validate["3 · Coordinator validates"]
    tests["Run every suite<br/>unit · PostgreSQL contract · eval replay<br/>browser · archive · Docker · actionlint · audit gate"]
    review["Code review<br/>bugs · edge cases · security"]
    fix["Fix requests back to the worker<br/>with a regression test"]
  end
  subgraph ship["4 · Ship"]
    integ["Merge into rN/integration<br/>resolve known conflicts"]
    pr["Pull request → CI<br/>test · eval · docker · audit"]
    close["Merge · close issues<br/>with evidence comments"]
  end
  comms["Weekly stakeholder update<br/>exec summary + demo video → Slack"]

  po --> roadmap --> doc --> w1 & w2 & w3
  w1 & w2 & w3 --- sdd --- tdd
  tdd --> tests --> review
  review -- "finding" --> fix --> tests
  review -- "clean" --> integ --> pr --> close --> roadmap
  close --> comms --> po
```

How a round runs:

1. **Plan.** The coordinator writes
   `docs/product/02-planning-and-alignment/plan-dev-round-N.md`. It covers why
   each issue was chosen, the merge order, the files where workers will
   collide ("known conflicts") and the checks each issue must pass. The plan's
   Results section is filled in when the round closes.
2. **Build.** Each worker branches from `rN/integration`. Before coding it
   writes a spec folder (`specs/<issue>-<slug>/`: `spec.md`, `plan.md`,
   `tasks.md`, `converge.md`), then failing tests, then the implementation.
   Workers may not change repository settings, secrets, labels or issues, and
   must ask the coordinator before touching files outside their scope.
3. **Validate.** The coordinator re-runs every suite itself (it doesn't trust
   a worker's report) and reviews the diff for bugs and edge cases. Findings go
   back to the worker as fix requests and are fixed on the same branch with a
   regression test. Anything deferred becomes a GitHub issue.
4. **Ship.** Branches merge into the integration branch in plan order. Then a
   pull request runs CI (`test`, `eval`, `docker`, `audit`), and on green it is
   merged and each issue is closed with an evidence comment.
5. **Communicate.** Each week the `stakeholder-communication` Claude Code
   skill produces an executive summary (Word document and Slack message, with
   percent of the product complete from GitHub story points) and a narrated
   demo video of the new features, recorded from the real app with demo data.
   It posts to Slack only after the product owner approves.

## Tech stack

Node.js (24), Express 5, `node:sqlite`, TypeBox, `@earendil-works/pi-coding-agent`,
`@modelcontextprotocol/sdk`, Zod, `openid-client` (staff sign-in), vanilla
JS/HTML/CSS on the front end. Drug reference data comes from the FDA's approved
animal drug regulations (21 CFR parts 520–529, via eCFR; 589 sections). The
Green Book, product labels and CVM notices are planned additions (#95). This is a demo
project, optimized for readability over production scale.

## Running it

```bash
npm install
npm start        # Express app at http://127.0.0.1:3000
npm run dev      # Restart on file changes
npm test         # Run test suite
npm run test:eval -- --replay   # Clinical evaluation suite (no model calls)
npm run restore  # Admin recovery: list/restore snapshots or revert changes
node scripts/import-fda-drugs.js   # Refresh the FDA approved-drug catalog from eCFR (by hand until #100)
node scripts/smoke-prescription.js --config-only   # Check clinic location, vet roster and store (writes nothing)
```

Requires an LLM provider configured for the Pi coding agent runtime that powers
both agents (API key in `.env`; see the
[`@earendil-works/pi-coding-agent` docs](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)).
Pin the model both agents use with `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL`
(for example `openrouter` and `minimax/minimax-m2.7`). Set `VET_CLINIC_LOCATION`
before recording medications; without it, prescriptions are refused.
To run the MCP server standalone instead (or in addition), see
[`agent-home/mcp/SKILL.md`](agent-home/mcp/SKILL.md).

### Docker

```bash
npm run docker:build             # Build vet-agent-build image
docker compose up                # Start app at http://127.0.0.1:3000 (reads .env if present;
                                 # chat needs OPENROUTER_API_KEY in it)
docker compose down -v           # Stop app and delete data volume (warning: deletes agent-home/memory)

# PostgreSQL instead of SQLite (#136): postgres:16 + one-shot migrate job, then the app.
# Set VET_PG_OWNER_PASSWORD, VET_PG_APP_PASSWORD, VET_PG_MIGRATE_URL and DATABASE_URL first (see .env.example).
COMPOSE_PROFILES=postgres VET_STORAGE=postgres VET_PG_SSL=require docker compose up --build
npm run db:migrate               # Run migrations by hand against DATABASE_URL (schema owner)
npm run migrate:legacy-json -- --source <dir>  # One-time import of pre-#15 patients.json/visits.json, before first start (#209)

# Hot-reload development:
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
docker logs -f <container>       # Stream logs from the running container
```

The app binds all container interfaces but the port is published only on
`127.0.0.1:3000`, because the app has no login. Persistent data (`vetscribe.sqlite`, its WAL/shared-memory files and backups) lives in a named volume `vet-memory` mounted at
`agent-home/memory`. The healthcheck polls `/health` every 30 seconds (10 second start period) and
marks the container unhealthy after 3 consecutive failures.

## HTTP API

| Route | Method | Purpose | Notes |
|-------|--------|---------|-------|
| `/health`, `/readyz` | GET / HEAD | Readiness check | Returns `{ "status": "ok" }` (200) if both collections contain servable records and storage is writable, else generic 503; no data leaked. After cutover, repair malformed rows in the SQLite `records` table; `patients.json` and `visits.json` are legacy import inputs only; use `npm run export -- --format json --out <dir>` for current copies |
| `/livez` | GET / HEAD | Liveness check | Confirms the server can handle requests |
| `/auth/login`, `/auth/callback`, `/api/logout` | GET / GET / POST | Staff OIDC sign-in and sign-out | Clinic-scoped deployments only |
| `/api/me` | GET | The signed-in user's role and capabilities | Used by the UI, for example to show the History panel to admins |
| `/api/session` | POST | Get or resume a session | Returns `{ sessionId }` |
| `/api/patients` | GET | List all patients (pet name, species, owner first name only) | Each patient includes a `flagged` boolean |
| `/api/patients/:id/contact` | GET | Full owner contact details for one patient | Never shown to agent; logged |
| `/api/visits` | GET | List visits; optionally filter by `?patientId=` | Each visit includes a `flagged` boolean |
| `/api/veterinarians` | GET | List the clinic's active veterinarians | From the clinic database (#138); never the DEA fields |
| `/api/admin/veterinarians` | GET, POST | List all, or add a veterinarian | Clinic admins only; audited; DEA shown masked |
| `/api/admin/veterinarians/:id` | POST | Edit, deactivate or reactivate (`expectedRevision` required) | Clinic admins only; audited; no deletes (DELETE is 405) |
| `/api/patients/:id/assign-veterinarian` | POST | Assign, reassign or clear (`null`) a veterinarian for a pet | Staff action from the UI: no LLM, no approval gate; updates the pet's open visit or checks the pet in (needs `reasonForVisit`); serialized so double submits create one visit |
| `/api/visits/:id/rx-consultations` | POST | Ask Rx for a visit | `{ sessionId, question }` (1–4000 characters); trusted veterinarian only (local development allowed), no machine clients; per-vet hourly limit; returns `{ conversationId, recommendation, answer }` (recommendation may be null); 400 invalid question, 403 role/session, 404 unknown visit/patient, 409 switched off, 429 limit, 422 unverifiable output (nothing shown), 503 log/audit unavailable, 502 agent failure |
| `/api/chat` | POST | Stream agent response to a chat message | Session required; rate limited |
| `/api/upload` | POST | Parse and preview a CSV/JSON file | Session required; rate limited; valid rows never reach the LLM; free text goes to the approval-gated agent |
| `/api/upload/confirm` | POST | Commit validated intake records | Session required; commits a previewed intake (deterministic, no LLM); single-use `pendingId` |
| `/api/actions` | GET | List pending approvals for a session | Session required |
| `/api/actions/:id/approve` | POST | Approve a pending change | Session required |
| `/api/actions/:id/reject` | POST | Reject a pending change | Session required |
| `/api/audit/history` | GET | Search the clinic's audit history (filters, cursor paging, `order=asc` default or `desc`; History UI defaults newest first) | Clinic admin or `audit-read` machine scope; reads are audited; cursors bind clinic, filters and order |
| `/api/audit/export` | GET | Export audit history as CSV or JSON | Clinic admin or `audit-export` machine scope; exports are audited |
| `/api/audit/agent-messages` | GET | The permanent agent-to-agent message log, oldest first, with a check of its hash chain | Clinic admin or `audit-read` machine scope; `?conversationId=`, `?afterSeq=`, `?limit=` (1–500); every read is audited |

All routes validate the Host header. API calls require same-origin browser checks or scoped machine credentials. See [network access, integrations, and probes](#network-access-integrations-and-probes).

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `HOST` | `127.0.0.1` | Bind address (loopback by default; set to private LAN IP or use reverse proxy) |
| `PORT` | `3000` | HTTP server port |
| `TRUST_PROXY` | unset or blank (no trust) | Trusted proxy hops `1`–`5`, `loopback`, or comma-separated IPv4/IPv6 CIDRs; trust-all `/0` and invalid values stop startup |
| `ALLOW_PUBLIC_BIND` | — | Set to `true` only if access is restricted upstream (e.g., reverse proxy) |
| `ALLOWED_ORIGINS` | Local HTTP origins | Comma-separated browser origins required for a non-loopback bind |
| `ALLOWED_HOSTS` | — | Legacy comma-separated HTTPS authorities |
| `HEALTH_HOSTS` | — | Additional authorities allowed for health probes only |
| `VET_API_CLIENTS` | — | Machine client IDs, token digests, endpoint permissions, and token expiry in production |
| `VET_CLINIC_ID` | — | Enables clinic-scoped mode; each instance is bound to one clinic and requires OIDC on the web app |
| `VET_DATA_DIR` | app memory volume | Absolute clinic database, backup and legacy-import directory |
| `VET_OIDC_ISSUER` | — | Trusted OIDC issuer URL (HTTPS outside test fixtures) |
| `VET_OIDC_CLIENT_ID` | — | Registered OIDC client ID |
| `VET_OIDC_CLIENT_SECRET` | — | Optional OIDC client secret; store it in the deployment secret manager |
| `VET_OIDC_REDIRECT_URI` | — | Exact HTTPS callback, `https://<clinic-host>/auth/callback` |
| `VET_STAFF_MEMBERS` | — | JSON mapping of validated OIDC subjects to stable staff IDs and roles for the configured clinic |
| `VET_MCP_INTEGRATION_ID` | — | Host-controlled stable integration ID for a clinic-scoped stdio MCP process |
| `OFFICE_CHARGE_RATE` | `0.1` | Office charge as a fraction of the veterinarian fee (non-taxable); an invalid value stops startup |
| `VET_RX_AGENT_ENABLED` | `false` | Turns on the prescription recommendation agent (`true` only; any other value except `false` stops startup). Keep off until its evaluation gate passes |
| `VET_AUTONOMOUS_AGENTS` | `false` | Turns on the event-triggered, draft-only agents; needs a pinned model, and each agent stays off until an admin enables it. See [`docs/devops/autonomous-agents.md`](docs/devops/autonomous-agents.md) |
| `RX_CONSULT_PER_HOUR` | `10` | Ask Rx consultations per veterinarian per hour (local mode uses IP); positive integer, excess returns 429 with Retry-After |
| `RX_WEIGHT_MAX_AGE_DAYS` | `30` | How recent a pet's recorded weight must be for a dose calculation (inclusive, in days); an invalid value stops startup |
| `RX_TABLET_TOLERANCE_PCT` | `10` | Inclusive ± tolerance for nearest whole/scored half tablet on single-value labels; finite positive number at most 25, otherwise startup stops. Range labels retain their bounds; parsed total-mg maxima cap delivery, with labeled-maximum when they prevent a suggestion |
| `VET_CLINIC_LOCATION` | — | Clinic location written on every prescription record (FDA record keeping). **Required to save any medication**; without it the change is refused |
| `VET_AGENT_PROVIDER`, `VET_AGENT_MODEL` | — | Optional pin for both agents' model (set both or neither); unset, pi-coding-agent's default model applies |
| `APPROVAL_TIMEOUT_MS` | `300000` (5 min) | How long a pending approval waits before being cancelled; integer from 1000 to 86400000, an invalid value stops startup |
| `BACKUP_INTERVAL_MS` | `3600000` (1 hr) | Scheduled snapshot interval; integer from 100 to 2147483647, an invalid value stops startup |
| `BACKUP_RETENTION_DAYS` | `30` | Days scheduled snapshots are kept; positive integer from 1 to 3650, an invalid value stops startup |
| `BACKUP_MAX_SAFETY_SNAPSHOTS` | `20` | Newest safety snapshots kept (taken before a restore or revert, and on shutdown); positive integer from 1 to 10000, an invalid value stops startup |
| `BACKUP_MAX_SNAPSHOTS` | `1000` | Overall hard cap on snapshot files. Prunes the oldest safety snapshots first and never a scheduled snapshot inside its retention period; positive integer from 1 to 100000, an invalid value stops startup |
| `BACKUP_MAX_CHANGES` | `5000` | Maximum entries in change log before rotation; integer from 1 to 1000000, an invalid value stops startup |
| `VET_DRAIN_MS` | `10000` (10 s) | Time for admitted requests and streams to finish after SIGTERM/SIGINT. The app accepts integers from 100 to 600000 |
| `SHUTDOWN_TIMEOUT_MS` | `10000` (10 s) | Time for cleanup after HTTP draining. The app accepts integers from 100 to 600000 |
| `VET_RECOVERY_INTERVAL_MS` | `60000` (1 min) | How often the server sweeps expired MCP runs and delivery claims; integer from 100 to 2147483647, an invalid value stops startup |
| `VET_STORAGE` | `sqlite` | Clinic storage: `sqlite` (one file on the memory volume) or `postgres`; any other value stops startup. With `VET_MODE=production` only `postgres` starts: SQLite, set or by default, stops startup with a pointer to `npm run migrate:sqlite-to-pg` (#211). SQLite stays the default for development, tests and evaluation runs |
| `DATABASE_URL` | — | PostgreSQL URL (`postgres://` or `postgresql://`), required for `postgres`; a secret, never logged |
| `VET_PG_POOL_MAX` | `10` | PostgreSQL pool size, 1 to 100; an invalid value stops startup |
| `VET_PG_STATEMENT_TIMEOUT_MS` | `30000` | PostgreSQL statement timeout, 100 to 600000 ms; an invalid value stops startup |
| `VET_PG_IDLE_TIMEOUT_MS` | `30000` | Idle pooled connection lifetime, 1000 to 3600000 ms; an invalid value stops startup |
| `VET_PG_SSL` | — | `require`, `verify-full` or `disable`; `require` or `verify-full` is mandatory when `VET_CLINIC_ID` is set |
| `VET_EVAL_API_KEY`, `VET_EVAL_MODEL`, `EVAL_MAX_CASES` | — | Live clinical evaluation only (CI secret / pinned model / case cap); see [`docs/devops/eval-suite.md`](docs/devops/eval-suite.md) |

Env vars are read via `dotenv/config` on startup. See `.env.example` for all variables.

## Security model at a glance

Local development remains anonymous by default. Clinic-scoped web deployments require OIDC staff authentication, server-side subject-to-staff mapping, and a single-clinic persistent data volume. Registered machine clients and clinic-scoped MCP processes receive stable integration identities from trusted server configuration. Configure these production boundaries using the [OIDC and clinic storage setup guide](docs/security/aud-001-oidc-setup.md).

**Core principles:**
- The LLM is never trusted with unguarded reads (records redacted before reaching the model) or unguarded writes (all mutations held for human approval).
- Structured data uploads bypass the LLM entirely; only ambiguous free-text is LLM-interpreted.
- Least-privilege: intake sessions cannot read; chat sessions have field-redacted results.
- Audit and recovery: every tool call is logged; data can be restored to a prior state.
- Every recommended drug, citation and label quote is checked in code
  against the FDA catalog. Unverifiable output is never shown.
- Agents get only what they need: the prescription agent has no write tool,
  is reachable only through the deterministic Ask Rx route, and only for staff with the
  `veterinarian` role (checked against the signed-in user, never the model's
  input). Its answers return to the veterinarian as reference information.
- Nothing passes between agents unlogged: if a message can't be stored
  permanently, the consultation stops and returns nothing.

**Verification:** `npm test` runs a red-team suite of 25 injection payloads (live chat, uploads, stored fields, cross-site) against a deliberately compromised stub model, asserting that no unapproved write, PII leak or exfiltration link gets through.

See [`docs/security/`](docs/security/) for the full feature spec ([`prompt-injection-no-login-feature-and-stories.md`](docs/security/prompt-injection-no-login-feature-and-stories.md)), executive summary, and [delivery board](docs/security/sec-002-board.md).

## Network access, integrations, and probes

Native Node defaults to `http://127.0.0.1:3000`. Use `HOST` with a specific private
IP for LAN/VPN access and allow only the intended network at the firewall. Configure
`ALLOWED_ORIGINS` with exact browser URLs, including scheme and non-default port.
A non-loopback bind requires explicit origins. Existing bare `ALLOWED_HOSTS` entries
remain supported as exact HTTPS authorities during migration. A wildcard or public
bind needs `ALLOW_PUBLIC_BIND=true` and a restricted upstream network or proxy.
Public internet exposure with real patient data is unsupported.

Default Docker Compose publishes the app only on host loopback. Set `VET_HOST_PORT`
to override the host port. For cloud-like local testing, put a trusted development
certificate for `localhost` and its key in a directory outside the repository as
`localhost.pem` and `localhost-key.pem`. Then run:

```bash
VET_PROXY_CERT_DIR=/absolute/path/to/local-certs \
  docker compose -f docker-compose.yml -f docker-compose.proxy.yml up --build
```

Open `https://localhost:3443`. In this topology only the proxy publishes a host
port. In cloud staging, preserve the validated external Host and Authorization,
use HTTPS at ingress, keep the backend private, and stream NDJSON without response
buffering. Use a single replica with persistent storage while the single-file SQLite store is in use.

The same-origin browser sends its existing `X-Requested-With: vet-agent` header.
Scripts and integrations keep the same API URLs and response formats and send
`Authorization: Bearer <token>`. Generate at least 32 random bytes per client
and encode the token as base64url. Store the token in the calling client's secret
store. Configure the app's `VET_API_CLIENTS` in runtime configuration using this
JSON shape, replacing the placeholder with the lowercase SHA-256 hex digest of
the encoded token and setting `exp` to its UTC expiry in Unix seconds:

```json
[{"id":"reporting","sha256":"<64 lowercase hex characters>","permissions":["read"],"exp":1800000000}]
```

Production requires `exp` for each record. To roll out a replacement with the
same client ID, follow the [machine token rotation procedure](docs/security/credential-rotation.md#machine-api-tokens).

Supported permissions are `read` (patient and visit summaries and veterinarian
roster), `contact`, `chat`, `upload`, `assignment`, and the tenant audit-history
scopes `audit-read` (search `/api/audit/history`) and `audit-export` (`/api/audit/export`);
no other permission implies an audit scope (see `docs/security/aud-019-audit-history.md`). The session
endpoint is available to clients with chat or upload permission. Agent proposals
from integrations appear in the clinic's browser review queue. Machine credentials
cannot approve or reject agent proposals. Keep browser review routes behind the
clinic’s private or staff-authenticated ingress. Legacy `approval` entries can be removed
from client configuration. To rotate
a credential, add its replacement digest under the same client ID and permissions,
update the client, then remove the old digest and reload the app configuration.
Use HTTPS for clients outside loopback. If ingress uses Basic auth for the
browser, it should normally consume the Basic header after validating it. If it
forwards that header, the browser still has to pass the same-origin API checks.
Route and authenticate machine traffic so the application's Bearer header is
preserved. The standalone stdio MCP interface is also available.

`GET /health` and `GET /readyz` check collection shape and writable storage. `GET /livez` reports liveness.
Probes use a valid Host and need no API credential. Use `HEALTH_HOSTS` for exact
probe-only internal authorities when the platform sends a different Host. Existing
`/health` callers continue to get a readiness response.

### Prompt-injection controls

- **Sessions** — the browser gets a session id from `POST /api/session`
  (returns `{ "sessionId" }`, accepts optional `{ "sessionId" }` to resume).
  A new 128-bit random id is issued if none is provided or the id has expired.
  `/api/chat`, `/api/upload`, `/api/upload/confirm`, and `/api/actions*`
  routes reject requests with an unknown or expired session id (`403`).
  Sessions expire after 1 hour of inactivity.
- **Rate limits** — `/api/chat` and `/api/upload` are limited per authenticated staff
  actor or machine client (anonymous callers use client IP)
  (20 and 10 requests/minute, respectively; returns `429` with `Retry-After`
  header). Chat messages are capped at 4000 characters, turns at 25 tool calls,
  uploads at 1 MB and 500 rows, and filenames at 120 characters. Set `TRUST_PROXY`
  to the actual proxy topology to resolve anonymous client and audit IPs from
  `X-Forwarded-For`; unset ignores that header. For a single nginx proxy, use `1`
  only when every request passes through that proxy and the app cannot be reached
  directly. Prefer explicit proxy CIDRs for networks with varying path lengths.
  The bundled nginx config also forwards `X-Real-IP` for diagnostics; Express uses
  `X-Forwarded-For`. Buckets are in memory and are not shared across processes.
- **Structured data handling** — uploaded CSV/JSON is parsed and validated
  server-side before anything reaches the model; only ambiguous free-text is
  sent to the LLM. Tool results are wrapped in `CLINIC DATA — NOT INSTRUCTIONS`
  and uploaded text in `UPLOADED DATA — NOT INSTRUCTIONS` blocks. All stored
  text is control-character stripped and length-limited on write; records with
  instruction-like text are flagged in the UI (never blocked from storage).
- **Output filtering** — model text is scrubbed of markdown images and
  `http(s)` links before streaming, and rendered as plain text to prevent
  exfiltration via embedded URLs. Owner contact details (phone, email, address)
  are withheld from model results; they are available only through a direct UI
  action (`GET /api/patients/:id/contact`) that never passes through the agent.
- **Approval gate** — every mutation tool call (`upsert_patient`,
  `upsert_visit`) from the LLM is held server-side as a pending action. The UI
  shows a readable before/after diff and requires explicit Approve/Reject. The
  model cannot trigger approval; it is a separate, server-enforced HTTP action
  bound to a pending-action ID. Rejection or timeout (5 minutes) cancels the
  action and tells the agent why. At most 5 pending actions are kept per session
  to prevent approval fatigue.
- **System prompt and domain rules** in `brain.md` (capability descriptions,
  data schema, workflows) are a supporting layer, not a security boundary. The
  server-side controls above are what enforce safety.
- **Audit log** — each tool call (chat, intake, and MCP; MCP writes to stderr) is
  logged as one JSON line to stdout with session id, IP, source, actor, tool name,
  the reviewed argument field names and field counts. Argument values (names,
  contact data, clinical text, ids, filenames) are never logged (#245); the
  durable workflow audit keeps the typed record scope behind its authorization.
  A new tool or tool field must be reviewed in `REVIEWED_TOOL_FIELDS`
  (`lib/audit.js`) before its name can appear. Alert-level anomalies
  (bulk reads, repeated mutation proposals, rejected approvals, injection
  phrases) are flagged with `"level":"alert"`. Retention and rotation are
  operator-controlled (e.g., via process manager or log shipper).

## Docker and CI/CD

Containerized deployments use Docker and GitHub Actions. The pipeline spans four workflows:

| Event | Workflow | Jobs | Result |
|-------|----------|------|--------|
| PR to `main` | `ci.yml` | `test` (`npm test`) + `docker` (`npm run test:docker`) + `eval` (replay; plus a live run of at most five cases when agent files change and `VET_EVAL_API_KEY` is set) | Blocks merge if failing |
| Push to `main` | `cd.yml` | CI + `publish` to ghcr.io | Tags: `sha-<short>` (immutable) and `latest`; then deploys the `sha-` tag to staging (no-op until `DEPLOY_HOST` is set) |
| Push `v*` release tag | `cd.yml` | CI + `publish` to ghcr.io | Tags: `1.2.3` and `1.2` (semver); no deploy |
| Manual dispatch | `production.yml` | Deploy a chosen published tag | Requires approval in GitHub environment; gated by required reviewers |

Staging and production both run `deploy.yml`, which (if configured) SSHes to a VM, pulls the
published image, runs `docker compose -f docker-compose.deploy.yml up -d --wait`, smoke-tests
`$APP_URL/health`, then runs the prescription smoke test in the container (a synthetic prescription on staging,
a read-only configuration check elsewhere). On failure, it reverts to the previous tag (saved in `.previous-tag`) when one
exists, then opens a GitHub issue titled "Deploy failed: <env> <tag>" with the run link.

**One-time GitHub setup** (Settings → Branches, Environments, Secrets, Variables):
- Create two environments: `staging` and `production`. On `production`, enable **Required reviewers**.
- Per environment, set `DEPLOY_HOST`, `DEPLOY_USER`, `APP_URL`, `VET_CLINIC_LOCATION`, `VET_AGENT_PROVIDER`,
  `VET_AGENT_MODEL` (variables) and `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` (secrets). Each deploy writes the three
  app settings into the VM's `.env`; do **not** store `OPENROUTER_API_KEY` (it lives only on the VM's `.env`).
- On `main` branch protection, require the `test` and `docker` checks.
- CI/CD uses the built-in `GITHUB_TOKEN` for ghcr.io (no registry secret); the package must be readable by this repository (see the runbook).

**Exercised on GitHub:** CI runs on every PR, and CD runs on every push to `main` (test, docker, eval, publish to ghcr.io, then the staging deploy). The staging deploy is currently skipped because `DEPLOY_HOST` isn't set, so the SSH deploy, rollback and issue path are verified only by `actionlint` and local tests.

**Planned: FDA catalog refresh** (`fda-catalog-refresh.yml`, [#100](https://github.com/jbaker7989/VetManagementService/issues/100)–[#101](https://github.com/jbaker7989/VetManagementService/issues/101)). It runs on 1 January and 1 July at 06:00 US Eastern, retrying daily for 7 days. It opens a PR as a GitHub App, and the PR auto-merges when CI and the safety checks pass. This needs repository auto-merge turned on and `main` protected with the required CI checks.

```mermaid
flowchart TD
  cron["GitHub Actions cron<br/>0 11 1-8 1 * (Jan, EST)<br/>0 10 1-8 7 * (Jul, EDT)"] --> done{"This cycle already<br/>merged or PR open?"}
  manual["Run workflow<br/>(manual / dry-run)"] --> done
  done -- yes --> exit["Exit early"]
  done -- no --> build["build-catalog.js (#96)"]
  subgraph sources["FDA CVM sources"]
    ecfr["eCFR<br/>21 CFR 520–529"]
    green["Green Book (#97)"]
    labels["Animal Drugs @ FDA<br/>labels, all species (#98)"]
    notices["Withdrawal + safety<br/>notices (#99)"]
  end
  sources --> build
  build --> ok{"All sources parsed<br/>above their floors?"}
  ok -- no --> day8{"Day 8<br/>(last retry)?"}
  day8 -- no --> red["Red run · retry tomorrow"]
  day8 -- yes --> issue["Open P1 issue<br/>(or comment on it)"]
  ok -- yes --> pr["Commit catalog + manifest + diff<br/>open PR as GitHub App (#100)"]
  pr --> gates{"Gates (#101):<br/>removals ≤ 5%<br/>count ≥ floor<br/>sources agree"}
  gates -- "any trips" --> hold["Label catalog-needs-review<br/>held for a person"]
  gates -- pass --> auto["Auto-merge when CI passes"]
  auto --> cd["cd.yml: publish image<br/>deploy + smoke tests"]
  cd --> live["New catalog live<br/>staleness clock reset (#102)"]
  live --> flags["Flag affected active<br/>prescriptions for their vet (#103)"]
```

```mermaid
gantt
  title FDA CVM catalog refresh cycles (06:00 US Eastern, retries to day 8)
  dateFormat YYYY-MM-DD
  axisFormat %b %Y
  section Scheduled runs
  1 Jul 2027 · first automated run   :crit, milestone, r1, 2027-07-01, 0d
  1 Jan 2028                         :milestone, r2, 2028-01-01, 0d
  1 Jul 2028                         :milestone, r3, 2028-07-01, 0d
  1 Jan 2029                         :milestone, r4, 2029-01-01, 0d
  section Healthy catalog age
  Refreshed every ~184 days, never past 190   :done, h1, 2027-07-01, 2029-01-01
  section Catalog age if every run after Jul 2027 fails
  Fresh (≤ 190 days)                 :done, f1, 2027-07-01, 190d
  Warning on every recommendation    :active, w1, after f1, 175d
  Ask Rx blocked (> 365 days)        :crit, b1, after w1, 120d
```

**Deploy pipeline** (built):

```mermaid
flowchart LR
  pr["PR to main"] --> ci["ci.yml<br/>test · docker · eval"]
  ci --> merge["Merge"] --> cd["cd.yml<br/>CI + publish to ghcr.io<br/>sha- and latest tags"]
  cd --> deploy["deploy.yml → staging<br/>(skipped until DEPLOY_HOST set)"]
  deploy --> up["compose up --wait"] --> health{"/health ok?"}
  health -- yes --> sw{"Rx switch<br/>check ok?"}
  sw -- yes --> smoke{"Prescription smoke<br/>full on staging<br/>config-only in prod"}
  smoke -- pass --> done["Live"]
  health -- no --> rb["Roll back to .previous-tag<br/>open 'Deploy failed' issue"]
  sw -- no --> rb
  smoke -- fail --> rb
  tag["Manual: production.yml<br/>required reviewers"] --> deploy
```

**Known limits:**
- Single replica: data lives in one SQLite file per clinic volume.
- Image size ≈566 MB (budget 650 MB; node:24-slim is ~261 MB, prod deps ~178 MB). Original 200 MB
  target was dropped due to dependency footprint.
- No lint step exists (code style checks are not automated yet).

For details, see [`docs/devops/`](docs/devops/): feature spec and architecture, board, and production runbook.

## Backups and recovery

Clinic binding lives in the database meta key `clinic_id`, enforced write-once by triggers.
Startup never reads a legacy `.clinic-id` marker (#209); `npm run migrate:legacy-json` binds an
unbound database to it during the one-time import. A mismatch refuses the import. Preserve the
database with the volume; new bindings create no clinic marker.

Clinic data is stored in a transactional datastore, `agent-home/memory/vetscribe.sqlite`
(Node 24 `node:sqlite`). Each change to a patient or visit commits the record, a protected
before/after revision and a versioned audit event together in one transaction, or commits none
of them. `patients.json` and `visits.json` are no longer rewritten on writes or startup. Run
`npm run export -- --format json --out <dir>` for a consistent current JSON export (audited as
`data.exported` with patient and visit counts). Use `VET_DATA_DIR` or `--data-dir <dir>` to select
the source volume; without `--out`, output goes to a new `backups/exports/<time>/` folder in it (git-ignored, protect it like backups). The export refuses a data directory with no database and an `--out` equal to the data directory. Startup never reads
legacy `patients.json`/`visits.json` (#209): import them once, before the first start, with
`npm run migrate:legacy-json -- --source <legacy data dir>` (see
[docs/devops/storage-authority.md](docs/devops/storage-authority.md#one-time-legacy-json-import-npm-run-migratelegacy-json-209)). The
server takes an hourly point-in-time snapshot in `agent-home/memory/backups/` (git-ignored) if
anything changed. Individual edits take no snapshot: the datastore's protected before/after
revisions are what `revert` uses. `backups/index.json` lists the snapshots and is rebuilt from the
snapshot files if it is missing or out of date. Environment variables (see above) control:
- `BACKUP_RETENTION_DAYS` (default 30): scheduled snapshots older than this are pruned
- `BACKUP_MAX_SAFETY_SNAPSHOTS` (default 20): newest safety snapshots (before a restore or revert,
  and on shutdown) kept
- `BACKUP_MAX_SNAPSHOTS` (default 1000): overall hard cap; never prunes a scheduled snapshot inside
  its retention period
- `BACKUP_MAX_CHANGES` (default 5000): when the `changes.jsonl` export reaches this size it rotates
  to `changes.1.jsonl` (the datastore keeps every revision and event)
- `BACKUP_INTERVAL_MS` (default 3600000 / 1 hour): how often the server takes a scheduled
  snapshot if anything changed

To recover, **stop the server first**, then use the admin script (not available
over HTTP). Each successful restore or revert saves a safety snapshot of the previous
state in the same transaction, so it can itself be undone (a refused one leaves none),
and is recorded as an audit event:

```bash
npm run restore -- list-snapshots          # id, time, trigger, record counts
npm run restore -- list-changes            # id, time, source, session, audit event, record
npm run restore -- restore <snapshot-id>   # replace both collections from a snapshot
npm run restore -- revert <change-id>      # undo one change; refuses if the record
                                           # changed since, unless --force is added
                                           # restore and revert refuse to remove a saved prescription
                                           # or to leave an extra-label record the species no longer
                                           # allows (#53, #131); only --force-prescription --reason
                                           # "<text>" overrides, audited (see the production runbook)
npm run restore -- export-events           # audit events as NDJSON (dedupe by eventId)
npm run restore -- verify                  # integrity, clinic binding and audit health
```

See [docs/devops/storage-authority.md](docs/devops/storage-authority.md) for crash consistency,
migration and rollback details.

To bring pre-#15 history into audit history with its original times and provenance, use the
admin-only `node scripts/legacy-history-import.js inventory|dry-run|apply|check-ids` CLI. See
[docs/devops/legacy-history-import.md](docs/devops/legacy-history-import.md) for the coverage cutoff,
gaps, reconciliation and the identifier repair path.

## Testing

```bash
npm test                 # Node suite: unit, integration, injection red-team, multi-agent, workflow and runbook checks (no Docker needed)
npm run test:browser     # Chromium UI tests (set QA_CHROME to a Chrome/Chromium executable)
npm run test:eval -- --replay   # 36 clinical eval cases replayed from reference transcripts (no model calls)
npm run test:docker      # builds the image, tests the persistent data volume, lints workflows, rehearses deploy compose
                         # (about 1 minute; skips cleanly if no Docker daemon is available)
```

CI runs the Node suite, Docker tests and eval replay. Unit and integration tests
use a temporary data store and stub agent sessions (including a fake prescription
agent), so they do not require API keys or modify clinic data. Live evaluation
needs a pinned model and an API key; see [`docs/devops/eval-suite.md`](docs/devops/eval-suite.md).

## Product documentation

A full product-management documentation suite lives under
[`docs/product/`](docs/product/README.md). It is framed as a *productization
plan* — treating this MVP as the baseline for a real AI-native veterinary
product (working name **VetScribe**) — and is organized into three categories:

- **Strategy & Vision** — [vision](docs/product/01-strategy-and-vision/vision.md),
  [product strategy](docs/product/01-strategy-and-vision/product-strategy.md),
  [market & competitive landscape](docs/product/01-strategy-and-vision/market-and-competitive-landscape.md),
  [personas & JTBD](docs/product/01-strategy-and-vision/personas-and-jtbd.md),
  and the [MRD (market requirements)](docs/product/01-strategy-and-vision/mrd-market-requirements.md).
- **Planning & Alignment** — [roadmap](docs/product/02-planning-and-alignment/roadmap.md),
  the flagship [PRD](docs/product/02-planning-and-alignment/prd-agentic-intake-and-treatment.md),
  the [multi-agent Rx & FDA catalog PRD](docs/product/02-planning-and-alignment/prd-multi-agent-rx-and-fda-catalog.md),
  [OKRs & success metrics](docs/product/02-planning-and-alignment/okrs-and-success-metrics.md),
  and [stakeholders & RACI](docs/product/02-planning-and-alignment/stakeholders-and-raci.md).
- **Execution & Launch** — [GTM & launch plan](docs/product/03-execution-and-launch/gtm-and-launch-plan.md),
  [release & rollout plan](docs/product/03-execution-and-launch/release-and-rollout-plan.md),
  and [risks, compliance & mitigations](docs/product/03-execution-and-launch/risks-compliance-and-mitigations.md).

The latest [gap analysis](docs/product/02-planning-and-alignment/gap-analysis-2026-12-25.md) maps every process flow to the backlog, and [deprecations](docs/product/02-planning-and-alignment/deprecations.md) lists functionality being retired, with reasons and replacements.

Every doc is grounded in the actual code, states its assumptions, and flags
speculative content as `[ASSUMPTION]` / `[OPEN QUESTION]` rather than asserting
it as fact. Start at the [documentation index](docs/product/README.md).

## About the author

Built by **Jason Baker**, a Senior Technical Product Manager and CEO/Founder
of Rekab-Compute, LLC, with 25+ years spanning software engineering, data
architecture, and product management — most recently focused on API
platforms, agentic workflows, and applied LLM systems (RAG, fine-tuning,
model harnessing, MCP). He has led API/data-platform roadmaps at MASA and
HealthyMD, spent nearly a decade as a Technical Product Manager and Senior
Business Analyst at UKG, and started his career as a Java software engineer
and database administrator at Ultimate Software (now UKG). This project is a
hands-on sample of that background applied to agent-based product
development.

Connect on [LinkedIn](https://www.linkedin.com/in/jason-baker-mba-78034996/).
