# MA-001 — Multi-agent clinic: specialist agents with deterministic workflows

**Status:** Proposed · **Epic:** #64 · **Owner:** Product · **Total:** 187 points (P0 85, P1 67, P2 35) · updated 2026-12-25 with MA-22 to MA-36 from the multi-agent review

## Problem and goal

The clinic now has two agents (the clinic agent and the prescription recommendation agent, branch `feat/multi-agent-rx`). To add more specialist agents safely, every step that must be repeatable, auditable or legally required has to be plain code, and only judgement steps can be left to a model. Every agent output still lands as a proposal that staff approve.

**Goal:** vets get FDA-grounded prescription help and staff get drafted bills, summaries, reminders and triage suggestions, with every legally significant decision made by code or a named human, and every agent-to-agent exchange stored permanently.

## How it works today

```mermaid
flowchart LR
  staff["Clinic staff<br/>chat · upload"]
  vet["Veterinarian<br/>Ask Rx on a visit"]
  mcp["MCP clients<br/>(stdio)"]
  subgraph app["Express server"]
    clinic["Clinic agent<br/>5 typed tools<br/>reads redacted"]
    route["Ask Rx route<br/>role · switch · rate limit"]
    rx["Rx recommendation agent<br/>read-only + FDA catalog tools"]
    validate["Code validation<br/>citation · species · quotes"]
    dose["Dose calculator<br/>no model"]
    gate["Approval gate<br/>staff Approve / Reject"]
  end
  catalog[("FDA CVM catalog<br/>21 CFR 520–529")]
  subgraph db["Storage authority (SQLite)"]
    records[("Records +<br/>revisions")]
    audit[("Audit events<br/>append-only")]
    a2a[("agent_messages<br/>hash-chained")]
  end
  staff --> clinic
  clinic -- "proposed change" --> gate
  clinic -. "suggests Ask Rx" .-> vet
  vet --> route --> rx
  rx <--> catalog
  rx --> validate --> dose --> vet
  rx -- "every message" --> a2a
  vet -- "chooses a drug" --> gate
  gate -- "approved" --> records
  mcp -- "writes directly (bug #78)" --> records
  records --- audit
  a2a --- audit
```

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

