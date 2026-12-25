# Implementation plan: DB-05 (#138)

## Architecture

The authority port stays the only storage seam (#133 decision 1). Both adapters gain the same new tables and
transaction operations; domain modules never see SQL.

```
agent-home/rx/*.json + catalog-manifest.json (reviewed, in git)
        │  readCatalogArtifacts(): verify manifest.artifacts SHA-256 + validate content, BEFORE any write
        ▼
lib/rx/catalogStore.js ── loadCatalogVersion (idempotent by version + manifest hash)
        │                 activateCatalogVersion (one write tx: gates vs active DB version, pointer, activation row, audit event)
        │                 readActiveCatalog (pointer → rows → bundle)
        ▼
catalog_versions · catalog_drugs · dea_controlled_names · extra_label_drugs · name_exclusions   (append-only)
catalog_active (one row, updated)  ·  catalog_activations (append-only)
        │
        ▼ installActiveCatalog(bundle)        lib/rx/activeCatalog.js (database mode: no file fallback)
createDrugCatalog() · scheduleForEntry() · drugNameIndex() · readCatalogManifest() · readCatalogFlagsDiff() · readFlagsCatalog()

agent-home/veterinarians.json ──(one-time import, ledger meta roster_import)──► veterinarians (no DELETE)
lib/rosterStore.js createDatabaseRoster(): list/get (active only, #51 shape) · listAll · create · update · importLegacy
server.js /api/admin/veterinarians (admin only) · public/roster.html + roster.js
```

## Data model (both adapters; PostgreSQL `004-roster-catalog.sql`, SQLite schema block)

- `veterinarians(id PK, position UNIQUE, clinic_id, name, specialty, staff_id UNIQUE, dea_registration, dea_expires_at,
  active, revision, created_at, updated_at)`; CHECK pair rule; triggers reject DELETE (and TRUNCATE) and id changes.
  PostgreSQL also revokes DELETE/TRUNCATE from the app role.
- `catalog_versions(catalog_version PK, manifest_hash, manifest, artifacts, diff, controlled_names_meta, drug_count,
  loaded_at)`; children keyed `(catalog_version, cfr|name)` with `position` for order and FK to the version.
- `catalog_active(id = 1 PK, catalog_version FK, activated_at, activated_by, seq)`; trigger rejects DELETE.
- `catalog_activations(seq PK, catalog_version FK, previous_version, activated_at, activated_by, event_id)`;
  append-only.

New port operations (`AUTHORITY_TX_METHODS`): `listVeterinarians`, `getVeterinarian`, `insertVeterinarian`,
`updateVeterinarian`, `getCatalogVersion`, `listCatalogVersions`, `insertCatalogVersion`, `getCatalogContent`,
`getActiveCatalog`, `setActiveCatalog`, `listCatalogActivations`. `tables.js` (#141 migration registry) registers the
new tables so `migrate:sqlite-to-pg` copies and verifies them instead of refusing the source.

## Files

| File | Change |
|---|---|
| `lib/veterinarians.js` | Domain: `normalizeVeterinarianInput`, `maskDea`, `rosterChangeFields`, `newVeterinarianId`, `parseLegacyRoster`; file roster kept for tools/tests |
| `lib/rosterStore.js` (new) | Database roster (list/get/listAll/create/update/importLegacy), audit + protected revision in the same tx |
| `lib/rx/catalogArtifacts.js` (new) | Read + hash-verify + validate reviewed artefacts; `artifactManifestEntries` for the builder |
| `lib/rx/catalogStore.js` (new) | load / activate / read active / deploy / rollback |
| `lib/rx/activeCatalog.js` (new) | Process registry of the active bundle; database mode fails closed |
| `lib/rx/drugCatalog.js`, `lib/rx/dea.js`, `lib/rx/drugNames.js`, `lib/rx/catalogAge.js`, `lib/catalogFlags.js` | Default sources read the installed bundle; `currentDrugCatalog()` memoised per version |
| `lib/store.js`, `lib/prescriberGate.js`, `lib/agentSession.js` | Replace module-level `createDrugCatalog()` memo with `currentDrugCatalog()` (one line each) |
| `lib/storage/authorityPort.js`, `sqliteAuthority.js`, `postgresAuthority.js`, `migrations/pg/004-roster-catalog.sql`, `tables.js` | Tables and operations |
| `lib/httpAudit.js` | Route inventory for the admin roster routes |
| `server.js` | Admin roster routes; catalog manifest read live; async `start()` runs `prepareReferenceData` before listening |
| `lib/referenceData.js` (new) | `prepareReferenceData({ store, env, ... })`: roster import, deploy catalog load, install, periodic refresh |
| `scripts/catalog.js` (new) | Operator CLI: status, load, activate, rollback |
| `scripts/build-catalog.js` | Write `manifest.artifacts` |
| `agent-home/rx/catalog-manifest.json` | Add `artifacts` for the current reviewed files (no data change) |
| `public/roster.html`, `public/roster.js` | Admin roster UI |
| `docs/devops/production-runbook.md` | Roster admin and catalog load/activate/rollback steps |

## Test strategy (constitution III)

- **Unit** `test/roster-domain-unit.test.js`: normalization (trim, NFC, whitespace), required fields, DEA check digit
  and pair rule, expiry boundary (expired yesterday vs today vs future), masking, field-name diffs, id immutability,
  unknown fields, legacy parse duplicates. Plus `test/catalog-artifacts-unit.test.js`: hash verification, missing /
  unlisted / tampered artefacts, invalid content, version ordering helper.
- **Integration** `test/roster-catalog-integration.test.js` on SQLite always and PostgreSQL 16 when `VET_PG_TEST_URL`:
  real migration (`migratePostgres` as migrator, app role), roster import and retry, no-delete at SQL level as the
  app role, catalog load and identical re-load (no-op), same-version different-hash refusal, manifest mismatch with
  no partial rows, activation with an injected failure before commit (prior active intact), stale/missing pointer,
  concurrent activation, runtime reads from the active version only, clinic mismatch refusal.
- **End-to-end** `test/roster-catalog-e2e.test.js`: real HTTP server + loopback OIDC; admin adds/edits/deactivates and
  reactivates through `/api/admin/veterinarians`, non-admin/machine/hard delete/stale revision refused, audit is
  value-free and DEA-masked; `scripts/catalog.js` is spawned to load and activate a fixture version and the running
  app's `/api/rx/status` reports it after refresh; a mismatched manifest and a failing activation leave the previous
  version active. Browser UI wiring is covered by `test/roster-ui.test.js` (static UI contract, like `ui-wiring`).
- Contract suite: the port-inventory test lists the new operations on both adapters.

## Risks and integration watchpoints (for Codex)

- `004-roster-catalog.sql` number: #142 may also add a 004 migration. Both apply (sorted by file name); renumbering
  either is safe before release.
- `postgresAuthority.js migratePostgres` gets one extra REVOKE loop for the no-delete tables (#142 also edits grants).
- `package.json`: suggested script `"catalog": "node scripts/catalog.js"` (not added here).
- `tables.js` registry entries for the new tables (needed by `migrate:sqlite-to-pg`).
