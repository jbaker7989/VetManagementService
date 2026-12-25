# Feature specification: DB-05 roster and reference data in the database (#138)

**Story:** #138 (P1, 8 points) · **Feature:** #133 DB-001 PostgreSQL storage · **Depends on:** #135 DB-02 (closed)
**Batch plan:** `docs/product/02-planning-and-alignment/plan-issues-138-142-131.md` §4
**Status:** Implemented on branch `jbaker7989/vetscribe-db05-138`; see `converge.md`.

As a clinic admin, I want the veterinarian roster managed in the app, with an audit trail, instead of editing a JSON
file. As an operator, I want the reviewed catalog artefacts loaded into versioned database tables at deploy, with the
service reading only the active database version.

## Acceptance criteria (from #138, numbered for traceability)

- **AC1** A `veterinarians` table holds id, name, specialty, `staffId`, and the DEA registration and expiry from #51.
- **AC2** Admin-only API and UI to add, edit and deactivate entries. Hard deletes are not allowed.
- **AC3** Every change is audited with before and after field names; DEA numbers are masked in audit metadata.
- **AC4** A one-time import from `agent-home/veterinarians.json`.
- **AC5** `catalog_versions` and its child tables (`catalog_drugs`, `dea_controlled_names`, `extra_label_drugs`,
  `name_exclusions`) are loaded from the reviewed artefacts at deploy.
- **AC6** Each load is idempotent by `catalogVersion` and manifest hash, and is refused if the hash doesn't match the
  manifest.
