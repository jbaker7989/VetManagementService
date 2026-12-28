# #192 convergence report

Branch `r19/192-credential-lifecycle` from `r19/plan` (`1c990b0`). The test-first commit is `1544112` (`test: red tests for #192`). See [red evidence](evidence/red.log), [green evidence](evidence/green.log) and [gate results](evidence/gates.log).

| Acceptance criterion | Unit tests | Integration tests | End-to-end tests |
| --- | --- | --- | --- |
| AC1 — Credential rotation is documented and tested | [U1](../../test/credential-lifecycle-unit.test.js) uses different digests and scopes for the same machine client. [U2](../../test/credential-lifecycle-unit.test.js) tests selection of each archive key by ID. | [I1 and I2](../../test/credential-lifecycle-integration.test.js) exercise SQLite-backed machine authentication and rotate PostgreSQL owner, app and archive-reader credentials with grants intact. [A2](../../test/archive/credential-lifecycle.archive.test.js) verifies real Object Lock versions after rotation. | [E1, E2a, E2b and E3](../../test/credential-lifecycle-e2e.test.js) test machine overlap and withdrawal, a confidential OIDC exchange, a model-provider restart against a stub, and PostgreSQL app-pool recovery. [A1](../../test/archive/credential-lifecycle.archive.test.js) rotates the archive writer through the CLI. |
| AC2 — Archive signing rotation preserves earlier verification | [U2](../../test/credential-lifecycle-unit.test.js) covers the legacy public-key form, unknown, missing and malformed IDs, an empty ring and a key that does not match the signature. | [A2](../../test/archive/credential-lifecycle.archive.test.js) reads original immutable batches and verifies both actual signing IDs. | [A1](../../test/archive/credential-lifecycle.archive.test.js) writes audit and retained data in PostgreSQL with each key, verifies and reconciles both generations, restores into a separate directory, and refuses verification when the historical key is removed. |
| AC3 — Machine expiry is enforced and alerted alongside certificate expiry | [U1, U3 and U4](../../test/credential-lifecycle-unit.test.js) check the exact deadline, time remaining, bounded labels, and Prometheus thresholds at 13, 14 and 15 days. | [I1](../../test/credential-lifecycle-integration.test.js) reads a real PEM and checks that the authenticated scrape exposes its expiry and SQLite records the denied machine request with its reason. | [E1](../../test/credential-lifecycle-e2e.test.js) tests startup refusal for missing expiry, 401 for expired bearers, continued access for valid replacement bearers, and expiry samples from the service scrape. |

## Decisions and compatibility

- Machine tokens retain their existing bearer format. Production requires a Unix-second `exp` on each configured machine record. During overlap, both digests use the same integration ID, with scopes taken from the particular token. Clocks must be synchronized. No expiry grace period is applied.
- The archive CLI takes `signing.verifyKeyFiles` in its existing JSON configuration. Users of the original one-key configuration may keep `signing.publicKeyFile`. All archive readers share the manifest verifier. Retries replay the exact bytes of the prepared batch.
- OBS-03 watches numeric machine configuration slots and the fixed TLS/OIDC certificate labels. Its alert links to the [on-call section](../../docs/devops/on-call-runbook.md#credential-expiry), which points to the [operator rotation procedures](../../docs/security/credential-rotation.md). The external probe still covers certificates outside the app.
- OIDC and model rotation are exercised using loopback fixtures, and PostgreSQL is a disposable Docker instance. No provider-side or production credentials are needed for these checks.

## Shared files

- `server.js`, `lib/startupChecks.js`, `lib/httpAudit.js` and `lib/auditEvents.js` gained credential startup, audit and scrape wiring.
- `test/pg-configured-metrics-e2e.test.js` now gives its production fixture an expiry. `test/helpers/oidc-provider.js` and `test/helpers/stubProvider.js` gained optional authentication checks.
- `.env.example`, `README.md`, `agent-home/mcp/SKILL.md`, `docs/security/aud-001-oidc-setup.md`, `docs/devops/production-runbook.md`, `docs/devops/on-call-runbook.md` and `docs/devops/slo-alerts.md` document configuration and alert handling.

## Gate results

| Command or test group | Pass | Fail | Skip | Status |
| --- | ---: | ---: | ---: | --- |
| Credential lifecycle tests with PostgreSQL | 10 | 0 | 0 | Complete |
| Production scrape and OBS-03 regression checks | 3 | 0 | 0 | Complete |
| Request guard, audit, startup, archive and OBS-03 regressions | 77 | 0 | 0 | Complete |
| Archive suite with PostgreSQL | 19 | 0 | 0 | Complete |
| Clinical eval replay | 36 | 0 | 0 | Complete |
| Rx eval replay | 24 | 0 | 0 | Complete |
| Dependency audit | 1 | 0 | 0 | Complete |
| Diff check | 1 | 0 | 0 | Complete |
| Full suite without PostgreSQL | 1799 | 2 | 49 | Two failures listed below |
| Full suite with PostgreSQL, stopped on coordinator instruction | 759 | 1 | 0 | Partial, 152 cancelled |

The disposable PostgreSQL container was removed. The coordinator assigned merged full-suite validation to the independent validator.

## Open findings outside #192

| Severity | Finding | Evidence |
| --- | --- | --- |
| Important for gate reliability | The existing C2L SQLite delivery-lease test assumes a new Node process reaches the database within 600 ms. | While running the gate it reported `delivered` instead of `in_progress`. A 750 ms startup delay reproduces the same assertion on the unchanged base. The retry proceeded after the lease expired. |
| Important for gate reliability | The existing deterministic replay E2E test reached its 170-second subprocess timeout in the full run. | Its child received SIGTERM. The dedicated clinical replay passed all 36 cases. |