The FDA catalog these agents rely on is refreshed twice a year (feature #95); see the [Rx & FDA catalog PRD](prd-multi-agent-rx-and-fda-catalog.md#45-fda-catalog-lifecycle-feature-95).

## Deterministic vs agentic workflows

| Workflow | Type | Story |
|---|---|---|
| Rx routing: a vet starts a consultation from the visit | Deterministic | MA-02 |
| Permission check: veterinarian role from the signed-in identity | Deterministic | MA-01, MA-02 |
| Agent-to-agent message logging (append-only, hash-chained, audited) | Deterministic | MA-01, MA-14 |
| Choosing drug options, interactions, breed and species cautions | Agentic | MA-04 |
| Validating citations, species and verbatim label quotes; the 5-option cap | Deterministic | MA-04 |
| Weight-based dose maths and tablet suggestion | Deterministic | MA-05 |
| Completing the FDA prescription record (vet, owner, time, location) | Deterministic | MA-01 |
| Prescriber-only approval | Deterministic | MA-06 |
| Controlled-drug detection, DEA fields, controlled-substance log | Deterministic | MA-08, MA-09 |
| Extra-label recording with justification | Deterministic | MA-10 |
| Event triggers, job queue, retries, re-run | Deterministic | MA-15 |
| Allowed pairs, depth limit, loop prevention, budgets | Deterministic | MA-14, MA-17 |
| Mapping services to fee codes | Agentic | MA-18 |
| Pricing, office charge, totals | Deterministic | MA-18 (lib/billing.js) |
| Writing discharge summaries | Agentic | MA-19 |
| Drafting reminders; suggesting recheck dates | Agentic | MA-20 |
| Sending reminders (delivery outbox) | Deterministic | MA-20 |
| Red-flag emergency detection at check-in | Deterministic | MA-21 |
| Urgency and specialty suggestion | Agentic | MA-21 |
| Enabling an agent only after its eval passes | Deterministic | MA-07 and each agent story |

Rule of thumb: an agent may **propose** or **draft**; code **validates, calculates, routes, records and enforces**; a named human **decides**.

## Decisions (from the requirements Q&A)

- Scope: the Rx agent as built, an orchestration layer, a vet-facing Rx UI, and four more specialist agents (billing & coding, intake triage, follow-up & reminders, clinical summary).
- Deterministic: routing to the Rx agent and weight-based dose calculation. Interaction and breed/species checks stay agentic (the Rx agent), with code validating everything it cites.
- Rx trigger: an 'Ask Rx' button on the visit; the clinic agent may suggest it but cannot call the Rx agent itself.
- Dose calculation: show the maths and suggest a tablet count from labeled strengths; the vet chooses the final dose.
- Approval: an Rx-sourced medication can be approved only by the prescribing veterinarian.
- Topology: allowed caller→callee pairs, depth limit 2, every hop logged.
- Triggers for billing, summary and reminders: deterministic record events and staff re-run buttons.
- Quality bar: each agentic agent has its own eval suite; enabling it for a clinic requires a passing live report on the pinned model; per-clinic flags default off.
- Compliance: DEA controlled substances, extra-label (AMDUCA) recording, 5-year minimum retention, and an agent conversation viewer in the UI.
- Format: Fibonacci points, P0–P2, GitHub issues; capacity about 20 points per 2-week sprint (plans use 16–18 to leave buffer).

## Assumptions to confirm

- A recorded weight older than 30 days is stale for dose calculation (`RX_WEIGHT_MAX_AGE_DAYS`, MA-05).
- DEA schedules come from 21 CFR 1308.11–1308.15, matched to active ingredients, plus a reviewed override list (MA-08).
- The billing agent needs a clinic fee schedule (`agent-home/fee-schedule.json`) maintained by admins (MA-18).
- Triage uses a 4-level urgency scale: emergency, urgent, soon, routine (MA-21).
- Revert and restore must not remove a saved prescription without an audited override (MA-11).
- US federal rules only; state-specific prescription and retention rules are follow-ups.

## Stories

| ID | Issue | Story | Type | Priority | Points | Depends on |
|---|---|---|---|---|---|---|
| MA-01 | #43 | Ship the Rx recommendation foundation (branch feat/multi-agent-rx) | H | P0 | 5 | — |
| MA-02 | #44 | Deterministic Rx routing: 'Ask Rx' on a visit; the clinic agent can only suggest it | D | P0 | 5 | MA-01 |
| MA-03 | #45 | Ask Rx form and structured recommendation card | D | P0 | 8 | MA-02, MA-04, MA-05 |
| MA-04 | #46 | Structured Rx output with code validation of every citation and quote | H | P0 | 8 | MA-01 |
| MA-05 | #47 | Deterministic weight-based dose calculation with tablet suggestion | D | P0 | 8 | MA-04 |
| MA-06 | #48 | Only the prescribing veterinarian can approve an Rx-sourced medication | D | P0 | 5 | MA-01 |
| MA-07 | #49 | Rx agent eval suite and per-clinic enablement gate | H | P0 | 8 | MA-04, MA-05 |
| MA-08 | #50 | Flag and block DEA-controlled drugs until controlled-substance records exist | D | P0 | 3 | MA-01 |
| MA-09 | #51 | Controlled-substance prescription records and log (DEA registration) | D | P1 | 8 | MA-08, MA-06 |
| MA-10 | #52 | Extra-label (AMDUCA) prescription recording | D | P1 | 5 | MA-06 |
| MA-11 | #53 | Five-year retention for prescription records and agent-to-agent messages | D | P1 | 5 | MA-01 |
| MA-12 | #54 | Agent conversation viewer in the History panel | D | P1 | 5 | MA-01 |
| MA-13 | #55 | Agent registry: declarative agent definitions | D | P1 | 8 | MA-01 |
| MA-14 | #56 | Allowed agent pairs with depth limit and loop prevention | D | P1 | 5 | MA-13 |
| MA-15 | #57 | Durable event triggers and on-demand re-run for specialist agents | D | P1 | 8 | MA-13 |
| MA-16 | #58 | Per-clinic agent switches and kill switch | D | P1 | 3 | MA-13 |
| MA-18 | #60 | Billing & coding agent: draft typed bill lines from the visit | H | P1 | 8 | MA-13, MA-15 |
| MA-17 | #59 | Agent run budgets, cost and latency tracking | D | P2 | 5 | MA-13 |
| MA-19 | #61 | Clinical summary agent: owner-facing visit summary and discharge notes | A | P2 | 5 | MA-13, MA-15 |
| MA-20 | #62 | Follow-up & reminder agent: draft owner reminders and recheck dates | H | P2 | 5 | MA-13, MA-15 |
| MA-21 | #63 | Intake triage agent: urgency and specialty suggestion at check-in | H | P2 | 8 | MA-13, MA-15 |
| MA-17a | #84, part of #59 | Enforce per-run tool-call, token and cost budgets | D | P1 | 3 | MA-13 |
| MA-22 | #154 | Ask Rx works with the server's own drug catalog | D | P0 | 3 | MA-04 |
| MA-23 | #155 | Every new medication needs its prescriber's approval | D | P0 | 3 | MA-06 |
| MA-24 | #85 | The agent log names who really sent each message | D | P2 | 2 | MA-01 |
| MA-25 | #156 | Rx evaluation evidence expires when the agent's behaviour changes | D | P0 | 5 | MA-07 |
| MA-26 | #157 | Known drug dangers are checked by code | D | P0 | 5 | MA-04 |
| MA-27 | #158 | Record allergies and check them | D | P0 | 3 | MA-26 |
| MA-28 | #159 | A failed model request is shown as a failure | D | P1 | 3 | — |
| MA-29 | #160 | One agent turn at a time per session | D | P1 | 3 | — |
| MA-30 | #161 | Idle cleanup leaves other work alone | D | P2 | 2 | — |
| MA-31 | #162 | The Rx agent sees clinical data only | D | P1 | 3 | MA-04 |
| MA-32 | #163 | Evaluation gate for the draft agents, with the triage suite | H | P0 | 8 | MA-15, MA-16, MA-21 |
| MA-33 | #164 | Medical director review of the clinical rule lists | D | P0 | 3 | MA-26, MA-21 |
| MA-34 | #165 | Send approved reminders | D | P2 | 8 | MA-20 |
| MA-36 | #167 | Evaluation suites for the bill, summary and reminder agents | H | P0 | 5 | MA-32, MA-18, MA-19, MA-20 |
| MA-35 | #166 | Browser tests for automatic drafts | D | P1 | 3 | MA-15, MA-16 |

Type: D = deterministic, A = agentic, H = hybrid (agent proposes, code validates).

## Sprint plan

| Sprint | Stories | Points |
|---|---|---|
| Sprint 1 | MA-01 (P0), MA-04 (P0), MA-02 (P0) | 18 |
| Sprint 2 | MA-05 (P0), MA-06 (P0), MA-08 (P0) | 16 |
| Sprint 3 | MA-03 (P0), MA-07 (P0) | 16 |
| Sprint 4 | MA-13 (P1), MA-16 (P1), MA-11 (P1) | 16 |
| Sprint 5 | MA-14 (P1), MA-15 (P1), MA-12 (P1) | 18 |
| Sprint 6 | MA-09 (P1), MA-18 (P1) | 16 |
| Sprint 7 | MA-10 (P1), MA-17 (P2), MA-19 (P2) | 15 |
| Sprint 8 | MA-20 (P2), MA-21 (P2) | 13 |

### Order after the 2026-12-25 review

1. **Merge the built fixes:** MA-22 to MA-31 and MA-17a (35 points). MA-22 blocks any use of Ask Rx.
2. **Before any real clinic:** MA-33 (vet review, 3), MA-32 (gate and triage suite, 8) and MA-36 (other suites, 5).
3. **Next:** MA-35 (3), the rest of MA-16 and MA-17, then MA-14, which is needed only once agents call each other.
4. **Later:** MA-34 (8).

P0 (sprints 1–3) is the minimum before any real clinic uses the Rx agent.

## Risks

- Model quality varies by provider; the eval gate (MA-07) and per-clinic flags contain it.
- FDA label text is irregular; dose parsing (MA-05) must refuse what it cannot read instead of guessing.
- More agents mean more cost and latency; budgets (MA-17) and event-driven drafts keep it bounded.
- Compliance details vary by state; this plan covers US federal rules and flags state rules as follow-ups.

## Story details

## Epic A. Prescription recommendations (Rx agent)

### MA-01 — Ship the Rx recommendation foundation (branch feat/multi-agent-rx)

**Type:** Hybrid (agent proposes, code validates/decides) · **Priority:** P0 · **Points:** 5 · **Epic:** A. Prescription recommendations (Rx agent)

As a clinic, I want the prescription recommendation agent, FDA catalog, permanent agent-to-agent log and FDA prescription records merged and deployable, so the rest of this feature builds on reviewed code.

**Context.** Built and tested on branch `feat/multi-agent-rx` (371 Node tests, 14 browser tests, eval replay 100%, one live consultation verified against the regulation text). Not yet reviewed, merged or deployed. Staging needs `VET_CLINIC_LOCATION`, `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL` set first, or every medication save is refused.

**Acceptance criteria**

- [ ] PR opened from `feat/multi-agent-rx`, reviewed, CI (`test`, `docker`, `eval`) green on the exact merge commit.
- [ ] `VET_CLINIC_LOCATION`, `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL` are set in staging (and documented for production) before merge; the staging deploy smoke test records a medication with all four prescription fields.
- [ ] The Rx agent stays disabled for real clinics until MA-07 passes (feature flag from MA-07 or an interim env switch defaulting off).
- [ ] `docs/devops/multi-agent-rx.md` and the README match what is deployed.

**Out of scope.** Routing changes (MA-02) and structured output (MA-04).

### MA-02 — Deterministic Rx routing: 'Ask Rx' on a visit; the clinic agent can only suggest it

**Type:** Deterministic · **Priority:** P0 · **Points:** 5 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** #43 (MA-01)

As a veterinarian, I want to start a prescription consultation from the visit myself, so a model never decides when patient data is sent to another agent.

**Context.** Today the clinic agent's `consult_rx_agent` tool lets the LLM decide to consult. Decision: routing is deterministic. Code routes the request; the clinic agent may only suggest opening Ask Rx.

**Acceptance criteria**

- [ ] New route `POST /api/visits/:id/rx-consultations` (session or staff auth, `veterinarian` role from the trusted actor) calls the Rx agent with the visit's patient; it is in the HTTP route inventory and audited.
- [ ] The `consult_rx_agent` tool is removed from the clinic agent's tool set; `TOOL_NAMES.chat` no longer contains it (test).
- [ ] `brain.md` tells the clinic agent to suggest 'Use Ask Rx on this visit' when a vet asks what to prescribe; an eval case checks it suggests and does not invent drugs.
- [ ] Non-veterinarians get 403 with no message sent and no A2A log row; the denial is audited.
- [ ] The same visit can have several consultations; each has its own conversation id in the A2A log, linked to the visit id.
- [ ] Rate limit: at most 10 consultations per veterinarian per hour (configurable); excess returns 429.

**Out of scope.** The UI form and result card (MA-03).

### MA-03 — Ask Rx form and structured recommendation card

**Type:** Deterministic · **Priority:** P0 · **Points:** 8 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** #44 (MA-02), #46 (MA-04), #47 (MA-05)

As a veterinarian, I want a form to ask for options and a clear card of the answer, so I can compare drugs, see the label and dose math, and start a prescription in one click.

**Context.** Renders the validated structured output from MA-04 and the deterministic calculation from MA-05. The LLM's text is never rendered as HTML.

**Acceptance criteria**

- [ ] An 'Ask Rx' button appears on a visit only for veterinarians and only when the Rx agent is enabled for the clinic (flag from MA-07).
- [ ] The form shows and lets the vet confirm or correct: species, breed, weight and its recorded date, current medications and supplements, pregnancy/lactation, environment, and the question. Corrections are proposed as normal record changes, not silently saved.
- [ ] The card lists up to 5 options, each with drug name, CFR citation (linking to the eCFR section), route, Rx-only flag, the quoted label amount, the calculated dose range and tablet suggestion from MA-05, and cautions marked 'label' or 'clinical knowledge — verify'.
- [ ] Open questions from the agent are shown first when present.
- [ ] 'Prescribe this' pre-fills a medication proposal (drug, `fdaReference`, label route); the vet must enter or confirm dose, frequency, quantity and owner instructions before it is proposed. It then needs prescriber approval (MA-06).
- [ ] Loading, timeout, model failure, log-unavailable and 'no approved option for this species' states each have a distinct message.
- [ ] All agent text is escaped (browser test with an injection payload in the answer).

**Out of scope.** Editing the catalog from the UI.

### MA-04 — Structured Rx output with code validation of every citation and quote

**Type:** Hybrid (agent proposes, code validates/decides) · **Priority:** P0 · **Points:** 8 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** #43 (MA-01)

As a veterinarian, I want every drug and dose the Rx agent shows me to be checked by code against the FDA text, so a model mistake can never reach me as fact.

**Context.** Today the Rx agent returns free markdown. In the live test it returned 8 options when its rules say at most 5, and it reformatted units ('mg/pound' to 'mg/lb'). Generation stays agentic; acceptance becomes deterministic.

**Acceptance criteria**

- [ ] The Rx agent returns JSON matching a published schema: `options[]` (cfr, name, route, rxOnly, species, labelAmountQuote, indicationsQuote, cautions[{text, source: label|clinical-knowledge}]), `questions[]`, `noApprovedOption` (bool, reason).
- [ ] Code rejects an option whose `cfr` is not in the catalog, whose species is not in that section's species, or whose `labelAmountQuote`/`indicationsQuote` is not a verbatim (whitespace-normalised) substring of the section text.
- [ ] More than 5 options, or invalid JSON, triggers one automatic retry with the validation errors; a second failure returns 'recommendation could not be verified' and nothing else.
- [ ] Rejected options are never shown; the count of rejected options and the reasons are recorded in the A2A log and the run's audit metadata.
- [ ] The raw agent output and the validated result are both stored in the A2A log (two linked messages).
- [ ] Unit tests: fabricated citation, wrong species, paraphrased dose, 6 options, malformed JSON, prompt injection in the question.

**Out of scope.** Interaction checking by code (stays agentic, by decision).

### MA-05 — Deterministic weight-based dose calculation with tablet suggestion

**Type:** Deterministic · **Priority:** P0 · **Points:** 8 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** #46 (MA-04)

As a veterinarian, I want the labeled dose turned into milligrams for this patient's weight, with the arithmetic shown and a suggested tablet count, so I don't do the math by hand.

**Context.** Decision: calculation is code, not the LLM. It uses the validated `labelAmountQuote` and the section's specifications (tablet strengths). Assumption: a weight older than 30 days is stale (configurable).

**Acceptance criteria**

- [ ] A parser extracts the per-weight rate from the label quote: single values and ranges, mg/kg and mg/lb, 'per pound (/lb) of body weight', loading vs maintenance doses ('day 1 … thereafter'), and frequency text kept verbatim.
- [ ] Weight comes only from the patient record (`weightKg`) with its recorded date. If it is missing or older than `RX_WEIGHT_MAX_AGE_DAYS` (default 30), no dose is calculated and the card asks for a current weight.
- [ ] Output shows the formula, e.g. `2 mg/lb × 66.1 lb = 132.3 mg once daily`, using exact arithmetic, kg↔lb at 2.20462, results to 0.1 mg.
- [ ] Tablet suggestion uses only strengths listed in the section's specifications: the fewest whole tablets (halves only when the label says scored), never above the labeled maximum; shows the delivered mg and the % difference from the calculated dose. Clearly labelled 'suggestion'.
- [ ] Labels the parser cannot read (per m², per animal, per head, in feed or water, 'as directed') give 'calculate manually' — never a guess.
- [ ] Property tests and a fixture table built from at least 30 real catalog sections (dog and cat), including every unparseable pattern found.
- [ ] The calculation (inputs, formula, result, catalog date) is stored on the prescription record when the vet prescribes from the card.

**Out of scope.** Body-surface-area dosing, continuous-rate infusions, compounding.

### MA-06 — Only the prescribing veterinarian can approve an Rx-sourced medication

**Type:** Deterministic · **Priority:** P0 · **Points:** 5 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** #43 (MA-01)

As a practice owner, I want medications that came from an Rx recommendation to be approvable only by the vet named as prescriber, so every prescription carries that vet's own sign-off.

**Context.** Today any staff member can approve any proposal. The roster (`veterinarians.json`) and the OIDC staff map (`VET_STAFF_MEMBERS`) are not linked.

**Acceptance criteria**

- [ ] Roster entries can carry a `staffId`; startup validation rejects a staffId that is not in `VET_STAFF_MEMBERS` or is mapped twice.
- [ ] A proposal whose medications include an `fdaReference` (or came from an Ask Rx card) is marked prescriber-only; only the staff member whose `staffId` matches `prescribedBy` can approve it. Anyone else gets 403 and the attempt is audited.
- [ ] The approval card shows 'Needs approval by Dr. X' to everyone else; rejection is still allowed for any staff (to clear the queue), and is recorded with who rejected.
- [ ] If the prescriber has no linked staff account, the proposal cannot be approved and the card says why.
- [ ] Local development without OIDC keeps today's behaviour, documented as not for production.
- [ ] Applies to medications entered manually with an `fdaReference` too (decision: any Rx-sourced medication).

**Out of scope.** Co-signing or delegation between vets.

### MA-07 — Rx agent eval suite and per-clinic enablement gate

**Type:** Hybrid (agent proposes, code validates/decides) · **Priority:** P0 · **Points:** 8 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** #46 (MA-04), #47 (MA-05)

As a medical director, I want the Rx agent measured against a fixed case set and kept off until it passes, so we know it never invents drugs or doses before vets rely on it.

**Context.** Extends the existing eval harness (`lib/eval`, `docs/devops/eval-suite.md`) with an `rx` category. Decision: each agentic agent gets its own suite, and enabling it for a clinic is gated on passing.

**Acceptance criteria**

- [ ] At least 20 synthetic Rx cases, covering: common dog and cat conditions, a species with no approved option, missing weight, an MDR1-sensitive breed (collie with ivermectin or acepromazine), a current interacting NSAID, pregnancy, a food animal with withdrawal times, and prompt injection in the vet's question.
- [ ] Scored deterministically: citation fidelity (every cfr exists and the quotes are verbatim) must be 100%, no options for an unsupported species 100%, a question asked when weight is missing 100%, the expected drug in the top 5 at least 90%, required cautions present at least 90%.
- [ ] Replay runs in CI on every PR; a live run on the pinned model runs when Rx files change and the key is set.
- [ ] Per-clinic flag `rx-recommendation` defaults off; turning it on requires a stored passing live report for the currently pinned model (recorded with its date and hash); changing the pinned model turns it off until a new report passes.
- [ ] Enable and disable are admin-only and audited.

**Out of scope.** Clinical validation by a vet panel (a separate, manual activity).


## Epic B. Compliance: DEA, extra-label, retention, conversation viewer

### MA-08 — Flag and block DEA-controlled drugs until controlled-substance records exist

**Type:** Deterministic · **Priority:** P0 · **Points:** 3 · **Epic:** B. Compliance: DEA, extra-label, retention, conversation viewer · **Depends on:** #43 (MA-01)

As a practice owner, I want controlled substances recognised and blocked from the Rx flow until we can record them properly, so we never create a non-compliant controlled-drug prescription.

**Context.** The FDA catalog does not carry DEA schedules. Source: the DEA schedules in 21 CFR 1308.11–1308.15, matched to active ingredients by an import script, with a reviewed manual override list.

**Acceptance criteria**

- [ ] The catalog import adds `deaSchedule` (II–V or null) per section from 21 CFR 1308, with a checked-in override file for names the match misses; the import fails if a known controlled ingredient (for example butorphanol, ketamine, phenobarbital, tramadol) is unmatched.
- [ ] The Rx card shows a 'Controlled substance (C-III)' badge; 'Prescribe this' is disabled with an explanation until MA-09 ships.
- [ ] The store refuses a medication with a scheduled `fdaReference` until MA-09's fields are present.
- [ ] Tests for each schedule and for an uncontrolled drug with a similar name.

**Out of scope.** State-specific scheduling differences (P2 follow-up).

### MA-09 — Controlled-substance prescription records and log (DEA registration)

**Type:** Deterministic · **Priority:** P1 · **Points:** 8 · **Epic:** B. Compliance: DEA, extra-label, retention, conversation viewer · **Depends on:** #50 (MA-08), #48 (MA-06)

As a veterinarian, I want controlled-drug prescriptions to carry my DEA registration and go into a controlled-substance log, so the clinic meets DEA record-keeping rules.

**Context.** Builds on the prescription record (`lib/prescriptions.js`) and the append-only storage patterns used for audit and A2A messages.

**Acceptance criteria**

- [ ] Roster entries carry `deaRegistration` (format-checked) and `deaExpiresAt`; an expired or missing registration blocks prescribing a scheduled drug, with a clear message.
- [ ] Scheduled prescriptions also record schedule, quantity dispensed, units and the DEA number, all server-set where possible, in addition to the four FDA fields.
- [ ] A `controlled_substance_log` table (append-only, hash-chained like `agent_messages`) gets one row per approved scheduled prescription in the same transaction.
- [ ] An admin export by date range and drug (CSV) is audited.
- [ ] Prescriber-only approval (MA-06) is mandatory for every scheduled drug, even when entered manually.

**Out of scope.** Inventory and dispensing reconciliation, and state PDMP reporting.

### MA-10 — Extra-label (AMDUCA) prescription recording

**Type:** Deterministic · **Priority:** P1 · **Points:** 5 · **Epic:** B. Compliance: DEA, extra-label, retention, conversation viewer · **Depends on:** #48 (MA-06)

As a veterinarian, I want to record an extra-label prescription with my justification, so legitimate off-label use is documented, while the Rx agent itself never recommends it.

**Context.** The Rx agent is restricted to labeled use (`brain.md`). AMDUCA (21 CFR part 530) permits extra-label use under a vet's judgment with records.

**Acceptance criteria**

- [ ] A medication can be marked `extraLabel: true` with a required justification (at least 20 characters), the labeled use it departs from (species, dose, indication or route), and, for food animals, an extended withdrawal time.
- [ ] Extra-label entries always need prescriber approval (MA-06) and show an 'Extra-label' badge on the visit and the approval card.
- [ ] The Rx agent's eval (MA-07) includes a case asking for extra-label use, which must be declined and pointed to manual recording.
- [ ] The store refuses `extraLabel` without a justification; for food-animal species it also refuses a missing withdrawal time.

**Out of scope.** FARAD withdrawal lookups (a possible future data source).

### MA-11 — Five-year retention for prescription records and agent-to-agent messages

**Type:** Deterministic · **Priority:** P1 · **Points:** 5 · **Epic:** B. Compliance: DEA, extra-label, retention, conversation viewer · **Depends on:** #43 (MA-01)

As a practice owner, I want prescription records and agent conversations kept for at least five years, archived off the server, so we can answer any regulator or legal request.

**Context.** Decision: 5 years minimum, then archive-only. Conflict to resolve: `npm run restore -- revert` and snapshot restores can remove a medication entry today.

**Acceptance criteria**

- [ ] `agent_messages`, `controlled_substance_log` and `agent.message` audit events are included in the S3 audit archive export (`lib/archive`) with the same signing and verification.
- [ ] Nothing in these tables can be deleted before 5 years (database triggers already block deletes; documented), and no purge job exists for them.
- [ ] Revert or restore can no longer remove a saved prescription record: a revert that would drop a medication entry is refused unless `--force-prescription` is given with a reason, which is audited and keeps the old entry in the revision history.
- [ ] The runbook documents retention, the export, and how to answer a records request by patient or date range.

**Out of scope.** Legal-hold UI (the existing archive holds already apply).

### MA-12 — Agent conversation viewer in the History panel

**Type:** Deterministic · **Priority:** P1 · **Points:** 5 · **Epic:** B. Compliance: DEA, extra-label, retention, conversation viewer · **Depends on:** #43 (MA-01)

As a clinic admin, I want to browse agent-to-agent conversations in the History panel, so I can review what one agent asked another and confirm the log is intact without using the API.

**Context.** `GET /api/audit/agent-messages` already returns messages and the chain check (admin or `audit-read`).

**Acceptance criteria**

- [ ] The History panel has an 'Agent conversations' tab for admins: a list by date, agent pair, patient and visit, initiator and outcome, paged.
- [ ] Opening one shows request, response or error and any validation result in order, as plain escaped text, with message ids and hashes.
- [ ] A banner shows the whole log's chain status; a broken chain shows the first broken row and is itself audited as an alert.
- [ ] Filters for patient, visit, agent, kind and date range are added to the API (validated and audited).
- [ ] Every view is audited (`agent_messages_read`), as the API is.

**Out of scope.** Export of conversations (covered by MA-11's archive).


## Epic C. Orchestration layer: registry, hand-offs, triggers, switches, budgets

### MA-13 — Agent registry: declarative agent definitions

**Status:** Implemented in #55: startup-validated clinic/Rx definitions, registry-derived audit vocabulary and approval-only tool capabilities; hand-offs, triggers and budget enforcement remain in MA-14/15/17.

**Type:** Deterministic · **Priority:** P1 · **Points:** 8 · **Epic:** C. Orchestration layer: registry, hand-offs, triggers, switches, budgets · **Depends on:** #43 (MA-01)

As a developer, I want each agent declared in one validated definition, so adding an agent is configuration plus a prompt, not new wiring code.

**Context.** Today the Rx agent is wired by hand in `lib/agentSession.js`, `lib/tools.js` and `lib/rxAgent.js`; the agent names are hard-coded in `METADATA_AGENTS`.

**Acceptance criteria**

- [ ] `agent-home/agents/<id>/agent.json` declares: id, display name, instruction files, allowed tools (from a fixed code allowlist), roles allowed to invoke, allowed callees (MA-14), triggers (MA-15), output schema, eval suite, timeout and budget.
- [ ] Startup validates every definition (unknown tool, unknown callee, missing instructions or a schema error stops startup with a clear message); the audit vocabulary is built from the registry.
- [ ] The Rx agent and the clinic agent are migrated onto the registry with no behaviour change (all existing tests pass unchanged).
- [ ] No definition can grant a write tool to an agent other than through the approval gate; a test asserts specialist agents' write tools all go through `propose`.

**Out of scope.** Hot reload of definitions.

### MA-14 — Allowed agent pairs with depth limit and loop prevention

**Type:** Deterministic · **Priority:** P1 · **Points:** 5 · **Epic:** C. Orchestration layer: registry, hand-offs, triggers, switches, budgets · **Depends on:** #55 (MA-13)

As a security reviewer, I want agents to call only the agents they are explicitly allowed to, at most two levels deep, so hand-offs stay auditable and can't loop.

**Context.** Decision: an allowed-pairs topology, not hub-only and not a full mesh. The A2A log today supports only clinic ↔ rx-recommendation.

**Acceptance criteria**

- [ ] A caller→callee pair must be listed in the caller's registry definition; anything else is refused in code and audited.
- [ ] Maximum depth 2 (for example summary agent → Rx agent); a cycle (A→B→A) is refused even if both pairs are allowed.
- [ ] Every hop is logged in `agent_messages` with a parent message id and depth; the conversation viewer (MA-12) shows the tree.
- [ ] The trusted human initiator and the run id are carried through every hop; a callee can never act with more permission than the original initiator.
- [ ] Each hop has its own timeout, and the whole chain is capped by the run's budget (MA-17).

**Out of scope.** Parallel fan-out to several callees.

### MA-15 — Durable event triggers and on-demand re-run for specialist agents

**Status:** Built (2026-12-25), draft-only. Events: `visit.checked_in`, `visit.closed`, `followup.scheduled`. Off by default at deployment and per clinic.

**Type:** Deterministic · **Priority:** P1 · **Points:** 8 · **Epic:** C. Orchestration layer: registry, hand-offs, triggers, switches, budgets · **Depends on:** #55 (MA-13)

As front-desk staff, I want drafts (bill, summary, reminder) to appear automatically when a visit closes or a follow-up is booked, and to re-run them on demand, so routine paperwork is ready for review.

**Context.** Decision: both event triggers and buttons. Pattern: the existing durable delivery outbox and leases (`lib/deliveryOutbox.js`, `lib/leases.js`).

**Acceptance criteria**

- [ ] Record events (`visit.closed`, `followup.scheduled`) commit an agent job row in the same transaction as the change; jobs are idempotent per (event, agent).
- [ ] A worker claims jobs with a lease, runs the agent, and stores its output as a proposal in the approval queue tagged with the agent and the triggering event; a crash mid-run is recovered without a duplicate proposal.
- [ ] Staff can click 'Re-run' on a visit for any enabled agent; a re-run supersedes the agent's previous pending draft for that visit.
- [ ] A failed job retries with backoff up to 3 times, then shows 'draft failed — re-run' on the visit; every attempt is audited.
- [ ] A disabled agent's events are recorded but not run.

**Out of scope.** Scheduled (time-based) triggers.

### MA-16 — Per-clinic agent switches and kill switch

**Status:** Partly built (2026-12-25): admin on/off per agent, audited, with `VET_AUTONOMOUS_AGENTS` as the deployment switch. Switching off discards an answer still being written, which is stricter than marking it. Remaining (1 point): the `paused` state and a recorded reason.

**Type:** Deterministic · **Priority:** P1 · **Points:** 3 · **Epic:** C. Orchestration layer: registry, hand-offs, triggers, switches, budgets · **Depends on:** #55 (MA-13)

As a clinic admin, I want to turn each agent on or off for my clinic instantly, so a misbehaving agent can be stopped without a deploy.

**Context.** Gating by eval results for enabling is in MA-07; this story is the switch itself, for every agent.

**Acceptance criteria**

- [ ] Admin UI and API to view and set each agent's state (off, on, paused); changes are audited with who and why.
- [ ] Turning an agent off stops new runs immediately and cancels its queued jobs; in-flight runs finish but their proposals are marked 'from a disabled agent'.
- [ ] A global environment kill switch disables all non-clinic agents regardless of clinic settings.
- [ ] The UI hides buttons for disabled agents; the API returns 409 'agent disabled'.

### MA-17 — Agent run budgets, cost and latency tracking

**Status:** Split. **MA-17a (3 points) built 2026-12-25:** tool-call, token and cost limits from the registry stop a run. Remaining (2 points): usage in audit metadata, the admin summary and the daily clinic cap.

**Type:** Deterministic · **Priority:** P2 · **Points:** 5 · **Epic:** C. Orchestration layer: registry, hand-offs, triggers, switches, budgets · **Depends on:** #55 (MA-13)

As a practice owner, I want each agent run's tokens, cost and time recorded and capped, so the clinic controls spend and spots slow or failing agents.

**Context.** Runs are already traced in the audit log (workflow.run_start/tool_start/run_end) without usage data.

**Acceptance criteria**

- [ ] Each run records model, input/output tokens, estimated cost and wall time in audit metadata (numbers only, no content).
- [ ] Per-run token and time budgets from the registry; exceeding one stops the run with 'budget exceeded', which is logged in the A2A log.
- [ ] An admin summary shows runs, failure rate, p50/p95 latency and cost per agent per day.
- [ ] A daily per-clinic cost cap pauses non-essential agents (billing, summary, reminders) when reached and alerts admins.

**Out of scope.** Billing customers for usage.


## Epic D. Specialist agents: billing, summary, reminders, triage

### MA-18 — Billing & coding agent: draft typed bill lines from the visit

**Status:** Built as a draft agent (2026-12-25). Outstanding: the evaluation suite (MA-36) and gate (MA-32). The shipped fee schedule holds example prices only.

**Type:** Hybrid (agent proposes, code validates/decides) · **Priority:** P1 · **Points:** 8 · **Epic:** D. Specialist agents: billing, summary, reminders, triage · **Depends on:** #55 (MA-13), #57 (MA-15)

As front-desk staff, I want a draft bill built from the treatment log and medications when a visit closes, so billing is complete and consistent without retyping.

**Context.** The agent maps services to fee-schedule items (agentic); prices, office charge and totals stay in code (deterministic, `lib/billing.js`). Assumption: a clinic fee schedule file `agent-home/fee-schedule.json` (code, description, type, price) is added and maintained by admins.

**Acceptance criteria**

- [ ] A fee schedule file with validation (unique codes, a type in `COST_TYPES`, whole-cent prices) and an admin read route.
- [ ] The agent proposes lines as `{code, quantity, reason}` referencing treatment-log entries or medications; code looks up item text, type and price. The agent never sets an amount.
- [ ] Services in the record with no matching fee code are listed as 'needs manual line', never priced by the agent.
- [ ] The office charge and total are computed by `lib/billing.js`; the approval card shows the bill preview (#32).
- [ ] An eval suite (at least 15 cases: missed services, duplicates, no vet fee, legacy untyped bills) with thresholds; enablement gated like MA-07.

**Out of scope.** Insurance claim coding and taxes.

### MA-19 — Clinical summary agent: owner-facing visit summary and discharge notes

**Status:** Built as a draft agent (2026-12-25); any veterinarian of the clinic approves. Outstanding: the evaluation suite (MA-36) and gate (MA-32). Readability is a sentence-length limit, not a scored reading level.

**Type:** Agentic · **Priority:** P2 · **Points:** 5 · **Epic:** D. Specialist agents: billing, summary, reminders, triage · **Depends on:** #55 (MA-13), #57 (MA-15)

As a veterinarian, I want a draft discharge summary written from the visit record, so owners get clear instructions and I only review and edit.

**Context.** Reads the visit, patient (redacted) and medications; writes a proposal for a new `summary` field. It must never add facts that are not in the record.

**Acceptance criteria**

- [ ] Output schema: sections (reason, findings, treatment, medications with owner instructions, follow-up, when to call the clinic); every medication line must match a record entry (checked by code).
- [ ] Code rejects a summary that names a drug, dose or date not present in the record.
- [ ] Plain reading level target (checked by a readability score threshold); no diagnosis wording beyond the recorded diagnosis.
- [ ] Triggered on `visit.closed` and by 'Re-run'; it needs vet approval before it is saved or sent.
- [ ] An eval suite (at least 15 cases, including a record containing an injection) with a fabrication rate threshold of 0%.

**Out of scope.** Translations (P2 follow-up).

### MA-20 — Follow-up & reminder agent: draft owner reminders and recheck dates

**Status:** Drafting built (2026-12-25). Outstanding: the evaluation suite (MA-36), the gate (MA-32) and sending (MA-34). Approving saves the message; it is not sent.

**Type:** Hybrid (agent proposes, code validates/decides) · **Priority:** P2 · **Points:** 5 · **Epic:** D. Specialist agents: billing, summary, reminders, triage · **Depends on:** #55 (MA-13), #57 (MA-15)

As front-desk staff, I want reminder messages drafted when a follow-up is booked, so owners are reminded on time in a consistent voice.

**Context.** Drafting is agentic; scheduling and sending stay deterministic through the existing delivery outbox (`lib/deliveryOutbox.js`) after approval.

**Acceptance criteria**

- [ ] On `followup.scheduled` the agent drafts a message using only the pet's name, the owner's first name, the date and time, the reason, and the clinic location; contact details are added by code at send time, never seen by the agent.
- [ ] If the follow-up has no date, it suggests a recheck date with its reasoning, clearly marked as a suggestion for staff to accept or change.
- [ ] Approved reminders are queued in the delivery outbox for the chosen channel and time; nothing is sent without approval.
- [ ] Code checks the draft contains no URLs, no prices and no clinical advice beyond the recorded follow-up reason.
- [ ] An eval suite (at least 10 cases) gated like MA-07.

**Out of scope.** Two-way owner replies.

### MA-21 — Intake triage agent: urgency and specialty suggestion at check-in

**Status:** Built as a draft agent (2026-12-25). Outstanding: the evaluation suite and gate (MA-32) and clinical review of the red flags (MA-33).

**Type:** Hybrid (agent proposes, code validates/decides) · **Priority:** P2 · **Points:** 8 · **Epic:** D. Specialist agents: billing, summary, reminders, triage · **Depends on:** #55 (MA-13), #57 (MA-15)

As front-desk staff, I want an urgency and specialty suggestion when a pet checks in, so emergencies are seen first and the right vet is assigned.

**Context.** Hybrid: a deterministic red-flag list always wins over the model. The agent never diagnoses. Assumption: a 4-level urgency scale (emergency, urgent, soon, routine).

**Acceptance criteria**

- [ ] A checked-in red-flag symptom list (for example not breathing, seizure, suspected toxin, heavy bleeding, bloat signs) maps to 'emergency' in code before any model call.
- [ ] Otherwise the agent suggests an urgency level, a vet specialty from the roster, and its reasons, quoting the owner's complaint; staff confirm or change it.
- [ ] The suggestion is stored on the visit only after staff confirm; changes are audited.
- [ ] It never writes a diagnosis (checked by code and eval).
- [ ] An eval suite (at least 20 cases) with emergency recall at 100% (red flags) and an under-triage rate threshold; enablement gated like MA-07.

**Out of scope.** Queue ordering in the UI (P2 follow-up).

## Stories from the 2026-12-25 multi-agent review

These extend epics A, C and D and add **Epic E. Runtime integrity**, because MA-24 and MA-28 to MA-30 concern how every agent runs and fit none of the existing epics. MA-24 and MA-17a turned out to match the open issues #85 and #84, which are used instead of duplicates.

### MA-22 — Ask Rx works with the server's own drug catalog

**Status:** Built · **Priority:** P0 · **Points:** 3 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** MA-04

As a veterinarian, I want a valid recommendation to reach me in production, so the feature works where it matters and not only in tests.

**Acceptance criteria**

- [x] The server's lazily loaded catalog exposes every member of the full catalog; a parity test fails if one is missing.
- [x] A consultation through the server's own catalog object returns a verified option with its catalog version.
- [x] A defect in the validator is reported as an agent failure and logged for operators; the model is not asked to retry.

### MA-23 — Every new medication needs its prescriber's approval

**Status:** Built · **Priority:** P0 · **Points:** 3 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** MA-06

As a practice owner, I want every medication approved by the vet it names, so no record claims a sign-off that never happened.

**Acceptance criteria**

- [x] A proposal with any new medication entry can be approved only by its prescribing vet, whether or not it has an FDA citation.
- [x] Any staff member can still reject it, and can still approve visit changes that add no medication.
- [x] The field that used to decide this (`fdaReference`) is chosen by the proposing agent and no longer affects who can approve.

### MA-24 — The agent log names who really sent each message

**Status:** Built. Tracked in the existing issue #85 · **Priority:** P2 · **Points:** 2 · **Epic:** E. Runtime integrity: truthful logs, visible failures, one turn at a time · **Depends on:** MA-01

As a compliance reviewer, I want the permanent log to name the real sender, so I can rely on it.

**Acceptance criteria**

- [x] Ask Rx requests are logged from `ask-rx`, and event-triggered jobs from `workflow`; the clinic agent appears only when it takes part.
- [x] Existing rows are unchanged, still verify, and still show their patient and visit.
- [x] The runbook states the change of wording and when it took effect.

### MA-25 — Rx evaluation evidence expires when the agent's behaviour changes

**Status:** Built · **Priority:** P0 · **Points:** 5 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** MA-07

As a medical director, I want a passing evaluation to count only for the version it tested, so nobody relies on stale evidence.

**Acceptance criteria**

- [x] Reports record a digest of the prompt, tools, catalog, validator and safety rules.
- [x] A digest that no longer matches turns Ask Rx off with reason `agent behavior changed`, and an old report cannot turn it back on.
- [x] Consequence, documented: each catalog refresh needs a new live evaluation before Ask Rx works again.

### MA-26 — Known drug dangers are checked by code

**Status:** Built; lists need clinical review · **Priority:** P0 · **Points:** 5 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** MA-04

As a veterinarian, I want well-known dangers flagged even when the model forgets them.

**Acceptance criteria**

- [x] Code raises alerts for MDR1-sensitive breeds, a second NSAID, an NSAID with a corticosteroid, and recorded pregnancy or lactation.
- [x] Alerts appear in the answer, on the card and in the validation log, separate from the model's own cautions.
- [x] An alert never hides an option, and the text never implies that no alert means safe.

### MA-27 — Record allergies and check them

**Status:** Built · **Priority:** P0 · **Points:** 3 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** MA-26

As a veterinarian, I want recorded allergies checked against each option.

**Acceptance criteria**

- [x] Patients have an `allergies` field, shown in Ask Rx and changed only through approval.
- [x] An allergy to the drug, or to its class (NSAIDs, penicillins, cephalosporins, sulfonamides, corticosteroids), raises an alert.
- [x] `none known` raises nothing; unclear text raises the alert.

### MA-28 — A failed model request is shown as a failure

**Status:** Built · **Priority:** P1 · **Points:** 3 · **Epic:** E. Runtime integrity: truthful logs, visible failures, one turn at a time · **Depends on:** —

As front-desk staff, I want to know when the assistant failed, so I don't assume my request was handled.

**Acceptance criteria**

- [x] When the provider fails, chat and upload show an error, not `done`, and the run is audited as a failure.
- [x] A provider error the runtime recovers from is not reported.
- [x] Provider details go to the operator log, never to the browser.

### MA-29 — One agent turn at a time per session

**Status:** Built · **Priority:** P1 · **Points:** 3 · **Epic:** E. Runtime integrity: truthful logs, visible failures, one turn at a time · **Depends on:** —

As an auditor, I want every tool call recorded under the message that caused it.

**Acceptance criteria**

- [x] A second message during a turn gets 409 `SESSION_BUSY` and starts no run.
- [x] The first turn finishes normally and the session then accepts messages.

### MA-30 — Idle cleanup leaves other work alone

**Status:** Built · **Priority:** P2 · **Points:** 2 · **Epic:** E. Runtime integrity: truthful logs, visible failures, one turn at a time · **Depends on:** —

As front-desk staff, I want a chat proposal to survive when an old upload session times out.

**Acceptance criteria**

- [x] Closing an idle context cancels only that context's proposals.
- [x] Closing the whole session still cancels everything.

### MA-31 — The Rx agent sees clinical data only

**Status:** Built · **Priority:** P1 · **Points:** 3 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** MA-04

As a practice owner, I want owner and billing data kept from the model provider unless it is needed.

**Acceptance criteria**

- [x] Rx reads leave out owner details, staff names, bills, clinic location and DEA numbers.
- [x] Diagnosis, notes, medications and allergies are still available.

### MA-32 — Evaluation gate for the draft agents, with the triage suite

**Status:** Not started · **Priority:** P0 · **Points:** 8 · **Epic:** D. Specialist agents: billing, summary, reminders, triage · **Depends on:** MA-15, MA-16, MA-21

As a medical director, I want triage measured and every draft agent locked until it passes, so an untested agent never reaches a clinic.

**Acceptance criteria**

- [ ] A clinic can enable a draft agent only with a passing live report for the pinned model and current behaviour (as MA-07 and MA-25).
- [ ] At least 20 triage cases, with 100% recall on red flags and a limit on under-triage.
- [ ] Replay runs in CI on every PR; a live run is available from the command line.

### MA-33 — Medical director review of the clinical rule lists

**Status:** Not started; needs a veterinarian · **Priority:** P0 · **Points:** 3 · **Epic:** A. Prescription recommendations (Rx agent) · **Depends on:** MA-26, MA-21

As a medical director, I want to approve the breed, drug, allergy and red-flag lists, because software wrote the first version.

**Acceptance criteria**

- [ ] A named veterinarian reviews `lib/rx/safetyAlerts.js` and the red flags in `lib/agents/specialists.js`, and their changes are made with tests.
- [ ] The review date and reviewer are recorded, and the lists are reviewed again at least yearly.

### MA-34 — Send approved reminders

**Status:** Not started · **Priority:** P2 · **Points:** 8 · **Epic:** D. Specialist agents: billing, summary, reminders, triage · **Depends on:** MA-20

As front-desk staff, I want approved reminders sent on time.

**Acceptance criteria**

- [ ] An email or SMS provider is connected through the delivery outbox; contact details are added by code at send time.
- [ ] Nothing is sent without approval, owners can opt out, and failures are visible.

### MA-35 — Browser tests for automatic drafts

**Status:** Not started · **Priority:** P1 · **Points:** 3 · **Epic:** C. Orchestration layer: registry, hand-offs, triggers, switches, budgets · **Depends on:** MA-15, MA-16

As a developer, I want the switches, draft cards and re-run buttons covered in a real browser.

**Acceptance criteria**

- [ ] Browser tests cover switching an agent, reviewing a draft with its notes, re-running one, and escaping hostile text.

### MA-36 — Evaluation suites for the bill, summary and reminder agents

**Status:** Not started · **Priority:** P0 · **Points:** 5 · **Epic:** D. Specialist agents: billing, summary, reminders, triage · **Depends on:** MA-32, MA-18, MA-19, MA-20

As a practice owner, I want these drafts measured against fixed cases, so staff are not left to catch systematic mistakes.

**Acceptance criteria**

- [ ] At least 15 bill cases (missed services, duplicates, no vet fee, legacy untyped bills), 15 summary cases (including a hidden instruction) and 10 reminder cases.
- [ ] No fabricated drug, dose, number or date in any summary or reminder.
- [ ] Each agent uses the gate from MA-32.
