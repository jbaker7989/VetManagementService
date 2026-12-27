# Plan: #266 Checkpoint lock ownership (stale release evicts the current owner)

The detailed plan, with commands, is `docs/product/02-planning-and-alignment/plan-atomic-stale-checkpoint-lock.md`.

## Approach
| File | Change |
| --- | --- |
| `lib/archive/localLock.js` (new, internal; nothing outside `lib/archive/` imports it) | The directory lock primitives, moved out of `checkpoint.js` with the fix applied. **Pure:** `lockRecord({ pid, host, at, token })` returns the exact bytes written. `holderOf(text)` returns the parsed record or `null`. `deadLocalHolder(holder)` behaves as today. `ownsRecord(text, owner)` matches `token`, `pid` and `host`. `isOwnPartialRecord(text, intended)` is true when `text` is a prefix of `intended`, the empty string included. **I/O:** `withGuard(file, work, { waitMs })` creates `${file}.reclaim` with `wx`, retries on `EEXIST` up to `waitMs` (0 = no wait), and removes the guard in `finally`. `acquireLocalLock(file)` returns an `owner`. `releaseLocalLock(file, owner, { waitMs })` returns `"released"`, `"not_owner"`, `"absent"` or `"guard_busy"`. |
| `lib/archive/checkpoint.js` | Uses `localLock.js` for the directory location. `openCheckpoint` returns the same `{ state, commit, release }`. The handle closes over `owner`. Every `release()` calls `releaseLocalLock` and resolves `undefined`; repeating it is safe, and it can be retried after a `"guard_busy"` result (no one-shot flag). Open-failure cleanup calls `releaseLocalLock`. The database location, the pure state transitions and all exports are unchanged. |
| Tests and helpers | See tasks.md. New unit, integration and e2e files for owner release. The held-winner race harness and the C3R #18 rewrite are supporting cleanup. |

## The algorithm
- **Create.** `token = crypto.randomUUID()`, `intended = lockRecord({ pid, host, at, token })`. `open(L, "wx", 0o600)`.
  - On `EEXIST`, go to *Contend*.
  - Otherwise write `intended`, `sync`, and `close` (the close happens in `finally`, which is missing today).
  - **If the write or sync fails:** run `withGuard(L, …, { waitMs: bound })`. Under the guard, re-read L and remove it only if `isOwnPartialRecord(text, intended)`. Then throw `ARCHIVE_CHECKPOINT_INVALID`, as today. A file still held by our `wx` cannot have been replaced, because every remover runs under the guard and reclaim never removes an empty or malformed record. So a prefix of our unique bytes is ours.
- **Contend.** Read `observed`, the raw text of L.
  - If `deadLocalHolder(holderOf(observed))` holds, run `withGuard(L, reclaim, { waitMs: 0 })`. Under the guard: if L is absent, return `true`. If the re-read text equals `observed` and is still a dead local holder, remove L and return `true`. Otherwise return `false`. A busy guard returns `false`.
  - On `true`, retry *Create* (2 attempts total, as today). Otherwise throw `ARCHIVE_LOCKED`.
- **Release.** Run `releaseLocalLock(L, owner, { waitMs: bound })` on every call (no one-shot flag, so a `"guard_busy"` release can be retried). Under the guard: if L is absent, the result is `"absent"`. If `ownsRecord(text, owner)`, remove L and the result is `"released"`. Otherwise the result is `"not_owner"`, and L is left byte-for-byte unchanged. A guard still busy after `bound` (about 1 s) returns `"guard_busy"`, leaves L in place, and does not throw.
- **Open-failure cleanup** (when `readCheckpoint` throws after acquisition) is the same owned release, after which the original error is rethrown.

## Decisions
1. **Token identity.** PID and host cannot distinguish two acquisitions by one process: reproduction steps 1 and 3 both have PID 27305. The token stays in the 0600 lock file and is never logged or put into an error.
2. **Every remover runs under one guard.** Release, open-failure cleanup, write-failure cleanup and reclaim each remove L only inside `withGuard` on `${L}.reclaim`, after re-reading and matching. Creation stays `wx` without the guard: it succeeds only when L is absent, so it cannot evict anyone.
3. **Fail-safe is preserved.** Any doubt (a malformed, remote, live or changed record, or a busy guard) leaves the lock in place and gives contenders `ARCHIVE_LOCKED`. A crash-left guard still needs an operator, exactly as `checkpoint.js` documents today.
4. **No new error surface.** `release()` resolves `undefined`. The reason codes stay internal to `localLock.js`, for tests and possible future metrics.
5. **The internal module is for testability.** It lets the pure helpers be unit tested and lets the write-failure path be tested without exporting test seams from the public `checkpoint.js`.
6. **The database path is untouched.** `openDatabaseCheckpoint` keeps `authority.acquireLock` and its fenced `commit` and `release`.

## Risks and compatibility
See the detailed plan §7. In summary: no API or error change; the record gains one field; legacy tokenless records are still reclaimable when dead; a mixed-version fleet is protected only once every writer is upgraded; release latency grows only when the guard is contended; a crash-left guard keeps its existing fail-safe behaviour.
