# Multi-agent: prescription recommendations, agent-to-agent log, FDA prescription records

The clinic runs a clinic agent, a prescription agent, and four draft-only agents described in [autonomous-agents.md](autonomous-agents.md). This page covers the first two.

| Agent | Talks to | Tools | Instructions |
|---|---|---|---|
| **Clinic agent** (`clinic`) | Staff, in chat and free-text uploads | Patient and visit reads and proposed writes; suggests Ask Rx | `agent-home/AGENTS.md`, `agent-home/brain/brain.md` |
| **Prescription recommendation agent** (`rx-recommendation`) | The veterinarian through the Ask Rx route | `find_patient`, `list_visits`, `search_approved_drugs`, `get_approved_drug`; no write tool | `agent-home/agents/rx-recommendation/AGENTS.md` (the clinic's agent definition, verbatim) and `brain.md` (how it works here) |

## Switching the Rx agent on and off

The Rx agent is **off by default**. It runs only when `VET_RX_AGENT_ENABLED=true`; unset, empty or `false` keeps it off, and any other value stops the server at startup. While it is off, `POST /api/visits/:id/rx-consultations` returns 409 with `Prescription recommendations are switched off`. The clinic agent never has a consultation tool in either switch state; it tells vets to use **Ask Rx** on the visit. Keep it off for real clinics until the agent's evaluation gate (#49) passes; #49 replaces this switch with a per-clinic, eval-gated flag. Set it in the VM's `.env` (or a local `.env`), then recreate the container.

## Post-deploy prescription smoke test

After every deploy, `deploy.yml` runs `scripts/smoke-prescription.js` inside the app container. On staging it records one synthetic medication on the `ZZ Deploy Smoke Test` patient and checks all four prescription fields. On every other environment it runs `--config-only` and writes nothing. A failure rolls the deploy back and opens an issue. See the production runbook for details.

## How a consultation runs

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

```mermaid
flowchart TD
  raw["Rx agent output"] --> json{"Bare JSON or one<br/>fenced json block?"}
  json -- no --> retry
  json -- yes --> schema{"Matches schema?<br/>≤ 5 options"}
  schema -- no --> retry
  schema -- yes --> each["For each option"]
  each --> c1{"cfr exists<br/>in catalog?"}
  c1 -- no --> drop["Drop option<br/>rejectedCount + 1"]
  c1 -- yes --> c2{"Species on<br/>the label?"}
  c2 -- no --> drop
  c2 -- yes --> c3{"Amount + indications<br/>quoted verbatim?"}
  c3 -- no --> drop
  c3 -- yes --> c4{"Name and Rx-only<br/>flag match?"}
  c4 -- no --> drop
  c4 -- yes --> keep["Keep option"]
  keep --> doseCalc["Dose calculator<br/>weight ≤ 30 days old"]
  retry{"First attempt?"} -- yes --> again["Send errors back<br/>one retry"] --> raw
  retry -- no --> unv["unverifiable · 422<br/>nothing shown"]
```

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
6. Success resolves to `{ ok: true, conversationId, recommendation, answer }`, and failure to `{ ok: false, code, message }` (with `denied: true` for a role denial). Codes are `not_veterinarian`, `log_unavailable`, `agent_failed`, `unverifiable`, `disabled`, `catalog_expired`, `patient_deceased`, `not_found` (no such patient), `species_missing` (no species on the patient) or `invalid_species` (a species that isn't recognised). `not_veterinarian`, `catalog_expired`, `patient_deceased`, `not_found`, `species_missing` and `invalid_species` are returned before any request is logged or the model is called. `answer` is a deterministic plain-text rendering of the accepted JSON only; rejected options never reach the caller.
   - The route returns `{ conversationId, recommendation, answer }` to the veterinarian, after the answer or failure has been logged permanently.
   - Each consultation has its own conversation id, including repeated consultations on one visit.
7. The veterinarian chooses. The clinic agent adds a medication only after the veterinarian has chosen the drug, dose, frequency, route and instructions, and puts the chosen citation in `fdaReference`. The change still waits for staff approval.

`RX_CONSULT_PER_HOUR` defaults to 10 per veterinarian id per hour (IP in local development). Excess calls return 429 with `Retry-After`; the limit is in memory per server process. Non-vets receive an audited 403 with no A2A row, unknown visits or patients return 404, a patient with no species or an unrecognised species returns 422 with a message saying to update the species, invalid questions return 400, log/audit unavailability returns 503, unverifiable output returns 422 (nothing is shown), and agent failure returns 502. The route starts and ends an audited workflow run.

If a log write fails, the consultation stops and returns nothing, so no agent-to-agent traffic goes unrecorded.

## FDA drug catalog

- Data: `agent-home/rx/fda-approved-drugs.json`, checked in, so the server needs no outbound network.
- Source: 21 CFR parts 520 (oral), 522 (implantation or injectable), 524 (ophthalmic and topical), 526 (intramammary) and 529 (certain other dosage forms). These are FDA CVM's codified approved new animal drugs. Each section's labeled conditions of use (species, amount, indications, limitations) are stored verbatim. The FDA Green Book lists the same approvals but without dosing. Its download service (animaldrugsatfda.fda.gov) did not answer when the catalog was built. Importing it is planned in #97.
- Refresh (FDA amends these parts several times a month; the catalog records its `asOf` date):

  ```bash
  node scripts/build-catalog.js               # latest eCFR issue
  node scripts/build-catalog.js --date 2026-12-17
  node scripts/build-catalog.js --from <dir> --as-of 2026-12-17   # pre-downloaded part520.xml … part529.xml
  node scripts/catalog-diff.js <old-catalog.json> <new-catalog.json> --out <report-dir>
  ```

  The importer CLI and its existing flags still work and delegate to the same build. `--out <dir>` builds into a separate directory. Each build writes `fda-approved-drugs.json`, `catalog-manifest.json`, `catalog-diff.json` and `catalog-diff.md`. The manifest records the monthly `catalogVersion`, build time, each source's date/URL/fetch time, raw input SHA-256 hashes and record count. The current migration uses no network: absent original inputs are recorded as an empty list with a migrated note and unknown fetch time (`null`). Only eCFR is included until #97–#99.

  The build refuses fewer than 100 eCFR sections. A source error names the source and reason and leaves all existing files untouched. Every output is staged before any rename; publication errors restore prior files. Each rename is atomic, but this is not a filesystem transaction across four files: concurrent readers or a process/host crash during publication can observe a mixed generation. Run builds offline from the serving process and restart after publishing. Review the diff and run `npm test` before committing a refresh.

  File-backed catalog loads require the adjacent `catalog-manifest.json` and expose `catalogVersion` and `sourceAsOf`. Drugs carry `status`, `withdrawal` and `sources`. Withdrawn records remain available by CFR for history, but search omits them and recommendation validation rejects them with `drug is withdrawn`. Code adds the catalog version to accepted recommendations and every A2A validation row; model recordings need no new field.
- **Automatic refresh (planned, feature #95).** Today the catalog is refreshed by hand. Once #96–#102 land, it works like this:
  - A GitHub Action (`fda-catalog-refresh.yml`, #100) rebuilds the catalog on **1 January and 1 July at 06:00 US Eastern**. The cron is `0 11 1-8 1 *` and `0 10 1-8 7 *` in UTC, and days 2–8 are daily retries.
  - The build pulls from the eCFR, the Green Book (#97), labels for every species from Animal Drugs @ FDA (#98) and CVM withdrawal and safety notices (#99). It writes a manifest and a diff report (#96).
  - The refresh PR is opened by a GitHub App. It merges automatically when CI passes, unless more than 5% of drugs are removed, the drug count falls below the floor, or the sources disagree (#101). The normal CD pipeline then deploys it.
  - If the last retry fails, the workflow opens a P1 issue.
  - Ask Rx warns once the catalog is more than 190 days old and returns 409 once it is more than 365 days old (`RX_CATALOG_WARN_DAYS`, `RX_CATALOG_BLOCK_DAYS`; #102).
  - Active prescriptions affected by a withdrawal or label change are flagged for the prescribing vet (#103).
  - The clinic server itself never contacts FDA.
- Labeled use only: the catalog has no extra-label (AMDUCA) guidance, compounding, or human drugs. The Rx agent says so when a question needs them.

### Refresh schedule and pipeline (planned, #95)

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
stateDiagram-v2
  [*] --> Fresh: refresh merged and deployed
  Fresh --> Warning: catalog age > 190 days
  Warning --> Blocked: catalog age > 365 days
  Warning --> Fresh: next refresh deployed
  Blocked --> Fresh: refresh deployed
  Fresh: Fresh, recommendations as normal
  Warning: Warning, shown on every recommendation and in the A2A log
  Blocked: Blocked, Ask Rx returns 409, rest of the app works
```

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

### Prescription flow

```mermaid
flowchart LR
  pick["Vet picks an option<br/>on the visit (#45)"] --> propose["Medication proposed"]
  propose --> fill["Server fills FDA fields<br/>prescribedBy · ownerName<br/>prescribedAt · location"]
  fill --> complete{"All four<br/>present?"}
  complete -- no --> refuse["Refused"]
  complete -- yes --> approve{"Approved by the<br/>prescribing vet? (#48)"}
  approve -- no --> cancel["Cancelled"]
  approve -- yes --> save[("Saved with revision<br/>+ audit event")]
```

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

#### Plausible weight per species (#239)

The calculator refuses a weight outside its species' plausible range with reason
`weight-implausible`, and the Ask Rx card says "Check the recorded weight" with no
calculated dose. A patient whose species has no range gets `weight-range-unknown`
and no dose. The ranges catch typing and unit slips, not unhealthy weights. They
live in `lib/rx/weightRanges.js`, and species synonyms resolve as in
`lib/rx/species.js`.

| Species | Min kg | Max kg | | Species | Min kg | Max kg |
| --- | --- | --- | --- | --- | --- | --- |
| dog | 0.1 | 120 | | goat | 1 | 180 |
| cat | 0.05 | 20 | | chicken | 0.02 | 8 |
| horse | 10 | 1,500 | | turkey | 0.03 | 30 |
| cattle | 10 | 1,600 | | fish | 0.001 | 50 |
| swine | 0.5 | 500 | | ferret | 0.1 | 3.5 |
| sheep | 1 | 200 | | rabbit | 0.03 | 12 |
| | | | | bird | 0.005 | 15 |

**Source:** a software draft approved by the clinic owner on 2026-12-26. **The
medical director must review these ranges before clinical use (MA-33, #164).**
Changing a value changes the Rx behaviour digest, so Ask Rx needs a new live report.

The module exports:

- `parseLabelAmount(quote)`: `{ kind: "per-weight", unit: "mg", perKg, perLb,
  phases, frequencyText }`. Each phase has `label` (`loading`, `maintenance`, or
  null), `perKg`/`perLb` ranges and verbatim `frequencyText`. Multiple phases have
  null top-level rates and an empty top-level frequency. Explicit alternatives
  such as carprofen's once/twice-daily schedules have separate null-labeled
  phases: choose one regimen, never add them together.
- `calculateDose({ section, labelAmountQuote, patient, now, maxAgeDays })`:
  `{ kind: "calculated", phases: [{ label, minMg, maxMg, isRange, formula, frequencyText }] }`.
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
- `suggestTablets({ section, targetMg, minMg = targetMg, maxMg = targetMg, isRange = minMg !== maxMg })`:
  returns `{ strengthMg, count, deliveredMg, differencePct }` or `{ reason }`.
  Strengths come only from `(a) Specifications` tablet, caplet or chewable text;
  halves require explicit scoring for that formulation. A single-value label
  selects the nearest delivered dose within inclusive ±`RX_TABLET_TOLERANCE_PCT`%.
  The default is **10**, signed off by the product owner on #75 before merge.
  Empty/unset uses 10; the setting must be a finite positive number at most 25,
  otherwise startup stops. Both over and under the calculated dose are permitted.
  Tolerance comparisons use exact decimal rationals before display rounding.
  Ties prefer fewer tablets, then lower strength. Range labels retain the inclusive
  min/max bounds and fewest-tablet policy; `isRange` retains range semantics even
  if display rounding collapses both bounds. Ties prefer smaller exact error, then
  lower strength. A parseable total-mg maximum (for example, "not to exceed
  100 mg") is a hard delivery cap, including the boundary. If multiple totals
  are stated, use the lowest. Per-weight wording such as "up to 4 mg/kg" or
  "up to 2 mg per pound" is not a total cap and leaves range selection intact.
  Fixed-dose selection also considers the greatest count below the cap, so a
  tolerated smaller count remains available. Unsupported total-mg cap wording
  refuses with `labeled-maximum`; dose quotes that the conservative amount parser
  cannot interpret still require manual calculation. No strength is inferred from
  dosing tables.
  No fit returns `outside-tolerance`, `below-smallest-strength` (target below the
  smallest permitted whole/half strength and no tolerated fit), `no-strengths`
  (missing, ambiguous or combination specifications), or `labeled-maximum`
  (a total maximum prevents all otherwise permitted candidates, or cannot be
  parsed safely). The UI contract validates this closed reason list. The card shows
  delivered mg, the signed percentage difference rounded to 0.1%, or the closed reason.

`test/fixtures/rx-dose-cases.json` preserves exact quotes from 42 real dog/cat
catalog sections, with independent expected rates or refusal reasons. Seeded
properties cover monotonicity, exact kg/lb equivalence, tablet bounds/minimality,
and numeric-free refusals. The catalog has no en-dash amount or dog/cat amount
using “as directed”, g/ton or per head; synthetic unit cases cover those forms.

Saving calculation inputs, formula, results and catalog date on prescription
records is deferred to #45, along with the card and its suggestion/manual labels.

## Eval-gated clinic flag (#49)

`VET_RX_AGENT_ENABLED=true` permits construction of the Rx agent. Each consultation also requires the persisted clinic flag `rx-recommendation`; the default is off. The normal production agent wrapper and Ask Rx HTTP route both check the gate. A disabled route retains HTTP 409 and `Prescription recommendations are switched off`.

Authenticated staff with role `admin` can read `GET /api/admin/rx-recommendation` and write `PUT /api/admin/rx-recommendation` with JSON `{ "enabled": true }` or `{ "enabled": false }`. Browser requests use the existing same-origin/OIDC protections. Staff veterinarian, anonymous and machine identities cannot administer the flag. The status is `{ enabled, reason, model, report: { id, date, sha256 } | null }`. Enabling without a stored passing live report for the current pinned model returns 409; a model mismatch produces status reason `model changed`. The deployment switch remains an independent kill switch. Disabling never needs an eval report.

Create the report with the CLI documented in [eval-suite.md](eval-suite.md). Reports are immutable protected validation messages; each successful enable decision references the exact report message. Enable/disable successes and refusals append `rx.enablement` events, with approve/reject decisions. The latest successful decision is the durable clinic flag, so failed audit writes cannot turn it on. No report ingestion HTTP endpoint exists. A successful report has no time-based expiry; a changed case suite, pinned model or agent behaviour requires matching evidence. MA-25: the report carries a digest of the Rx prompt, tools, catalog, validator and safety rules. **Every catalog refresh and every Rx code or prompt change therefore turns Ask Rx off until a new live report passes and an admin enables it again**, with status reason `agent behavior changed`. Plan a live evaluation into each refresh.

The enablement policy (case-suite digest and thresholds) loads once per process, shared by concurrent status checks. Restart the service after deploying suite or threshold changes. Each stored report still must match that deployed policy and the current model pin; caching does not relax those checks.
### Controlled substances (MA-08)

Every bundled FDA catalog section carries `deaSchedule` (`II`, `III`, `IV`,
`V`, or `null`). `scripts/build-catalog.js` imports 21 CFR part 1308 as a separate
DEA source, matches whole ingredient names in the section title, and applies
reviewed aliases in `agent-home/rx/dea-overrides.json`. It does not match warnings
or incidental mentions in label prose. Combinations use the most restrictive
matched schedule; concentration exemptions and state rules need separate review.
The known-ingredient floor aborts publication on missing or wrong classifications.

Normal online builds fetch part 1308 for the FDA source date and record its hash
and provenance. Offline `--from` builds use the checked-in, trimmed
`test/fixtures/dea-part1308.xml` snapshot (2026-12-17); use `--dea-from <xml>` with
`--date YYYY-MM-DD` for a different archived DEA input. Update and review the
snapshot and override list when regulations change.

To annotate an existing catalog without fetching FDA parts or changing their
text/date: `node scripts/build-catalog.js --dea-only`. This uses the archived DEA
snapshot unless `--dea-from` is supplied. It retains FDA provenance and adds DEA
provenance, publishing through the same staging and rollback path.

Controlled options remain visible in Ask Rx with a schedule badge, a disabled
Prescribe this button, and an explanation that DEA records are coming in MA-09.
The schedule attached to HTTP options comes from the trusted catalog, never the
model. Store preflight and transactional writes independently refuse newly
submitted medications whose FDA reference is scheduled, including manual/MCP
writes. Existing histories still load and unrelated visit edits still save.
There is no caller-supplied DEA-field bypass before MA-09 is implemented.

### Prescriber sign-off (MA-06)

For clinic deployments with staff OIDC, link each prescribing veterinarian's
`agent-home/veterinarians.json` entry to their stable `VET_STAFF_MEMBERS` ID using
`staffId`. Links must name existing staff IDs and cannot be reused by two roster
entries; invalid links prevent startup. The linked account must have the
`veterinarian` role to approve prescriptions.

Every proposal containing a new medication, with or without `fdaReference` and
including manual entry, requires that prescriber's own approval (MA-23). Medication `prescribedBy` takes
precedence over the proposed or current visit assignment. The server rechecks
roster links at decision time. Missing links, unreadable/invalid roster data,
unknown prescribers, or multiple prescribing vets block approval. Split a
multi-prescriber proposal into separate changes; delegation is not supported.
Any staff reviewer may reject a proposal, with their identity recorded in the
audit trail. Denied approvals remain pending and are audited.

Without clinic identity/OIDC, local development retains anonymous approval and
skips staff-link validation. This mode is for local development, not production;
it provides no verified prescriber sign-off.

Medication arrays passed to `upsert_visit` append prescriptions to the existing
visit. Submit only new entries; resending an existing medication creates another
prescription and still requires its prescriber's sign-off. Existing stored
medications do not determine who signs a new proposal. Omit `medications` for
unrelated visit edits. Propose each prescriber's medications separately when
several veterinarians are prescribing.

### Catalog age (#102)

Age is UTC calendar days since `sources.ecfr.asOf` in the bundled manifest, not
its build time. `RX_CATALOG_WARN_DAYS` (default 190) and
`RX_CATALOG_BLOCK_DAYS` (default 365) must be positive whole numbers with warning
below blocking; invalid configuration refuses server startup.

After 190 days, successful plain-text answers and Ask Rx cards warn that the
scheduled update may have failed and advise checking with the administrator.
Consultation responses include `catalog: { version, asOf, ageDays, stale }`;
validation-message content records `stale`. After 365 days, consultations return
an audited 409 with `error: "The FDA drug catalog is out of date"` and `asOf`
before model calls or A2A writes. The card disables Ask Rx and explains why.

`GET /api/rx/status` retains deployment/clinic `enabled` and separately reports
`catalog.blocked` plus the error and source date when blocked. This lets the UI
show the disabled action. `/health` and `/readyz` include catalog version, source
date, age, stale and blocked flags; an old catalog does not change probe status.
Startup logs the stale warning. Both prescription smoke modes include
`FDA catalog within age limit`: `ok: false` over the block threshold, or
`warning: true` over the warning threshold. Inspect the scheduled refresh workflow
and its PR, repair failures and review/merge a fresh catalog; do not change the
manifest date to dismiss the warning. Tests can inject `now()` and
`catalogManifest` into the app, Rx agent and smoke runner.

### Safety alerts and allergies (MA-26, MA-27)

After validation, `lib/rx/safetyAlerts.js` checks each accepted option against the patient record, without a model. It covers a recorded allergy to the drug or its class, MDR1-sensitive breeds, a second NSAID, an NSAID with a corticosteroid, and recorded pregnancy or lactation. Alerts appear above the model's own cautions and in the validation log. They never hide an option.

**These lists were drafted by software. A veterinarian must review them before clinical use (MA-33). No alert does not mean a drug is safe.**

### Who sent each message (MA-24)

Ask Rx requests are logged from `ask-rx`, because the route sends them. Rows written before MA-24 name `clinic` as the sender although the clinic agent took no part. The log is append-only, so those rows stay as they are; record the date you deploy MA-24 with your audit evidence.
