# Clarifications for #250

1. **The issue's mechanism is fixed.** #209 already retains `entry.bytes`. It is kept as regression coverage; the proven defect is the partial directory after an interrupted retention (spec, reproduction 2).
2. **Atomic visibility, not cleanup.** A killed process runs no cleanup, so the fix makes the partial state invisible instead: copies go into `.legacy-import-staging-<stamp>-<n>` (a leading dot, so `RETAINED_DIR` never matches it), are fsynced and verified, and the directory is renamed to `legacy-import-<stamp>-<n>`.
3. **Stale staging directories stay.** A killed attempt can leave a hidden staging directory. It is never discovered or reused, and the next attempt does not sweep it, because a concurrent attempt may own it. Operators can delete `.legacy-import-staging-*` once no import runs.
4. **Commit order is already right.** Retention completes before the authority write; a commit failure removes the retained directory and a post-commit failure keeps the one the ledger names. Not changed.
5. **Parser causes.** `LEGACY_INVALID` errors keep the JSON parser error as a private `cause` (the `StorageError` convention), and it can quote source text. The command never prints a cause, only the closed code; the e2e test checks stderr. Changing the shared convention is out of scope (finding, low).
6. **No behaviour-digest inputs change.**
