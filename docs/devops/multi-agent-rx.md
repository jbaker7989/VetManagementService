# Multi-agent: prescription recommendations, agent-to-agent log, FDA prescription records

The clinic now runs two agents.

| Agent | Talks to | Tools | Instructions |
|---|---|---|---|
| **Clinic agent** (`clinic`) | Staff, in chat and free-text uploads | Patient and visit reads and proposed writes; suggests Ask Rx | `agent-home/AGENTS.md`, `agent-home/brain/brain.md` |
| **Prescription recommendation agent** (`rx-recommendation`) | The veterinarian through the Ask Rx route | `find_patient`, `list_visits`, `search_approved_drugs`, `get_approved_drug`; no write tool | `agent-home/agents/rx-recommendation/AGENTS.md` (the clinic's agent definition, verbatim) and `brain.md` (how it works here) |

## Switching the Rx agent on and off

The Rx agent is **off by default**. It runs only when `VET_RX_AGENT_ENABLED=true`; unset, empty or `false` keeps it off, and any other value stops the server at startup. While it is off, `POST /api/visits/:id/rx-consultations` returns 409 with `Prescription recommendations are switched off`. The clinic agent never has a consultation tool in either switch state; it tells vets to use **Ask Rx** on the visit. Keep it off for real clinics until the agent's evaluation gate (#49) passes; #49 replaces this switch with a per-clinic, eval-gated flag. Set it in the VM's `.env` (or a local `.env`), then recreate the container.

## Post-deploy prescription smoke test

After every deploy, `deploy.yml` runs `scripts/smoke-prescription.js` inside the app container. On staging it records one synthetic medication on the `ZZ Deploy Smoke Test` patient and checks all four prescription fields. On every other environment it runs `--config-only` and writes nothing. A failure rolls the deploy back and opens an issue. See the production runbook for details.

## How a consultation runs

1. A veterinarian starts **Ask Rx** on the visit through `POST /api/visits/:id/rx-consultations` with `{ sessionId, question }` (1–4000 characters). Code looks up the visit and patient; the clinic agent only suggests Ask Rx and never routes a consultation or suggests drugs. Machine clients are refused, including clients with chat permission.
2. `lib/rxAgent.js` checks the **trusted** initiator of the consultation, never anything the model sends. Only staff with the `veterinarian` role can consult the Rx agent. The one exception is local single-user development, where no `VET_CLINIC_ID` is set and the local user is trusted exactly as approvals already trust them. Anyone else is told only a veterinarian can ask, and nothing is sent.
3. The request is **logged permanently before** the Rx agent sees it.
4. A fresh Rx session (`pi-coding-agent`, its own instructions only) reads the patient and visit, searches the FDA catalog, and returns JSON matching `recommendationSchema` in `lib/rx/recommendation.js`, with at most five options. Each of its tool calls is traced under the same workflow run as the consultation (`source: ui`).
5. The raw text is stored as a `response`, followed by a `validation` message containing `{ recommendation, rejected, errors }`.
   - Code checks each citation against the bundled catalog (`drugCatalog.get`), and checks the patient's species, the name, the route and the prescription flag.
   - Both label quotes, and any label-sourced caution, must be case-sensitive substrings of the section after normalising whitespace only. Rewritten units, paraphrases and reordered text fail.
   - Invalid options are dropped, and code computes `rejectedCount`.
   - Invalid JSON, more than five options or inconsistent response fields cause one retry in the **same session**. The validation errors are logged as another `request`, and the retry's raw `response` and `validation` are also stored. A second failure appends `error` and returns `unverifiable` with no recommendation.
   - Every message shares the conversation id and workflow run id and is part of the permanent hash chain. An `rx.validation` audit event links to the protected validation row and records the attempt, the rejection count and a closed-vocabulary outcome reason; the detailed rejection reasons stay in that row. No raw model text goes into audit metadata.
6. Success resolves to `{ ok: true, conversationId, recommendation, answer }`, and failure to `{ ok: false, code, message }` (with `denied: true` for a role denial). Codes are `not_veterinarian`, `log_unavailable`, `agent_failed`, `unverifiable`, or `disabled`. `answer` is a deterministic plain-text rendering of the accepted JSON only; rejected options never reach the caller.
   - The route returns `{ conversationId, recommendation, answer }` to the veterinarian, after the answer or failure has been logged permanently.
   - Each consultation has its own conversation id, including repeated consultations on one visit.
7. The veterinarian chooses. The clinic agent adds a medication only after the veterinarian has chosen the drug, dose, frequency, route and instructions, and puts the chosen citation in `fdaReference`. The change still waits for staff approval.

`RX_CONSULT_PER_HOUR` defaults to 10 per veterinarian id per hour (IP in local development). Excess calls return 429 with `Retry-After`; the limit is in memory per server process. Non-vets receive an audited 403 with no A2A row, unknown visits or patients return 404, invalid questions return 400, log/audit unavailability returns 503, and agent failure or unverifiable output returns 502. The route starts and ends an audited workflow run.

If a log write fails, the consultation stops and returns nothing, so no agent-to-agent traffic goes unrecorded.

## FDA drug catalog

- Data: `agent-home/rx/fda-approved-drugs.json`, checked in, so the server needs no outbound network.
- Source: 21 CFR parts 520 (oral), 522 (implantation or injectable), 524 (ophthalmic and topical), 526 (intramammary) and 529 (certain other dosage forms). These are FDA CVM's codified approved new animal drugs. Each section's labeled conditions of use (species, amount, indications, limitations) are stored verbatim. The FDA Green Book lists the same approvals but without dosing. Its download service (animaldrugsatfda.fda.gov) did not answer when the catalog was built.
- Refresh (FDA amends these parts several times a month; the catalog records its `asOf` date):

  ```bash
  node scripts/import-fda-drugs.js               # latest eCFR issue
  node scripts/import-fda-drugs.js --date 2026-12-17
  node scripts/import-fda-drugs.js --from <dir> --as-of 2026-12-17   # pre-downloaded part520.xml … part529.xml
  ```

  The script refuses to write a catalog with fewer than 100 sections. Review the diff and run `npm test` before committing a refresh.
- Labeled use only: the catalog has no extra-label (AMDUCA) guidance, compounding, or human drugs. The Rx agent says so when a question needs them.

## Agent-to-agent message log (permanent)

There is no PostgreSQL database in this app. The clinic's durable store is the SQLite storage authority (`lib/storage/sqliteAuthority.js`, one `vetscribe.sqlite` per clinic volume), behind the storage port in `lib/storage/authorityPort.js`. The log lives there, so a future PostgreSQL adapter carries it over by implementing the same three port methods.

- Table `agent_messages` (schema version in `meta.agent_message_schema_version`). It stores the full text of every message, with sender, receiver, kind (`request`, `response` or `error`), conversation id, workflow run id, the trusted initiator, and the time.
- **Append-only at the database level**: triggers reject every `UPDATE` and `DELETE`, the same as `audit_events`.
- **Hash-chained**: each row's `hash` is SHA-256 over the previous row's hash plus the canonical message, so any edited, reordered or removed row is detectable (`store.verifyAgentMessages()`).
- **Audited**: each message commits in the same transaction as an `agent.message` audit event. The event carries the agents, the kind and the length, never the text. The audit archive (`docs/devops/archive-runbook.md`) therefore keeps independent evidence of every message.
- Restores and reverts (`lib/backups.js`) replace patient and visit records only; they never touch this table.
- Read it: `GET /api/audit/agent-messages` (clinic admin, or a machine client with `audit-read`). The response includes `chain: { ok, count }` for the whole log. Every read is itself audited as `agent_messages_read`.
- Messages can contain clinical details and owner names. Treat database copies and backups with the same care as the clinic records.

## FDA prescription records

Every **new** medication entry is a prescription record. The store completes and checks it when it is saved (`lib/prescriptions.js`):

| Field | Comes from |
|---|---|
| `prescribedBy` | `prescribedBy` from the request, else the visit's assigned veterinarian. It must match a name on `agent-home/veterinarians.json`, and is saved with the roster's spelling. |
| `ownerName` | Always the patient record's owner name; a value sent in the request is ignored |
| `prescribedAt` | Always the server's save time (ISO 8601, UTC) |
| `location` | Always `VET_CLINIC_LOCATION`; a value sent in the request is ignored |
| `fdaReference` | Optional; the citation the dose came from |

If any value is missing, the whole change is refused and nothing is saved. The agent tool checks before creating a proposal, so staff never approve something that cannot be saved. Existing medication entries are not backfilled.

**Deployment action:** set the `VET_CLINIC_LOCATION`, `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL` variables on each GitHub environment (staging, production). `deploy.yml` writes them into the VM's `.env` on every deploy, and a deploy fails if any is missing. For local runs, set them in `.env`.

## Model

Both agents use pi-coding-agent's default model unless `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL` are set. When set, the same pin applies to both agents. Pin it in each deployment so the agents never fall back to a machine's stored login.

## Dose calculation

`lib/rx/dose.js` performs deterministic label arithmetic without a model, network,
UI, or writes. Its inputs are a catalog `section`, the validated verbatim
`labelAmountQuote`, a saved `patient`, and an explicit `now` (Date, ISO timestamp,
or epoch milliseconds). The quote must occur in the section text, allowing only
whitespace normalization.

The store owns `patient.weightRecordedAt`: it sets the server save timestamp when
creating a non-null `weightKg` or changing it, clears the date when clearing the
weight, and preserves it on unrelated changes or an unchanged weight. Caller
values are stripped before store request fingerprints and from structured intake.
The field is absent from the model's patient input schema. Existing weights are
never backfilled; an absent/null date requires a newly recorded, changed weight.

`RX_WEIGHT_MAX_AGE_DAYS=30` sets the inclusive freshness limit. Empty/unset uses
30; non-finite, negative, whitespace-only, or unsafe day values stop module load.
Zero accepts only a weight recorded exactly at `now`; fractional days are valid.
`maxAgeDays` can override the default for an individual calculation. Missing,
invalid, future or stale weight dates refuse calculation with a reason; callers
should request a current recorded weight.

The module exports:

- `parseLabelAmount(quote)`: `{ kind: "per-weight", unit: "mg", perKg, perLb,
  phases, frequencyText }`. Each phase has `label` (`loading`, `maintenance`, or
  null), `perKg`/`perLb` ranges and verbatim `frequencyText`. Multiple phases have
  null top-level rates and an empty top-level frequency. Explicit alternatives
  such as carprofen's once/twice-daily schedules have separate null-labeled
  phases: choose one regimen, never add them together.
- `calculateDose({ section, labelAmountQuote, patient, now, maxAgeDays })`:
  `{ kind: "calculated", phases: [{ label, minMg, maxMg, formula, frequencyText }] }`.
  All dose multiplication uses decimal rationals (BigInt), exactly 2.20462 lb/kg,
  and half-up rounding to 0.1 mg. Formulas display weight to 0.1 but calculate
  using its full precision: `2 mg/lb × 66.1 lb = 132.3 mg once daily`.
- Both return `{ kind: "unparseable", reason }` on refusal, with no numeric
  result. Present label refusals as **calculate manually**. Supported amounts
  include single/range mg/kg and mg/lb, spelled-out units, equivalent pairs,
  loading/maintenance and explicit alternatives. For rounded equivalent kg/lb
  pairs, kg is authoritative; pairs differing by more than 5% are refused.
  Surface-area, animal/head, feed/water, directions without an amount, volumes,
  other units, combinations, titration, dose caps, divided daily doses and
  infusions require manual calculation. Over-precise numeric literals that
  cannot round-trip through the numeric API are also refused.
- `suggestTablets({ section, targetMg, minMg = targetMg, maxMg })`: a **suggestion**
  `{ strengthMg, count, deliveredMg, differencePct }`, or `null`. Strengths come
  only from `(a) Specifications` tablet, caplet or chewable text. It selects the
  fewest tablets of one strength within the inclusive range, allowing halves
  only for explicitly scored formulations, and never exceeding `maxMg`.
  Supply `minMg` explicitly for a labeled range; the default treats the target
  as the lower bound. Ties prefer the smallest absolute percentage difference
  (rounded to 0.1%), then lower strength. `null` means invalid bounds, missing
  or ambiguous/combination specifications, or no permitted count in range;
  calculate manually. It never substitutes a strength from a dosing table.

`test/fixtures/rx-dose-cases.json` preserves exact quotes from 42 real dog/cat
catalog sections, with independent expected rates or refusal reasons. Seeded
properties cover monotonicity, exact kg/lb equivalence, tablet bounds/minimality,
and numeric-free refusals. The catalog has no en-dash amount or dog/cat amount
using “as directed”, g/ton or per head; synthetic unit cases cover those forms.

Saving calculation inputs, formula, results and catalog date on prescription
records is deferred to #45, along with the card and its suggestion/manual labels.
