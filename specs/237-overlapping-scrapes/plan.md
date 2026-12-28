# #237 Plan

## Change
`lib/metrics.js`, `collectOperationalGauges`, `measure(source, work)`:

```js
let query = inflight.get(source);
if (!query) {
  query = Promise.resolve().then(work);
  inflight.set(source, query);
  const settle = () => { if (inflight.get(source) === query) inflight.delete(source); };
  query.then(settle, settle);
}
try { const value = await within(query, timeoutMs); up.set(source, 1); return value; } catch { up.set(source, 0); return null; }
```

The comment above the function is updated to say later scrapes wait on the in-flight query within their own timeout.

## Why it meets the ACs
- **AC1:** a later scrape awaits the same query; a healthy query that settles inside its timeout gives it `source_up 1` and its gauges.
- **AC2:** `within()` still bounds each scrape; failures and timeouts still set `source_up 0` and leave the gauges out; the map still holds one query per source until it settles; clinic gauges still wait for `clinic_binding` to be 1.
- **AC3:** tests at three levels (spec.md).

## Tests
- **Unit** (`test/metrics-overlap-unit.test.js`): fake sources driven by barriers. Timing is deterministic: a "settles after the timeout" case waits for the timed-out scrape to answer before releasing the barrier.
- **Integration** (`test/metrics-overlap-integration.test.js`): a real SQLite clinic authority (`createTempStore`), with PostgreSQL 16 too when `VET_PG_TEST_URL` is set, a shared `inflight` map and a held binding read.
- **End-to-end** (`test/metrics-overlap-e2e.test.js`): a spawned `node server.js` with metrics on and the metrics-read credential; a test-only `--import` hook holds each clinic authority read for a fixed time while a hold file exists. Two simultaneous scrapes both carry the clinic gauges, and the held reads stay below two scrapes' worth.

## Risks
- A scrape now takes up to its timeout when a source is slow, instead of answering at once. That is the timeout the operator configured (`VET_METRICS_SOURCE_TIMEOUT_MS`), the same bound the first scrape already had.
