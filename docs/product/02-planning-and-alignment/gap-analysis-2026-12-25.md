# Gap analysis: process flows vs. the backlog (2026-12-25)

**Question:** when every open feature and story is done, will VetScribe be whole, secure, stable, consistent, highly available and partition tolerant?

**Answer:** not with the backlog as it stood. Gaps were found in six areas:
- high availability and partition tolerance;
- observability;
- production security;
- clinical record correction and urgent care;
- the roadmap's NEXT themes, which had no issues;
- functionality the new design has replaced.

This review filed **7 features and 39 stories (#170–#212)**. Six of the features hold the 39 stories; the seventh, MT-001, is an epic only. It also records 7 deprecations in [`deprecations.md`](deprecations.md).

**Baseline:** `main` at `3ca0387`, after #168 (draft-only agents and review fixes) and #169.

## Flows reviewed

| Flow | Path through the system | Covered by |
|---|---|---|
| Clinic chat turn | Sign-in → `/api/chat` → injection detector → clinic agent → typed tools → approval gate | Built; HA-04 (#180) for replica loss |
| Free-text intake | `/api/upload` → preview → agent with `upsert_*` only → approval gate | Built; #88 open |
| Ask Rx | Vet role → Ask Rx route → Rx agent (read-only) → validation, dose and safety alerts → vet chooses → approval gate | Built; #73, #74, #94 open |
| Approval and sign-off | Proposal (durable) → diff and bill preview → clinical rules → prescriber gate → stale-edit check → commit with revision and audit | Built; #151 open; CLN-01 (#196) for corrections |
| Automatic drafts | Visit event → job queued in the same transaction → leased worker → model (no tools) → code validation → review queue | Built (#168); MA-32 to MA-36 open; CLN-03 (#198) and HA-09 (#185) new |
| MCP integrations | Machine token with `propose` scope → integration proposals → approval gate | Built; #91 open; DEP-03 (#208) and PIMS-04 (#204) new |
| Rx enablement | Live eval report bound to model and behaviour digest → admin enables per clinic | Built (#156) |
| Sign-in and sessions | OIDC → durable staff session → roles | Built; SEC-03a (#190) new |
| Check-in and assignment | Assignment decision and write in one transaction | Built; PIMS-01 (#201) for scheduling |
| Prescriptions | FDA record, controlled substances, extra-label, retention | Built; CLN-01 (#196) and CLN-05 (#200) new |
| Catalog refresh | Scheduled Action → reviewed change → database activation → replicas pick it up on the recovery interval | Built; #98, #125 open |
| Snapshots and recovery | Snapshots in the database → restore and revert with guards | Built; HA-03 (#179) and DEP-07 (#212) new |
| Archive and retention | Signed batches to S3-compatible storage, lock in the database | #18 and #20 open |
| Startup, readiness, shutdown | Reference data → recovery → listen; drain on SIGTERM | Built; HA-07 (#183) and HA-08 (#184) new |
| Deploy | CI → image → SSH deploy of a single replica | HA-05 (#181) and HA-06 (#182) new |

## Findings

### 1. High availability, consistency and partition tolerance: new feature HA-001 (#170)

| Finding | Evidence | Story |
|---|---|---|
| No written consistency model or availability targets | The runbook still said "Single replica" | HA-01 (#177): done, see [ADR HA-01](../../devops/adr-ha-01-consistency-and-availability.md) |
| Leases, session expiry, job claims and approval expiry use each app server's clock, even on PostgreSQL | `lib/durableState.js` passes `Date.now()`; `lib/leases.js` assumes processes "share a host clock" | HA-02 (#178) |
| Every replica takes its own scheduled snapshot and runs its own sweeps | `server.js` starts `setInterval` snapshot and sweep timers per process | HA-03 (#179) |
| Chat and intake model sessions, and the one-turn lock, live in process memory | `lib/agentSession.js` `sessions` Map; `lib/turnLocks.js` | HA-04 (#180) |
| No load-balanced, multi-replica deployment and no zero-downtime deploys | `docker-compose.deploy.yml`; runbook constraints | HA-05 (#181) |
| Migrations are not checked for compatibility with the previous release | Forward-only runner | HA-06 (#182) |
| No defined behaviour for a PostgreSQL primary failover | #145 covers PITR and monitoring only | HA-07 (#183) |
| No outage contract or fault-injection tests for the database, sign-in, model, archive or mail services | Not covered | HA-08 (#184) |
| Draft jobs fail permanently after about 6 minutes of provider outage | `lib/agents/jobs.js` backoff of 1 and 5 minutes | HA-09 (#185) |

**Consistency decision (to record in HA-01):** VetScribe prefers consistency to availability for clinical writes. It uses one PostgreSQL primary and serializable transactions, and fails closed. During a partition, writes stop and staff see a clear message. Data is never accepted on both sides of a split. "Partition tolerant" here means the system behaves correctly and recovers by itself during and after a partition. It does not mean it keeps accepting writes.

### 2. Observability: new feature OBS-001 (#171)

There are health probes and stdout logs, but no metrics, tracing, SLOs or alert rules. Approval backlog, failed draft jobs, archive backlog and catalog age are only visible through database queries.

Stories: OBS-01 to OBS-04 (#186–#189).

### 3. Production security: new feature SEC-003 (#172)

| Finding | Story |
|---|---|
| A fresh deployment without `VET_CLINIC_ID` runs in anonymous local mode, with no verified prescriber sign-off. `lib/startupChecks.js` returns early when the clinic ID is unset. | SEC-03a (#190) |
| Browser security headers are almost absent: only `X-Content-Type-Options` on one route | SEC-03b (#191) |
| Rotation is documented only for the model key and the deploy SSH keys. There's none for machine tokens, the OIDC secret, database roles or archive signing keys. | SEC-03c (#192) |
| What each agent sends to the model provider is not inventoried or tested | SEC-03d (#193) |
| Encryption at rest is not verified for the database, backups or the archive | SEC-03e (#194) |
| The threat model predates the automatic draft agents and the job worker | SEC-03f (#195) |

### 4. Clinical workflows: new feature CLN-001 (#173)

| Finding | Story |
|---|---|
| Medication entries are append-only with no void or amend path, so a mistaken prescription can't be corrected compliantly | CLN-01 (#196) |
| No duplicate-patient merge (#89 is the lookup symptom) | CLN-02 (#197) |
| An emergency red flag waits in the review queue and pages nobody (`docs/devops/autonomous-agents.md`) | CLN-03 (#198) |
| No ageing or escalation for waiting approvals; drafts expire after 7 days | CLN-04 (#199) |
| Controlled-substance records cover prescriptions, not on-hand inventory, waste or the biennial inventory | CLN-05 (#200) |

### 5. Roadmap NEXT themes had no issues: new feature PIMS-001 (#174)

Scheduling, invoice export, onboarding import, the hosted API and ROI reporting are on the roadmap but had no issues. They are now PIMS-01 to PIMS-05 (#201–#205).

### 6. Deprecations: new feature DEP-001 (#175)

Seven items are superseded by the database-backed, approval-gated, multi-replica design. See [`deprecations.md`](deprecations.md) for each item's reasoning, replacement and removal story (#206–#212).

### Multi-tenancy: MT-001 (#176)

MT-001 is fully designed in [`feature-multi-tenant-multi-location.md`](feature-multi-tenant-multi-location.md), but it wasn't on GitHub. Its epic is now #176. Its 15 stories will be filed when the feature is scheduled after DB-001 and HA-001.

## Already covered by open work

These gaps were found but already have issues, so nothing new was filed:
- **Storage:** performance (#143), the storage completeness guard (#144) and PITR and monitoring (#145).
- **Audit:** archive integrity (#18) and the production audit gate (#20).
- **Agents:**
  - agent-pair depth limits (#56) and run budgets and cost (#59);
  - evaluation suites for the draft agents (#163, #167) and medical director review (#164);
  - sending reminders (#165) and browser tests for drafts (#166).
- **FDA data:** DailyMed labels (#98) and Green Book verification (#125).

## Backlog hygiene (to verify and close)

Checked against their acceptance criteria on 2026-12-25:
- **#138, #142 and #131:** closed (merged through #153).
- **#57–#63 (MA-15 to MA-21), #68 and #69:** remain open, because some acceptance criteria aren't met yet on `main`; their comments list what is left. #168 delivered most of MA-15, MA-16 and MA-18 to MA-21 but not MA-17 (#59); #68 has pi-coding-agent 1.11.0 and #69 has `zod` 4.6.7, each with work still open.

## Recommended order

1. **Before any real clinic data:**
   - SEC-03a (#190), HA-01 (#177) and HA-02 (#178);
   - the DB-001 remainder (#143–#145);
   - MA-32, MA-33 and MA-36 (#163, #164, #167);
   - DEP-02 (#207) and DEP-03 (#208).
2. **Before a second replica:** HA-03 to HA-07 (#179–#183), OBS-01 (#186) and OBS-03 (#188), and DEP-01 (#206) and DEP-04 (#209).
3. **Before go-live:** HA-08 (#184), SEC-03b to SEC-03f (#191–#195), CLN-01 (#196) and CLN-03 (#198), and #18 and #20.
4. **NEXT:** PIMS-001, CLN-02 (#197), CLN-04 (#199) and CLN-05 (#200), HA-09 (#185), and then MT-001.
