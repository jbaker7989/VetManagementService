# Roadmap — VetScribe

**Category:** Planning & Alignment
**Owner:** Jason Baker (PM)
**Last updated:** 2026-12-20
**Format:** Outcome-oriented (Now / Next / Later). Dates are **[ASSUMPTION]** and depend on team size — see open questions.

---

## Roadmap principles

- **Outcomes over output.** Each horizon is defined by the outcome it must prove,
  not a feature checklist.
- **Capture-first sequencing.** We harden the wedge (intake → treatment → billing
  → follow-up) before adding breadth.
- **Nothing ships to a clinic without the safety/audit baseline** (auth, tenancy,
  eval suite).

## Horizon 0 — Done (in the repo today)

The MVP that de-risks the core technical bet, plus most of the original NOW horizon:

- ✅ Natural-language intake & treatment capture via the pi clinic agent
- ✅ Five typed tools, **no filesystem/shell access** for the LLM; every agent write held for staff approval
- ✅ Transactional SQLite storage authority: protected revisions, append-only audit events, no hard deletes, snapshots and an admin restore CLI *(was NOW: durable datastore)*
- ✅ OIDC staff sign-in, roles, one clinic per data volume, scoped machine credentials *(was NOW: auth & tenancy)*
- ✅ A 35-case clinical eval suite replayed in CI; a 25-payload prompt-injection red-team suite *(was NOW: eval suite)*
- ✅ Audit History panel with CSV/JSON export *(was NOW: audit UI)*
- ✅ Rate limits, input caps, output filtering, session expiry *(was NOW: hardening)*
- ✅ Itemized billing with an automatic office charge and whole-cent totals
- ✅ Bulk CSV/JSON intake with a dry-run preview; local stdio MCP server
- ✅ Docker image, CI/CD to ghcr.io, staging/production deploy workflow with health, switch and prescription smoke tests and automatic rollback
- ✅ **Multi-agent Rx (epic #64, part 1):** the Ask Rx route for vets only (#44); a prescription recommendation agent answering only from the FDA CVM catalog (589 sections of 21 CFR 520–529); code validation of every citation and quote (#46); deterministic dose calculation (#47); an off switch and post-deploy smoke test (#43); FDA prescription record fields; a permanent hash-chained agent-to-agent log

## NOW (0–3 months) — *"Make prescribing safe enough for one clinic"*
**Outcome:** One design-partner clinic can use Ask Rx on real visits, with every prescription approved by the prescribing vet and a drug reference that is never out of date.

| Theme | Work | Why |
|---|---|---|
| **Close safety gaps** | Make MCP writes go through approval (#78); scope Rx reads to the consulted patient and screen the question (#79); fix the validation gaps (#71, #72, #83) | No path may write or answer unchecked |
| **Finish Ask Rx** | Recommendation card and prescribe action (#45); prescribing-vet approval (#48); Rx eval gate per clinic (#49); block DEA-controlled drugs (#50) | Turns the API into a safe vet workflow |
| **FDA catalog refresh (feature #95)** | Catalog manifest and diff (#96); Green Book (#97); scheduled 1/1 and 7/1 workflow (#100); auto-merge gates and GitHub App (#101); staleness warning and block (#102) | Keeps recommendations on current FDA data; first automated run **1 July 2027** |
| **Reliability** | Keep scheduled backups from being evicted (#80); per-user rate limits behind the proxy (#82); dependency security fixes (#67–#70) | Restores and limits must work in a real deployment |
| **Staging** | Stand up a staging host (`DEPLOY_HOST`) or the runner-based staging option, and close #43 | Prove deploy, rollback and smoke tests end to end |
| **PostgreSQL storage (feature #133, top priority from 2026-12-25)** | Async storage port (#134, done); PostgreSQL adapter (#135) and no JSON copies (#137) in round 7; then connection and deployment (#136), migration and cutover (#141), snapshots and archive state (#140), durable sessions (#139), roster and reference data (#138), retention (#142), the storage guard (#144) and operations (#145); performance (#143) last | Every piece of clinical and operational data in a database; restarts keep sign-ins and pending work; more than one web replica; the base for multi-location (MT-001) |
| **Production readiness (2026-12-25 gap review)** | Production mode fails closed without staff identity (SEC-03a #190); consistency model and SLOs (HA-01 #177); database clock for leases (HA-02 #178); remove bypasses and unwired skills (DEP-02 #207, DEP-03 #208). Then high availability (HA-001 #170), observability (OBS-001 #171) and security hardening (SEC-003 #172). See `gap-analysis-2026-12-25.md` | A whole, secure and highly available system before real clinic data; consistency is preferred over write availability under a partition |

## NEXT (3–9 months) — *"Prove ROI and make it repeatable"*
**Outcome:** 5–10 clinics live; measurable time-saved and charge-capture lift; a repeatable onboarding.

| Theme | Work |
|---|---|
| **Follow-up & client comms** | Automated reminders/confirmations, visit summaries, delivery tracking (#165); emergency triage alerts (CLN-03 #198) |
| **Billing export** | Clean invoice/charge export; reconcile with clinic's billing (PIMS-02 #202) |
| **Onboarding & migration** | Self-serve import from incumbent PIMS exports; setup wizard (PIMS-03 #203) |
| **Hosted MCP + REST API** | Authenticated programmatic access (PIMS-04 #204) |
| **Scheduling (v1)** | Appointment calendar feeding intake (PIMS-01 #201) |
| **Admin reporting** | Minutes-saved, charge-capture, record-completeness dashboards, the ROI proof (PIMS-05 #205) |
| **Record integrity** | Void or amend prescriptions (CLN-01 #196), patient merge (CLN-02 #197), approval ageing (CLN-04 #199), controlled-substance inventory (CLN-05 #200) |
| **Richer FDA data** | Product labels for every species (#98); CVM withdrawal and safety notices (#99); flag affected active prescriptions for the prescribing vet (#103) |
| **Prescription compliance** | Controlled-substance records (#51); extra-label (AMDUCA) recording (#52); five-year retention (#53) |
| **Performance & cleanup** | One shared tool definition for the web agent and MCP (#91). Incremental writes (#81) moved to NOW under PostgreSQL storage (#143) |

## LATER (9–18 months) — *"Expand breadth toward system-of-record"*
**Outcome:** VetScribe is the system clinics run the visit on, not just capture into.

- Lab / imaging / e-fax integrations
- Inventory & medication stock linkage
- Voice/ambient capture in the exam room; phone intake
- Multi-location group management & roll-up reporting (MT-001 #176)
- Marketplace of skills/integrations (building on the existing skills pattern)

## FUTURE / EXPLORATORY (18+ months)
- Full lightweight PIMS for target segments
- Predictive follow-up / recall optimization
- Expansion to new segments (emergency, mobile, shelter) and new geographies

## Timeline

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
  PostgreSQL storage (#133, #135–#145)        :active, n4, 2026-12-25, 75d
  section NEXT
  Labels, notices, Rx flags (#98 #99 #103)    :x1, 2027-05-01, 90d
  Rx compliance (#51 #52 #53)                 :x2, 2027-06-01, 90d
  Follow-up, billing export, reporting        :x3, 2027-04-01, 150d
```

## Now/Next/Later at a glance

```
NOW     ██████  PostgreSQL storage (top priority) · safety gaps · Ask Rx card + vet approval · FDA catalog refresh · backups · staging
NEXT    ░░████  Follow-up/comms · billing export · migration · hosted API · scheduling · reporting · labels/notices · Rx compliance
LATER   ░░░░██  Integrations · ambient/voice · multi-site · skill marketplace
FUTURE  ░░░░░░  Full PIMS · predictive recall · new segments/geos
```

## Dependencies & sequencing rules

1. **Auth + DB + tenancy gate everything.** No clinic-facing feature ships before them. *(Done.)*
2. **Eval suite gates every change to the agent or `brain.md`.** Safety is a release gate, not a backlog item.
3. **ROI reporting must land in NEXT** — without it, the GTM motion has no proof.
4. **Billing export precedes billing integration** (walk before run).
5. **No Rx at a clinic before #78, #48 and #49.** Every prescription must be approved by the prescribing vet, and the Rx eval gate must pass.
6. **The catalog must stay current.** #96, #100, #101 and #102 must land before 1 July 2027 so the first refresh runs on schedule.
7. **PostgreSQL storage (#133) goes first.** From round 8 on, each development round takes the next unblocked DB-001 stories before any other work. #135 gates #136 and all later DB stories.
8. **No real clinic data before SEC-03a (#190), HA-01 (#177) and HA-02 (#178)**, and no second replica before HA-03 to HA-07 (#179–#183). Deprecated items (`deprecations.md`) get no new dependants.

## Open questions

- **[OPEN QUESTION]** Team size and funding — these dates assume a small funded team; a solo/portfolio effort compresses to "NOW only."
- **[OPEN QUESTION]** Which incumbent PIMS export formats must migration support first?
- **[OPEN QUESTION]** Hosting choice for staging and production (SQLite is the datastore today; PostgreSQL is the planned adapter).
- **[OPEN QUESTION]** Is auto-merging FDA catalog refreshes without review acceptable to design partners?
- **[OPEN QUESTION]** Do we do ambient voice capture ourselves or partner?
