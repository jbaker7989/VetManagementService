# MT-001: Multi-tenant, multi-location VetScribe

**Status:** Draft for review · **Epic:** (to be created) · **Owner:** Product · **Total:** 86 points (P0 31, P1 39, P2 16) · about 5 sprints at 16 to 18 points
**Roadmap:** LATER, "Multi-location group management & roll-up reporting", pulled forward as a platform prerequisite for the NEXT "hosted API" line.

## Problem and goal

VetScribe runs **one clinic per process and data volume**. That boundary is enforced well: the #14 re-verification on 2026-12-24 found no way to spoof an actor or a clinic. But it is fixed at process start:

- `VET_CLINIC_ID`, `VET_STAFF_MEMBERS`, `VET_API_CLIENTS` and `VET_CLINIC_LOCATION` are read once from the environment (`lib/clinicIdentity.js`, `lib/requestGuard.js`, `lib/prescriptions.js`).
- The data directory holds one SQLite authority bound by a durable clinic marker (`lib/clinicBindingGuard.js`, `lib/storage/sqliteAuthority.js`).
- The veterinarian roster is one file (`agent-home/veterinarians.json`) shared by the whole process.
- OIDC sessions live in process memory, so a clinic can run only **one web replica** (`docs/security/aud-001-oidc-setup.md`).
- Every prescription is stamped with the single `VET_CLINIC_LOCATION`. A DEA registration, however, belongs to **one practice address**, so a group with several sites cannot keep lawful controlled-substance records (#51) in one instance.

Practice groups, which are our best-fit growth segment, run several locations under one owner. Today each location needs its own deployment, its own sign-in configuration and its own operations, and nothing can be reported across them.

**Goal:**
- One VetScribe service hosts many **tenants** (practice organisations), each with one or more **locations**.
- Isolation between tenants is at least as strong as today's one-instance-per-clinic model.
- Staff can work at more than one location under one sign-in.
- Group admins get roll-up reporting across their own locations, and never across tenants.

## Terms

| Term | Meaning | Today's equivalent |
|---|---|---|
| **Tenant** | A practice organisation and the hard isolation boundary for data, keys, sign-in, config, audit and archive | `VET_CLINIC_ID` (one per process) |
| **Location** | A physical practice site inside a tenant. It has its own address, DEA registrations, roster and Rx enablement | `VET_CLINIC_LOCATION` (one per process) |
| **Group admin** | A tenant-wide role that sees all locations of its own tenant | `admin` role (one clinic) |

**Compatibility:** the existing `clinicId` field keeps its meaning as the **tenant ID** in audit events, archive keys and the clinic marker, so history and verified archives stay valid. `locationId` is added beside it.

## Decision: tenancy model

| Option | Isolation | Cost and ops | Fit with today's design |
|---|---|---|---|
| A. **Silo**: one instance per tenant, managed by a control plane | Strongest | High: N deployments | Already possible; adds no multi-location value |
| B. **Pool with a database per tenant**: one service, one SQLite authority per tenant, chosen by the tenant router | Strong: separate files, markers, hash chains and keys | Medium | **Keeps** the clinic marker, protected revisions, append-only triggers, hash-chained logs and per-clinic archive unchanged per tenant |
| C. **Pool with a shared database**: a `tenant_id` column on every row | Weakest: one missed `WHERE` leaks data | Lowest | Rewrites every query, trigger and hash chain |

**Recommendation: B**, with A kept as a supported deployment for tenants that need dedicated infrastructure or data residency. The tenant router is the only new trust boundary. Everything below it is today's single-clinic code, running against a tenant-scoped store.

## Target architecture

```mermaid
flowchart LR
  user["Staff browser<br/>tenant.vetscribe.example"]
  mcp["MCP / machine clients<br/>tenant-bound tokens"]
  subgraph svc["VetScribe service (N replicas)"]
    router["Tenant router<br/>host + OIDC issuer/org claim<br/>→ tenant context"]
    app["Existing app<br/>(createApp per tenant context)"]
    sess[("Shared session store<br/>keyed by tenant")]
  end
  subgraph control["Control plane"]
    registry[("Tenant registry<br/>locations · IdP · config refs")]
    secrets[("Secret manager<br/>per-tenant keys")]
  end
  subgraph data["Per-tenant storage"]
    t1[("tenant-a/vetscribe.sqlite<br/>marker · revisions · audit · logs")]
    t2[("tenant-b/vetscribe.sqlite")]
  end
  catalog[("FDA catalog<br/>shared, read-only")]
  archive[("S3 archive<br/>per-tenant prefix and signing key")]
  user --> router
  mcp --> router
  router --> app
  router <--> registry
  app <--> sess
  app --> t1
  app --> t2
  app --> catalog
  app --> archive
  registry --> secrets
```

Things that **stay shared:**
- the FDA catalog and refresh pipeline
- the agent prompts, skills and evals
- the code

Things that **become per tenant:**
- data, audit, archive and keys
- sign-in and staff mapping, and machine clients
- roster and locations
- Rx enablement, rate limits and LLM budgets

## Stories

| ID | Story | Pri | Pts | Depends on |
|---|---|---|---|---|
| **Phase 1: Tenant foundation** | | | | |
| MT-01 | Tenant and location registry, with single-clinic mode as "one tenant, one location" | P0 | 5 | none |
| MT-02 | Tenant router: resolve the tenant per request and carry it as request context | P0 | 8 | MT-01 |
| MT-03 | One storage authority per tenant, with bounded handles and readiness per tenant | P0 | 8 | MT-02 |
| MT-04 | Shared session store, horizontal scaling, and rate limits per tenant and user | P0 | 5 | MT-02 |
| MT-13 | Cross-tenant isolation red-team suite and CI gate | P0 | 5 | MT-03 |
| **Phase 2: Per-tenant configuration and locations** | | | | |
| MT-05 | Per-tenant config: sign-in provider, staff map, machine clients, roster and Rx enablement move from env vars to the registry | P1 | 8 | MT-01, MT-03 |
| MT-06 | `locationId` on visits and prescriptions; the prescription address comes from the location | P1 | 5 | MT-05 |
| MT-07 | Staff membership with a role per location, a location switcher, and a group admin role | P1 | 5 | MT-06 |
| MT-08 | DEA registrations and the controlled-substance log per location | P1 | 5 | MT-06, #51 |
| MT-09 | Audit and archive per tenant: `locationId` on events, an archive prefix and signing key per tenant, and legal holds per tenant | P1 | 5 | MT-03, #53 |
| MT-14 | Migrate existing single-clinic deployments, with rollback | P1 | 3 | MT-03, MT-06 |
| **Phase 3: Group features and operations** | | | | |
| MT-10 | Roll-up reporting for group admins across their own locations | P2 | 5 | MT-07 |
| MT-11 | Tenant lifecycle: provision, suspend, export, offboard, while honouring the 5-year retention | P1 | 8 | MT-05, MT-09 |
| MT-12 | Per-tenant LLM budgets, rate limits and agent kill switch | P2 | 5 | MT-05, #58, #59 |
| MT-15 | Per-tenant country and catalog selection (US FDA CVM, Canadian DIN labels from #126) | P2 | 6 | MT-05 |

## Story details

### MT-01: Tenant and location registry
As a platform operator, I want tenants and their locations defined in one validated registry, so the service knows which tenants exist without per-deployment env vars.

- [ ] Registry schema:
  - tenant `id` (the same pattern as `VET_CLINIC_ID`), display name, status (`active` or `suspended`), hostnames, and sign-in provider reference
  - `locations[]` with `id`, name, address and time zone
  - Invalid or duplicate IDs or hostnames stop startup.
- [ ] Back end: a file for self-hosted deployments, and an interface ready for a control-plane database. Secrets are referenced by name, never stored inline.
- [ ] **Single-clinic mode is unchanged.** With no registry, the existing `VET_CLINIC_*` env vars produce one tenant, `VET_CLINIC_ID`, with one location, `main`, whose address is `VET_CLINIC_LOCATION`. All existing tests pass unmodified.

### MT-02: Tenant router
As a security reviewer, I want every request bound to exactly one tenant before any handler runs, so no code path can act without a tenant or on the wrong one.

- [ ] **Browser requests:** the tenant comes from the request host, validated against the registry, so the existing Host-header checks become per tenant. At sign-in, the provider's issuer and an optional organisation claim must match that tenant's configuration; a mismatch returns 401.
- [ ] **Machine and MCP requests:** the token is looked up only within the tenant resolved from the host. A token valid for tenant A is rejected at tenant B's host.
- [ ] **Request context:** the tenant is carried with `AsyncLocalStorage`. Code that needs a tenant and has none throws, failing closed. Tenant-scoped caches, such as the Rx consultation limiter, roster cache and catalog-flag processing, are keyed by tenant.
- [ ] Unknown or suspended tenants get a generic 404 or 503 and an audit event with no tenant data.

### MT-03: One storage authority per tenant
As a practice owner, I want my data in its own database, bound to my tenant, so nothing in another tenant's data can reach mine.

- [ ] Each tenant has its own data directory, `<root>/<tenantId>/`, holding its SQLite authority, the JSON copies of the data, backups (#80) and a clinic marker set to the tenant ID.
- [ ] A store factory opens one authority per tenant lazily. It has a bounded LRU cache of open handles, closes idle handles cleanly, and never shares a handle between tenants.
- [ ] `/readyz` reports service readiness, and an operator-only endpoint reports per-tenant readiness. One tenant's malformed data (#11) makes only that tenant unavailable, never the others.
- [ ] Startup recovery, lease sweeps and scheduled snapshots run per tenant, with their failures kept separate.
- [ ] **Connection strategy (decided and tested before the first second tenant).** With PostgreSQL as the authority (`feature-postgresql-storage.md`, decision 10), a pool per tenant multiplies connections: `VET_PG_POOL_MAX` (default 10) × tenants × replicas, so 100 tenants on 3 replicas could open 3,000, against PostgreSQL's default `max_connections` of 100.
  - An ADR picks one of: a database per tenant behind a transaction-mode pooler (PgBouncer), or a schema per tenant on a shared pool with `search_path` set per transaction.
  - The ADR records the isolation each option keeps and the per-tenant connection budget.
  - Peak connections stay under a stated limit at 100 tenants and 3 replicas, measured by the load test (#268).
  - Idle tenants hold no open connections.
  - One tenant that exhausts its budget gets 503 for its own requests only; other tenants' requests are unaffected (tested).
- [ ] **Scheduled work stays spread out.** Per-tenant background work (lease sweeps, snapshots, archive, catalog checks) is staggered and capped in concurrency, so that at 100 or more tenants it never all starts at once.

### MT-04: Shared session store and horizontal scaling
As an operator, I want to run several web replicas, so one replica restarting doesn't sign everyone out and load can be spread.

- [ ] OIDC sessions, pending intakes and other per-user state move to a shared store keyed by tenant and session. SQLite in a shared volume is fine for one host; a networked store (Redis) is needed across hosts. Session IDs are never valid across tenants.
- [ ] Rate limits are keyed by tenant and user. This includes the behind-proxy fix from #82, where every user shares one rate-limit bucket.
- [ ] The docs remove the "one web replica" limitation from the AUD-001 guide.

### MT-05: Per-tenant configuration
As a tenant admin, I want my sign-in, staff list, machine clients, roster and Rx switch configured for my tenant only.

- [ ] These move from env vars into tenant config, with the same validation they have today:
  - `VET_STAFF_MEMBERS`
  - `VET_API_CLIENTS`
  - the OIDC settings
  - `agent-home/veterinarians.json`, including the DEA fields from #51
  - the Rx enablement switch
  - `OFFICE_CHARGE_RATE`
- [ ] Client secrets and token digests are resolved from the secret manager by reference.
- [ ] Config changes are versioned and audited per tenant, and take effect without a restart, as the roster does today.

### MT-06: Locations on records
As a vet at a group practice, I want each visit and prescription to record the location where it happened, so records and prescriptions carry the right address.

- [ ] Visits carry a required `locationId` from the tenant's locations.
  - Existing records are backfilled with the default location during migration (MT-14).
  - A visit's location can't be changed by the agent. A staff change needs approval and is audited.
- [ ] Each prescription's `location` field comes from the visit's location address. This replaces the single `VET_CLINIC_LOCATION`, and stays server-set as today.
- [ ] Lists filter by the user's current location by default. Patients belong to the **tenant**, so a pet can be seen at any location of the same group.

### MT-07: Staff at several locations
As a group practice admin, I want staff assigned to one or more locations, with a role at each.

- [ ] Staff membership becomes `{ staffId, locations: [{ locationId, role }] }`. The new `group-admin` role is tenant-wide.
- [ ] Authorization checks the user's role **at the location of the record**. For example, a vet at location A cannot prescribe for a visit at location B unless they're also a vet there.
- [ ] A location switcher appears in the UI for multi-location users. The current location is shown on every page and recorded on every audit event.

### MT-08: DEA and controlled substances per location
As a vet, I want controlled-substance records tied to the DEA registration for the location where I prescribe, as DEA rules require.

- [ ] Roster DEA registrations become per location: `deaRegistrations: [{ locationId, number, expiresAt }]`. Prescribing a scheduled drug uses the registration for the visit's location; if it's missing or expired, the prescription is refused (#51 rules).
- [ ] `controlled_substance_log` rows carry `location_id`. The CSV export is filtered by location, and a group admin may export across locations in their own tenant only.

### MT-09: Audit and archive per tenant
- [ ] Audit events add `locationId` where it applies. The audit history and export filter by location, and group admins see every location of their own tenant.
- [ ] The archive uses a per-tenant S3 prefix and a **per-tenant signing key**. Archive verify and reconcile run per tenant. Legal holds and retention (#53, 5 years) apply per tenant.
- [ ] No audit query, export or archive batch can mix tenants; tests prove it.

### MT-10: Roll-up reporting for group admins
- [ ] Group admins see read-only, aggregated reports across their own tenant's locations: visits, revenue, prescriptions by drug class, and controlled-substance counts.
  - Every report read is audited.
  - Small counts are suppressed or shown in ranges when a report could identify one patient.
- [ ] Reports are computed per tenant store and **never** query another tenant. There is no cross-tenant reporting, not even for operators.

### MT-11: Tenant lifecycle
- [ ] **Provision:** a CLI or operator API creates a tenant, generates its keys, initialises its store and marker, and runs a smoke check (`scripts/smoke-prescription.js` per tenant).
- [ ] **Suspend:** sign-in and API access are blocked and the data is kept. **Resume** reverses it.
- [ ] **Export everything:** a signed, verifiable export of a tenant's records, audit and logs, for portability.
- [ ] **Offboard:** access stops at once. Data is deleted only once every retained class has passed its retention period (5 years for prescriptions, #53), unless a legal hold applies. Every step is audited.

### MT-12: Noisy-neighbour controls
- [ ] LLM spend, request rate and agent run budgets are set per tenant, building on #59. When a tenant exceeds its budget, its own agent calls get 429; other tenants are unaffected.
- [ ] There is a per-tenant agent kill switch (#58) and an operator-wide one.

### MT-13: Cross-tenant isolation red-team suite (CI gate)
- [ ] Automated tests try to reach tenant B's data from tenant A by:
  - changing the host header
  - using a token from tenant A at tenant B's host
  - swapping session cookies
  - guessing record IDs
  - MCP tool arguments
  - cache poisoning through tenant-unaware keys
  - log and error-message leakage
  - archive and export filters
  - restore or revert of a snapshot from another tenant
- [ ] The suite runs in CI and must pass for merge. Its result is part of the release evidence.

### MT-14: Migrating existing single-clinic deployments
- [ ] An upgrade script moves an existing data volume into `<root>/<clinicId>/`. It keeps the marker and the hash chains, backfills `locationId = main`, and verifies record and audit counts and the archive chain before and after.
- [ ] Rollback is documented and tested. Until MT-06 writes location fields, a migrated tenant can still be served by the old single-clinic build.

### MT-15: Country and catalog per tenant
- [ ] Each tenant (or location) declares a country. US tenants use the FDA CVM catalog; Canadian tenants use the DIN-linked labels from #126 once they are available.
- [ ] Rx answers, validation and evals are chosen by the tenant's catalog, and never mix sources.

## Sprint plan (indicative)

| Sprint | Stories | Points |
|---|---|---|
| 1 | MT-01, MT-02, MT-13 (skeleton) | 18 |
| 2 | MT-03, MT-04, MT-13 (complete) | 13 |
| 3 | MT-05, MT-06, MT-14 | 16 |
| 4 | MT-07, MT-08, MT-09 | 15 |
| 5 | MT-11, MT-10 | 13 |
| 6 | MT-12, MT-15 | 11 |

## Risks

- **A cross-tenant leak is the existential risk.** Mitigations:
  - A database per tenant (option B), so a missed filter can't return another tenant's rows.
  - The router as the single trust boundary, failing closed when a tenant is missing.
  - The MT-13 suite as a merge gate, plus an external pen test before the first second tenant goes live.
- **Performance at scale.** Several routes still load whole tables to find one record (#81), so latency grows with clinic size. Connections and background jobs grow with the tenant count (MT-03). Mitigations: fix #81 before onboarding large groups, decide the connection strategy in MT-03, and measure both with the load test (#268) against the latency SLOs before the first second tenant goes live.
- **Configuration drift.** Moving env vars into per-tenant config adds failure modes. Mitigations: keep today's validation rules, version config changes, and fail closed per tenant.
- **Regulatory.** DEA registrations, prescription addresses and record retention are per location or per tenant. MT-06 and MT-08 must land before any multi-location tenant prescribes controlled drugs.

## Open questions

- **[OPEN]** Tenant resolution: a subdomain per tenant only, or also custom domains? This affects certificates and the Host-header allowlist.
- **[OPEN]** Identity: will each tenant bring its own OIDC provider, or use a shared provider with an organisation claim, or both?
- **[OPEN]** Data residency: are Canadian tenants (#126) required to be hosted in Canada? If so, option A, a dedicated deployment per region, is required.
- **[OPEN]** Should patients be shared across a group's locations, as assumed above, or kept per location by default?
- **[OPEN]** Pricing and packaging per tenant and per location. This affects the metering in MT-12.
