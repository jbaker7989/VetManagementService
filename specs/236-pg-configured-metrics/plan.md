# Plan: #236 Configured PostgreSQL pool and retry metrics

## Design

One method on the lazy authority in `lib/storage/select.js`:

```js
async metrics() { return (await open()).authority.metrics(); },
```

- `open()` is memoised: one `openPool` call and one `createPostgresAuthority` call per wrapper, shared with every `read`, `write`, `ready`, `health` and `acquireLock` call (D1).
- `open()` already rejects with `storageUnavailable()` once `closed` is set, and maps a failed start to `storageUnavailable(error)` after draining that attempt's pool (D2). No new lifecycle code.
- The collector (`lib/metrics.js`) is unchanged. It already measures `authority.metrics()` under the binding gate, timeout and single flight, and treats a rejection as source 0 with no samples (D3).
- No change to `server.js`, `lib/store.js` or `lib/agentSession.js`. The process store is created with `configuredAuthority()`, and `server.js` passes `dataStore.authority` to the collector, so the new method reaches the scrape (D4).

## Decisions

- **D1.** Delegate, don't snapshot: every scrape reads live `pool.totalCount/idleCount/waitingCount` and the adapter's retry counters.
- **D2.** Closed and failed-start authorities raise `STORAGE_UNAVAILABLE` and do not return zeros. A zero would be a false measurement, and the contract says missing.
- **D3.** Keep #237 (scrape overlap) separate: no change to `measure`/`inflight`.
- **D4.** Document the closed or failed case as a row in the `docs/devops/metrics.md` missing-values table.

## Tests (written first)

| Level | File | Boundary |
| --- | --- | --- |
| Unit | `test/pg-configured-metrics-unit.test.js` | `selectAuthority` with stub `pg` and stub adapter loaders (counts pools), plus `collectOperationalGauges`/`renderExposition` |
| Integration | `test/pg-configured-metrics-integration.test.js` | the real selector and `pg` driver, a disposable database with real migrations, `createStore`, `createApp` over HTTP, a real `40001` retry, `pg_stat_activity` by `application_name` |
| E2E | `test/pg-configured-metrics-e2e.test.js` | `node server.js` in production mode on a disposable TLS postgres:16 container, `configuredAuthority`, an authorized machine scrape |

## Risks

- Opening the pool on a scrape before the first transaction: this is the same pool (Q1), so no extra resource is used.
- The integration test's real retry depends on SERIALIZABLE write semantics, which the adapter fixes (`BEGIN ISOLATION LEVEL SERIALIZABLE`).
