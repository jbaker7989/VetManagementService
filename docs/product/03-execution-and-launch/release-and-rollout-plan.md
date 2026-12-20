# Release & Rollout Plan — VetScribe

**Category:** Execution & Launch
**Owner:** Jason Baker (PM) + Engineering
**Last updated:** 2026-12-20

---

## 1. Purpose

How we ship changes to a product that holds clinical and billing records, safely
and reversibly. The guiding constraint: **a bad release at a clinic counter is
not a bug — it's a disruption to animal care and the clinic's revenue.** Every
rollout assumes that stakes.

## 2. Environments

| Environment | Data | Purpose | Gate to promote |
|---|---|---|---|
| **Local / dev** | Synthetic seed in the local SQLite store | Build & unit test | Code review + tests pass |
| **Staging** | Synthetic, production-shaped | Integration, eval suite, security checks | Eval green + security checks |
| **Design-partner (controlled prod)** | Real clinic data, isolated tenant | Real-world validation | Readiness checklist + SME sign-off |
| **Production (beta→GA)** | Real, multi-tenant | Live clinics | Launch readiness (see GTM §7) |

> **Current state (2026-12-20):** CI (`ci.yml`) and CD (`cd.yml`) run on GitHub. Every push to `main` publishes an image to ghcr.io and runs the staging deploy. That deploy is skipped because `DEPLOY_HOST` isn't set yet, so staging (and closing #43) is a **NOW** item. Data lives in a transactional SQLite store, one per clinic volume.

## 3. Release gates (every release)

1. **Automated tests** pass: `npm test`, `npm run test:docker`, and the eval replay, required in CI.
2. **Clinical-safety eval suite** green — 100% correct refusal to fabricate clinical content. **Hard gate; Clinical SME accountable.**
3. **Data-integrity checks:** append-only treatment log preserved, `totalCost` reconciles, no hard-delete path, IDs stable.
4. **Security checks:** tenancy isolation, auth, input validation on public chat/upload endpoints.
5. **Go/no-go:** PM accountable; Clinical SME and Security hold blocking rights.

## 4. Rollout strategy

- **Progressive by tenant.** Roll a change to internal → one design partner →
  all design partners → beta → GA. Never all clinics at once.
- **Feature flags** for anything touching the agent, `brain.md`, or the data
  schema, so we can disable without redeploy.
- **Canary a clinic**, watch correction-rate and eval-adjacent telemetry for a
  defined soak period before widening.
- **Change freeze** around a clinic's peak hours where feasible (counter uptime matters).

## 5. Special handling: agent & `brain.md` changes

Changes to the grounding file or tool layer can silently alter clinical behavior.
Therefore:
- Treated as **clinical changes**, not config — Clinical SME approval required.
- Must pass the eval suite diff (no regression on the golden set).
- Model/provider changes (e.g. swapping the OpenRouter model, or the MCP
  `vet_agent_chat` provider) are **first-class releases** with full eval + canary,
  never a quiet env-var flip.

**Deploy pipeline as built:**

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

## 5a. Special handling: the Rx agent and the FDA catalog

- **Off by default.** `VET_RX_AGENT_ENABLED=true` turns it on for each environment. It is switched on for a clinic only after its eval gate passes (#49).
- **Post-deploy prescription smoke test.** `scripts/smoke-prescription.js` runs in the deployed container. On staging it records one synthetic prescription and checks that every FDA field is present. In production it runs `--config-only` and writes nothing. A failure rolls back.
- **Catalog refreshes are data releases that ship themselves** (feature #95):
  - a scheduled PR on 1/1 and 7/1 at 06:00 ET;
  - the CI gates;
  - auto-merge, unless more than 5% of drugs are removed, the drug count falls below the floor, or the sources disagree;
  - then the normal CD path.

  No human approval is needed (an accepted risk, R16). Every PR keeps its diff report.
- **Staleness gate.** A catalog more than 190 days old shows a warning, and one more than 365 days old blocks Ask Rx (#102). The smoke test fails at the block threshold.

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

## 6. Observability & health

- Telemetry on capture turns: latency, error rate, correction rate (staff overriding output).
- Data-integrity monitors: `totalCost` mismatches, orphaned visits, schema violations.
- Safety monitor: flag any agent output resembling an originated diagnosis/dosage for review.
- Alerting on public-endpoint abuse (rate, payload size) — the chat box is internet-reachable.

## 7. Rollback & recovery

- **Code:** `deploy.yml` reverts automatically to the previous tag on a failed health, switch or prescription smoke test, and opens a "Deploy failed" issue. `VET_RX_AGENT_ENABLED=false` is the kill switch for the Rx agent.
- **Catalog:** revert the refresh PR's merge commit; the previous catalog and manifest come back with it.
- **Data:** because records are **append-only and never hard-deleted**, recovery
  favors forward-correcting entries over destructive rollback; backups + point-in-time
  restore required once on a real datastore.
- **Defined rollback triggers:** any eval regression in prod, any data-isolation
  incident, correction-rate spike beyond threshold, or counter-side latency breach.
- **Data portability:** clinics can export their full records at any time — a
  trust requirement and a rollback-of-last-resort (they can leave with their data).

## 8. Pre-deploy checklist (per release)

- [ ] Tests + eval suite green (gates 1–2)
- [ ] Data-integrity + security checks green (gates 3–4)
- [ ] Clinical SME sign-off if agent/`brain.md`/schema touched
- [ ] Feature flags configured; kill switch verified
- [ ] Backup taken / restore path confirmed
- [ ] Rollback trigger + owner named
- [ ] Affected clinics informed if user-visible
- [ ] Observability dashboards watched through soak window

## 9. Incident response (summary)

- Severity tiers keyed to clinical/billing impact (counter-down = top severity).
- On-call owner; clinic-facing comms template; blameless postmortem for sev-high.
- A fabricated-clinical-content event is automatically treated as high severity
  regardless of blast radius.

## Open questions

- ~~Automated test harness and CI.~~ **Resolved:** Node, browser, Docker and eval suites exist, and CI runs them on every PR.
- **[OPEN QUESTION]** When to move from SQLite to the PostgreSQL adapter; backup retention fix (#80).
- **[OPEN QUESTION]** Uptime/latency SLA at the counter, and whether offline/degraded capture is needed.
- **[OPEN QUESTION]** Where is production hosted, and what is the security/compliance posture of that host?
