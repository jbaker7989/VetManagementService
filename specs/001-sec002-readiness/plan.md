# SEC-002 implementation plan

## Design

Add one storage-level validator shared by the readiness probe. Keep validation separate from request and intake schemas because persisted legacy rows may omit fields those workflows require. Validate the row object and ID plus types/structures current readers and writers actually consume. Keep other metadata and optional omissions compatible. Treat invalid JSON and filesystem errors as unavailable using the existing path. Do not repair or rewrite data.

`createStore.checkReady()` loads patients and visits via the existing locked read paths, validates both collections, then performs the existing directory and backup access checks. Express preserves the current coalesced, bounded readiness operation and generic response. `/livez` stays independent.

## Test-first sequence

1. Unit-test the stored-record contract, including valid legacy omissions and nested invalid costs.
2. Integration-test malformed patient and visit collections through both GET aliases and HEAD; verify cache policy, no clinical leakage, liveness and no-restart recovery.
3. Add a container test against a writable mounted synthetic volume. Start with `[null]`, repair it while running, and confirm both readiness and a normal read.
4. Implement the validator and wire it only to readiness.
5. Run focused tests, complete Node suite and Docker acceptance suite; run Spec Kit converge against requirements and record results.