- **AC7** Runtime reads come only from the database. Activating a version is one transaction and audited.
- **AC8** Catalog age (#102), flags (#103) and the gates (#101) read the active version from the database.

## Clarifications (Spec Kit clarify, recorded decisions)

Each was resolved from the issue, #133's design document, the batch plan and current `origin/main` (1b0ab46). None
changes an existing authorization rule.

1. **Tenancy.** #133 decision 10 is one database (or schema) per clinic. Rows are clinic-scoped by the store's clinic
   binding (`meta clinic_id`, write-once). Every roster mutation and catalog activation runs `boundClinic()` inside the
   write transaction and refuses an actor whose `clinicId` differs (`AUDIT_CLINIC_MISMATCH`, 403), so a clinic-B
   identity can never change clinic-A data even if it reached the same store. The clinic is never read from the
   request.
2. **Who is an administrator.** The existing trusted role: a staff actor from verified OIDC with `role: "admin"` (the
   `/api/admin/rx-recommendation` rule). Machine clients, anonymous local-mode users, veterinarians and desk staff are
   refused with 403 and a durable denial event. No new role, scope or permission is introduced.
3. **Identity.** Imported ids are kept exactly (`vet-001` …) because visits and approvals already reference roster
   names and ids. New ids are server-generated (`vet-` + 16 hex). An id is immutable: the API has no id field to
   change, the store refuses it, and SQL triggers reject an `id` update on both adapters.
4. **No hard delete.** There is no delete operation on the port, `DELETE /api/admin/veterinarians/:id` is refused
   (405, audited denial) and both adapters reject `DELETE` (SQLite trigger; PostgreSQL trigger plus no `DELETE` grant).
   Deactivation sets `active = false` and is reversible by an audited edit (`active: true`).
5. **Roster consumers see active entries only.** `list()`/`get()` (assignment, prescriptions, approval gate, DEA
   checks) return active rows in the same shape as the JSON roster, so deactivated vets cannot be assigned or sign
   prescriptions. Historical visits keep the names they recorded. The admin list shows all rows.
6. **Audit content.** Audit metadata is a closed allowlist (`lib/auditEvents.js`): it carries `fields` (the changed
   field NAMES), `collection: "veterinarians"`, `source` and counts, never values. Before and after VALUES go to a
   protected revision (kind `roster_change`, append-only) referenced by `protectedRevisionRef`; in it the DEA number
   is masked (`*******63`, last two digits). The DEA number never appears in audit events, error messages, logs, API
   list responses or the revision. Actions: `clinic.veterinarian.created|updated|deactivated|reactivated|imported`.
   The `clinic.` prefix keeps them in the archive policy's existing `clinic.*` classification.
7. **Optimistic concurrency.** Each row has `revision` (starts at 1). Edits must send `expectedRevision`; a stale UI
   gets 409 and nothing changes.
8. **Staff links.** With `VET_CLINIC_ID` set, a `staffId` must be in `VET_STAFF_MEMBERS` and unique across active and
   inactive rows (the #48 rule, now enforced on every write and by a unique index).
9. **One-time import.** Runs once per store: when the `roster_import` meta key is absent, the JSON file is parsed and
   validated with the existing #51 schema (unique ids, DEA check digit, pair rule), every row is inserted, one
   `clinic.veterinarian.imported` event is appended and the meta key records the source file's SHA-256, all in one
   transaction. Malformed or duplicate input fails closed with a value-free message and writes nothing. A retry of a
   completed import is a no-op even if the file changes later (reported as `already_imported`). An existing row with
   the same id is never overwritten. A missing file with an empty table is an empty roster (fresh clinic); the admin
   UI then adds vets.
10. **"Loaded at deploy".** Deploy = the service start of a new release (and the operator CLI). `start()` loads the
    bundled reviewed artefacts idempotently, activates that version only if it has never been active before (so an
    operator rollback survives restarts), then installs the active version from the database. The CLI
    (`node scripts/catalog.js status|load|activate|rollback`) is the explicit operator entry point.
11. **Manifest hash.** The manifest gains `artifacts`: the SHA-256 and byte size of each loaded file
    (`fda-approved-drugs.json`, `dea-controlled-names.json`, `extra-label-drugs.json`, `name-detection-exclusions.json`,
    and `catalog-diff.json` when present). `scripts/build-catalog.js` writes it. The manifest hash is the SHA-256 of the
    manifest file's bytes. A load verifies every listed artefact before any write; a missing or mismatched artefact,
    an unlisted artefact or a missing `artifacts` section is refused. Same version + same manifest hash is a no-op;
    same version + different hash is refused (409 conflict) and nothing is written.
12. **Runtime reads.** The process holds the active version as an immutable in-memory bundle read from the database
    (`lib/rx/activeCatalog.js`). Production `start()` sets database mode first: until the bundle is installed every
    catalog consumer fails closed (`CATALOG_UNAVAILABLE`) instead of reading files. The bundle is refreshed from the
    active pointer on the recovery interval, so an activation by another process or the CLI reaches every replica.
    Injected test doubles and developer tools that never call `start()` keep the file artefacts (documented adapter
    limitation, like SQLite for tests).
13. **Gates (#101).** Build-time gates (source disagreement, unparseable rows) stay in the refresh PR. The
    database-relative gates (`large-removal`, `count-floor`) are evaluated at activation against the database's active
    version. Tripped gates refuse activation (409) unless the operator explicitly passes `--accept-gates`; the audited
    approval uses the closed metadata reason `approved` (as documented in the runbook). A rollback
    is an activation of a previously active version.
14. **Catalog immutability.** Catalog versions and their child rows are append-only (no update or delete). The active
    pointer is one row (`catalog_active`, id 1) that is updated, never deleted; each activation also appends a
    `catalog_activations` row. Prior versions are never deleted.
15. **Source applicability.** No FDA, DEA or Canadian data is fetched or added. The loaded artefacts are exactly the
    reviewed files in git, and the catalog keeps the manifest's source statuses (Green Book and safety notices stay
    disabled). Nothing claims applicability beyond those sources.

## Error contract

| Case | HTTP / CLI | Body / output |
|---|---|---|
| Not an admin (any non-admin actor, machine client) | 403 | `{"error":"Administrator role required"}` + denial event |
| Invalid field (name, DEA check digit, pair rule, staffId, unknown field, id supplied) | 400 | field-named message without the value |
| Unknown id | 404 | `{"error":"Veterinarian not found"}` |
| Stale `expectedRevision`, duplicate `staffId` | 409 | fixed message |
| Hard delete | 405 | `{"error":"Veterinarians cannot be deleted; deactivate instead"}` |
| Clinic mismatch | 403 | `Audit identity does not match the clinic storage binding` |
| Catalog manifest mismatch / missing artefact | CLI exit 2 | `catalog: refused (artifact_mismatch <file>)` |
| Same version, different manifest hash | CLI exit 2 / 409 | `catalog: refused (version_conflict <version>)` |
| Gates tripped | CLI exit 2 | gate ids and reasons only |
| No active catalog in database mode | 503 for catalog routes | `The FDA drug catalog is unavailable` |

## Out of scope

#142 archive-reader role and grants; #131 recovery/store species guard; new FDA/DEA/Canadian source data; changes to
the refresh PR workflow beyond writing the manifest `artifacts` section; `package.json` script registration (reported
to the integrator).
