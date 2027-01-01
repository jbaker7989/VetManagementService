# Verification for #301

The test issues one valid session and asks nginx to route a single read-only request with that session ID. The process nginx selects becomes A. The other process becomes B, and A2 starts on the selected port after A is killed.

| Acceptance criterion | Evidence |
| --- | --- |
| AC1 | Unit tests cover one probe, invalid or empty IDs, a different upstream for the same ID, unavailable or ambiguous peers, and the fixture trace. The real nginx integration covers the explicit ID with a competing cookie, peer loss, changed membership, and config startup cleanup. The E2E subtest proves the first chat reaches the selected peer and makes one model request. |
| AC2 | Comparing against `ad3a848`, the E2E code from the second chat through replacement is identical after substituting the selected process and port. The original killed turn, busy lease, recovery, no-replay, surviving approval, and replacement assertions all ran. The diff contains no deployed proxy or application changes and no session-selection retry. |
| AC3 | The isolated Linux gate passed 200 of 200 complete file invocations. The 400 TAP tests had zero failures, skips, cancellations, or todos. |

## Before the fix

- On unchanged `ad3a848`, 62 of 64 isolated Linux Docker E2E invocations passed. Run 64 failed at `a session hashed to replica A`. Run 3 failed separately waiting for proxy startup.
- A controlled copy of the old test selected six real, newly issued IDs that nginx mapped to B without modifying the six-attempt assertion. All six chats finished on B, then the original assertion failed.
- The added unit cases failed before the fixture change. The real nginx integration and new E2E check both failed because their upstream trace was missing.

## Commands

Run from the repository root with an isolated PostgreSQL 16 test authority and Docker. Verification used Node 24.24.0 and nginx 1.30.9 on Linux Docker Engine, and Node 24.20.0 on Docker Desktop.

```sh
# Focused, including the browser session and real nginx boundary
node --test test/ha04-nginx-host-route-unit.test.js \
  test/ha04-nginx-host-route-integration.test.js test/ha04-replica-chat-e2e.test.js

# Adjacent, including SQLite, PostgreSQL, managed nginx, and the durable replica E2E
node --test --test-concurrency=2 test/ha03*.test.js test/ha04*.test.js \
  test/ha05*.test.js test/durable-state-replicas-e2e.test.js

git diff --check
git diff --exit-code ad3a848 -- deploy server.js lib
```

The final focused run on Docker Desktop passed 13 of 13 tests. The adjacent run on Linux Docker Engine passed 54 of 54 tests. Both reported zero skips and failures.

## Repeat gate

The baseline checkout ran `node --test test/ha04-replica-chat-e2e.test.js` once for each of 64 numbered invocations via `seq 1 64 | xargs -P 8 -I @`. A candidate load run in the same Docker network namespace passed 198 of 200 invocations. Runs 167 and 172 timed out starting the proxy before session selection.

The confirmatory gate starts eight independent Linux Docker engines with separate network namespaces. Each engine runs 25 consecutive invocations serially against the shared, isolated PostgreSQL test service. Every ordinal is submitted once and gets its own database, nginx proxy, and model stubs.

```sh
seq 1 8 | xargs -P 8 -I @ sh -c 'docker exec "vet-301-lane-$1" sh /work/run-isolated.sh "$1"' sh @
```

The per-engine `/work/run-isolated.sh` runs from `/work/green`, sets `VET_PG_TEST_URL` to the throwaway PostgreSQL service, and scores every full-file invocation as follows.

```sh
lane=$1
first=$(( (lane - 1) * 25 + 1 ))
last=$(( lane * 25 ))
mkdir /tmp/repeat-301
failed=0
for i in $(seq "$first" "$last"); do
  log="/tmp/repeat-301/run-$i.tap"
  if node --test --test-reporter=tap test/ha04-replica-chat-e2e.test.js > "$log" 2>&1 &&
    grep -qx "# tests 2" "$log" && grep -qx "# pass 2" "$log" &&
    grep -qx "# fail 0" "$log" && grep -qx "# skipped 0" "$log" &&
    grep -qx "# cancelled 0" "$log" && grep -qx "# todo 0" "$log"; then
    printf "%s PASS\n" "$i"
  else
    printf "%s FAIL %s\n" "$i" "$log"
    failed=1
  fi
done
exit "$failed"
```

The result audit matched the ordinals 1–200 one-for-one to passing logs. Each log contained the original scenario and the new E2E subtest. All eight proxy engines had zero containers left, and PostgreSQL had zero `vet_ha04_*` databases left after the gate.
