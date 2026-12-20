# PRD: Multi-agent prescription recommendations and the FDA drug catalog

**Category:** Planning & Alignment
**Owner:** Jason Baker (PM)
**Last updated:** 2026-12-20
**Status:** v1. Some of this is built on `main` (8912cb8); the rest is planned. Each requirement below is marked **Built**, **Partly built** or **Planned**, with its GitHub issue.
**Related:**
- [Feature MA-001: multi-agent clinic](feature-multi-agent-clinic.md) (epic #64)
- Feature #95: FDA CVM catalog refresh
- [MRD](../01-strategy-and-vision/mrd-market-requirements.md)
- [Flagship PRD](prd-agentic-intake-and-treatment.md)
- [Operations guide](../../devops/multi-agent-rx.md)

---

## 1. Summary

A veterinarian can ask a second, specialist agent, the **prescription recommendation agent**, which FDA-approved animal drugs suit the pet in front of them.

- It answers only from a bundled catalog of FDA CVM approvals. That catalog is built from 21 CFR parts 520, 522, 524, 526 and 529.
- It quotes each drug's labeled amount and indications word for word, with the regulation citation.
- It lists cautions and the questions the vet still needs to answer.
- It never writes to a record.

Code checks every citation and quote before the vet sees them. Code also routes the consultation, enforces the vet-only rule, and calculates weight-based doses. Every message between the two agents is stored permanently.

The catalog is useful only while it is current. Twice a year, on **1 January and 1 July**, a scheduled job will pull the latest FDA CVM data (eCFR, Green Book, product labels and withdrawal notices). It rebuilds the catalog, merges the change automatically behind safety checks, and deploys it. The app warns about an old catalog and eventually refuses to use one.

### System view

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

## 2. Problem and goals

**Problem.** Choosing a drug means checking the species, the labeled dose, interactions, breed sensitivities and approval status. That information is scattered across regulations, labels and notices, and it changes. A general-purpose LLM asked "what should I prescribe?" may invent a drug, a dose or a citation. An unchecked answer is a patient-safety and liability risk.

**Goals**
- G1. A vet can get FDA-approved, labeled options for one patient and one visit in under a minute, without leaving the visit.
- G2. **Nothing reaches the vet without being checked against the source.** Every drug, citation and quoted label passage is verified in code against the FDA catalog.
- G3. The vet always decides. Neither agent writes a prescription, and a chosen drug goes through the normal approval gate.
- G4. Every agent-to-agent message is permanent, complete, attributed and tamper-evident.
- G5. Prescription records meet FDA record-keeping needs: prescribing vet, owner name, date and time, and clinic location.
- G6. The drug reference is never more than about six months behind FDA, and the app says when it is.

**Non-goals**
- N1. Extra-label use (AMDUCA), compounding and human drugs. These are out of the catalog; extra-label recording is #52, later.
- N2. Advice that owners see.
- N3. DEA controlled-substance prescribing. These drugs are blocked until #50 and #51.
- N4. The clinic agent suggesting drugs. It directs vets to **Ask Rx** instead.

## 3. Users and scenarios

**Primary: veterinarian (Dr. Alvarez).** Secondary: practice manager or admin (audit and catalog health), and the IT or integrator role (deploys and the refresh bot). See [Personas](../01-strategy-and-vision/personas-and-jtbd.md).

- **A. Ask Rx.**
  1. On Biscuit's visit, a 30 kg Labrador with osteoarthritis, Dr. Alvarez asks "NSAID options?".
  2. The Rx agent reads the patient and visit, searches the catalog for dogs, and returns up to five options. Each option carries its citation, route, Rx-only flag, the verbatim labeled amount and indications, and cautions. A caution is marked *label* only when it is copied from the label text; otherwise it is *clinical knowledge to verify*.
  3. Code then calculates the dose from Biscuit's recently recorded weight, for example `2 mg/lb × 66.1 lb = 132.3 mg once daily`, and suggests a tablet count.
- **B. The vet prescribes.** The vet picks an option. The medication is proposed through the approval gate, with the vet, owner name, date and time, and location filled in by the server. Only the prescribing vet can approve an Rx-sourced medication (#48).
- **C. No approved option.** The agent says plainly that the catalog has nothing labeled for this species and condition, and lists the questions to resolve.
- **D. The catalog changes.** On 1 July the refresh finds that a drug Biscuit is on was withdrawn. The catalog updates, Ask Rx stops offering the drug, and Dr. Alvarez sees it under "Catalog changes affecting your patients".

## 4. Functional requirements

### 4.0 Consultation flow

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

### 4.1 Routing and access

| ID | Requirement | Status |
|---|---|---|
| FR-1 | Ask Rx is a deterministic route, `POST /api/visits/:id/rx-consultations`, taking a question of 1–4000 characters. Code looks up the visit and patient. | **Built** (#44) |
| FR-2 | Only a signed-in user with the `veterinarian` role can consult. The role is checked on the trusted actor, never on model input. Machine clients are refused. | **Built** (#44) |
| FR-3 | The clinic agent has no consult tool. When asked what to prescribe, it points the vet to Ask Rx. | **Built** (#44) |
| FR-4 | A limit of 10 consultations per vet per hour (`RX_CONSULT_PER_HOUR`), returning 429 with `Retry-After`. | **Built** (#44); the IP fallback behind the proxy is bug #82 |
| FR-5 | An off switch, `VET_RX_AGENT_ENABLED`, which is off by default. Any value other than `true` or `false` stops startup. When off, Ask Rx returns 409. | **Built** (#43) |
| FR-6 | The Rx agent can read only the consulted patient and visit. The question is screened for prompt injection. | **Planned**: bug #79 |
| FR-7 | Ask Rx is refused for deceased patients. | **Planned**: bug #74 |

### 4.2 Recommendation content and validation

| ID | Requirement | Status |
|---|---|---|
| FR-8 | The agent returns strict JSON: up to five options, each with `cfr`, name, route, `rxOnly`, species, `labelAmountQuote`, `indicationsQuote` and cautions, plus `questions` and a "no approved option" result. | **Built** (#46) |
| FR-9 | Code drops any option whose citation doesn't exist, whose species isn't labeled for that drug, whose quote isn't verbatim, or whose name or Rx flag doesn't match the catalog. Each drop is counted. One retry is allowed with the errors fed back; after that the result is `unverifiable`, with a 422, and nothing is shown. | **Built** (#46); gaps are bugs #71 and #72 |
| FR-10 | Free text (cautions, questions and the "no option" reason) must not name drugs or doses outside the catalog. | **Planned**: bug #83 |
| FR-11 | The consultation times out and stops its model turn, with a cap on tool calls. | **Planned**: bug #84 |
| FR-12 | The recommendation card in the visit shows the options, cautions, questions, calculated dose and catalog date, with a "prescribe" action. | **Planned**: #45 |

**Validation pipeline (FR-8 to FR-9):**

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

### 4.3 Dose calculation

| ID | Requirement | Status |
|---|---|---|
| FR-13 | Label arithmetic with no model involved: per-kg and per-lb ranges, loading and maintenance phases, and alternatives. It uses exact decimal maths, 1 kg = 2.20462 lb, and rounds half-up to 0.1 mg. Anything it can't parse is refused as "calculate manually"; it never guesses. | **Built** (#47); the display bug is #94 |
| FR-14 | It needs a weight recorded within `RX_WEIGHT_MAX_AGE_DAYS` (default 30). `weightRecordedAt` is set by the server only. | **Built** (#47); bug #76 |
| FR-15 | The tablet suggestion uses only labeled strengths. It never exceeds the maximum and allows halves only for scored tablets. | **Built** (#47); bug #75 |
| FR-16 | The calculation's inputs, formula and catalog date are saved on the prescription. | **Planned**: #45 |

### 4.4 Records, approval and logging

| ID | Requirement | Status |
|---|---|---|
| FR-17 | Every medication records the prescribing vet (from the roster), the owner name (from the patient record), the date and time (when it is saved) and the clinic location (`VET_CLINIC_LOCATION`). An incomplete prescription is refused. | **Built** |
| FR-18 | Every agent-to-agent message (request, response, validation, error) is stored in full in the SQLite authority. Rows are append-only and hash-chained, each with an audit event in the same transaction. If the log can't be written, the consultation stops. | **Built** |
| FR-19 | Admins can read the log, with a chain check, at `GET /api/audit/agent-messages`. | **Built** |
| FR-20 | Only the prescribing vet can approve an Rx-sourced medication. | **Planned**: #48, blocked by #78 |
| FR-21 | No path saves changes without staff approval. Today the MCP server writes directly, including prescriptions. | **Planned**: bug #78 (P1) |
| FR-22 | DEA-controlled drugs are flagged and blocked. Controlled-substance records come later. | **Planned**: #50, #51 |
| FR-23 | Prescription records and agent messages are kept for five years. | **Planned**: #53 |

**From option to saved prescription (FR-17, FR-20):**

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

### 4.5 FDA catalog lifecycle (feature #95)

| ID | Requirement | Status |
|---|---|---|
| FR-24 | The catalog is checked in (the server makes no outbound calls) and built from the eCFR parts 520–529. It records `asOf`. A partial build is refused. | **Built**: refreshed by hand with `scripts/import-fda-drugs.js` |
| FR-25 | A manifest records the catalog version and, for each source, its date, URL and hash. Each drug has a status (approved or withdrawn). A diff report is produced on every build. | **Planned**: #96 |
| FR-26 | The Green Book is imported and cross-checked against the eCFR. Disagreements are reported. | **Planned**: #97 |
| FR-27 | Product labels for every species are imported from Animal Drugs @ FDA: warnings, contraindications, adverse reactions and strengths. Quotes may come from the label. | **Planned**: #98 |
| FR-28 | CVM withdrawal and safety notices are imported. Withdrawn drugs are never recommended. | **Planned**: #99 |
| FR-29 | A scheduled GitHub Action runs on 1 January and 1 July at 06:00 US Eastern. It retries daily for 7 days, then opens a P1 issue. It can also be run by hand. | **Planned**: #100 |
| FR-30 | A refresh PR **merges automatically with no human approval** when every check passes. It is held for a person when more than 5% of drugs are removed, the drug count falls below the floor, or the sources disagree. It runs as a GitHub App, and `main` is protected with required CI checks. | **Planned**: #101 |
| FR-31 | The app warns when the catalog is more than 190 days old and switches Ask Rx off (409) when it is more than 365 days old. Health checks and the smoke test report the catalog's age. | **Planned**: #102 |
| FR-32 | Active prescriptions whose drug was withdrawn, removed or relabelled are flagged without changing the record. Each prescribing vet sees an in-app list and can acknowledge each flag; acknowledgements are audited. | **Planned**: #103 |

**Refresh pipeline (FR-24 to FR-30):**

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

**Schedule and catalog age (FR-29, FR-31):**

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

**Flagging affected prescriptions (FR-32):**

```mermaid
flowchart LR
  diff["catalog-diff.json<br/>withdrawn · removed · label changed"] --> match{"Prescription<br/>matches drug?"}
  match -- "by cfr (from #45)" --> exact["Flag: confirmed"]
  match -- "exact name only" --> possible["Flag: possible"]
  match -- no --> none["No flag"]
  exact --> active{"Active?<br/>open visit or<br/>≤ 180 days"}
  possible --> active
  active -- yes --> panel["Prescribing vet's panel<br/>Catalog changes affecting<br/>your patients"]
  panel --> ack["Acknowledge<br/>(audited, record unchanged)"]
```

## 5. Non-functional requirements

- **NFR-1 Safety.** Unverifiable output is never shown. Catalog importers fail closed. Unparseable labels never produce numbers.
- **NFR-2 Least privilege.** The Rx agent has no write tool, no filesystem and no shell. Its reads are scoped to the patient (#79).
- **NFR-3 Auditability.** Every consultation, denial, catalog change and flag acknowledgement is an audit event. Agent messages are hash-chained.
- **NFR-4 Determinism.** Routing, role checks, validation, dose maths, gates and staleness checks are code, never model judgement.
- **NFR-5 Data stays in the clinic.** The clinic server makes no outbound calls for the catalog; only the GitHub workflow contacts FDA. Notifications are in-app only.
- **NFR-6 Release gate.** The Rx agent stays off for each clinic until its evaluation suite passes (#49).
- **NFR-7 Latency.** **[ASSUMPTION]** A p95 of 30 seconds or less per consultation, including at most one validation retry. This needs confirming with design partners.

## 6. Guardrails (gating)

- The vet decides. Agents inform and propose; staff approve.
- Labeled use only, with citations, and quotes checked word for word.
- Every caution is labelled with its source.
- Off by default, with an evaluation gate per clinic (#49) and a post-deploy prescription smoke test (`scripts/smoke-prescription.js`).
- A catalog that is too old blocks recommendations.
- **Accepted risk:** catalog refreshes merge without anyone reviewing them (decided 2026-12-20). The gates catch large removals and disagreements between sources, but not a parser bug that only alters label text. Every PR keeps its diff report so changes can be reviewed afterwards.

## 7. Acceptance criteria (clinic-ready)

- [x] AC-1 A vet can consult on a visit; non-vets and machine clients are refused (#44).
- [x] AC-2 Fabricated citations, the wrong species and paraphrased quotes are dropped by code (#46). *(Bug #71 still lets through a quote from another species' dose and partial quotes.)*
- [x] AC-3 The dose calculation reproduces the label arithmetic exactly or refuses (#47).
- [x] AC-4 Every agent message is in the hash chain, and the chain verifies.
- [ ] AC-5 The vet completes Ask Rx, then prescribe, then approve from the visit card (#45, #48).
- [ ] AC-6 No path writes a prescription without approval by the prescribing vet (#78, #48).
- [ ] AC-7 The Rx evaluation suite passes before a clinic is switched on (#49).
- [ ] AC-8 The catalog refreshes on schedule, and an overdue catalog warns and then blocks (#100–#102).
- [ ] AC-9 A withdrawn drug is never recommended, and the vets affected are told (#99, #103).

## 8. Success metrics

See [OKRs](okrs-and-success-metrics.md) (Objective 4):
- citation and quote validity of 100%;
- the share of consultations that return at least one verified option;
- the rate of `unverifiable` results;
- catalog age of 190 days or less;
- refresh success on the first attempt;
- the median time from a withdrawal to the affected vets acknowledging it.

## 9. Open questions

- **[OPEN QUESTION]** Should "active prescription" for #103 mean an open visit or one prescribed within 180 days (the current assumption)?
- **[OPEN QUESTION]** What machine-readable formats and terms of use do the Green Book, Animal Drugs @ FDA and the CVM notice sources have? The research steps in #97–#99 will answer this.
- **[OPEN QUESTION]** Are state veterinary practice acts stricter than the FDA fields on prescription records? This needs per-state legal review.
- **[OPEN QUESTION]** Is unreviewed auto-merge acceptable to design-partner clinics and their insurers?
