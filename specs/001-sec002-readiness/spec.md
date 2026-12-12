# SEC-002 P2 — Fail readiness for malformed clinic collection entries

GitHub story: [#11](https://github.com/jbaker7989/VetManagementService/issues/11)

## User story

As an operator, I need readiness to fail when a clinic collection contains records its readers cannot serve, so ingress can withhold a broken instance.

## Requirements

- **FR-1:** A malformed patient or visit row returns generic `503` from `/readyz` and `/health`, with no record values or internal error details.
- **FR-2:** `/livez` reports process health independent of stored clinical data.
- **FR-3:** Empty, missing-file and supported legacy records with omitted optional fields remain ready.
- **FR-4:** Correcting malformed data restores readiness without a restart and allows the normal patient read.
- **FR-5:** Readiness remains bounded, coalesced, no-store and compatible with existing directory/backup checks.

## Edge cases

Scalars, `null`, nested arrays, empty/missing IDs, wrong types in fields used by readers, malformed nested collections, invalid JSON, incorrect outer shapes, read-only storage, missing files, `HEAD`, overlapping probes, and recovery after repair.

## Automated verification mapping

- **Unit (AC: FR-1, FR-3):** `test/stored-records.test.js` covers malformed rows, nested costs, partial legacy rows, nullable values and extra metadata.
- **Integration (AC: FR-1, FR-2, FR-4, FR-5):** `test/health.test.js` corrupts each collection, checks both aliases with GET/HEAD, verifies generic uncached errors, liveness, and recovery.
- **End-to-end (AC: FR-1, FR-2, FR-4):** `test/docker/docker.docker.test.js` mounts a persistent synthetic volume, verifies unhealthy readiness and live process, repairs data, then reads the record through the published HTTP interface.
