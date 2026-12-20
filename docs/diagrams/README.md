# Diagrams

Every diagram in the project docs, in one place. Each one is Mermaid; GitHub renders it inline, and the source is the `.mmd` file beside this index. When you change one, update the copy embedded in the doc that uses it.

**Last updated:** 2026-12-20

## System architecture: two agents, the approval gate and the storage authority

Source: [`architecture.mmd`](architecture.mmd)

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

## Ask Rx consultation sequence

Source: [`ask-rx-sequence.mmd`](ask-rx-sequence.mmd)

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

## Code validation of Rx output

Source: [`validation.mmd`](validation.mmd)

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

## From option to saved FDA prescription record

Source: [`prescription.mmd`](prescription.mmd)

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

## FDA catalog refresh pipeline (planned, #95)

Source: [`refresh-pipeline.mmd`](refresh-pipeline.mmd)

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

## Refresh schedule and catalog-age thresholds

Source: [`refresh-schedule.mmd`](refresh-schedule.mmd)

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

## Catalog staleness states (#102)

Source: [`staleness.mmd`](staleness.mmd)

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

## Flagging prescriptions affected by a catalog change (#103)

Source: [`flagging.mmd`](flagging.mmd)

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

## CI/CD and deploy pipeline with smoke tests and rollback

Source: [`deploy.mmd`](deploy.mmd)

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

## Roadmap timeline

Source: [`roadmap.mmd`](roadmap.mmd)

```mermaid
gantt
  title VetScribe roadmap (dates are assumptions)
  dateFormat YYYY-MM-DD
  axisFormat %b %Y
  section Done
  Storage, auth, eval, audit, hardening      :done, d1, 2026-08-01, 2026-11-15
  Multi-agent Rx part 1 (#43 #44 #46 #47)     :done, d2, 2026-11-15, 2026-12-20
  section NOW
  Safety gaps (#78 #79 #71 #83)               :active, n1, 2026-12-21, 30d
  Ask Rx card + vet approval + eval gate      :n2, after n1, 45d
  Catalog refresh core (#96 #97 #100–#102)    :n3, 2027-01-05, 120d
  First automated refresh                     :crit, milestone, m1, 2027-07-01, 0d
  section NEXT
  Labels, notices, Rx flags (#98 #99 #103)    :x1, 2027-05-01, 90d
  Rx compliance (#51 #52 #53)                 :x2, 2027-06-01, 90d
  Follow-up, billing export, reporting        :x3, 2027-04-01, 150d
```

## Market needs mapped to PRDs

Source: [`mrd-map.mmd`](mrd-map.mmd)

```mermaid
flowchart LR
  subgraph needs["Market needs"]
    n1["Capture without forms<br/>MR-1 · MR-2 · MR-3"]
    n2["Trust & compliance<br/>MR-4 … MR-11"]
    n3["Prescribing support<br/>MR-12 … MR-18"]
    n4["Adoption & ops<br/>MR-19 … MR-21"]
  end
  subgraph product["Product"]
    p1["Flagship PRD<br/>intake & treatment"]
    p2["Audit history PRD"]
    p3["Rx & FDA catalog PRD"]
    p4["DevOps: Docker, CI/CD, MCP, API"]
  end
  n1 --> p1
  n2 --> p1
  n2 --> p2
  n3 --> p3
  n4 --> p4
```
