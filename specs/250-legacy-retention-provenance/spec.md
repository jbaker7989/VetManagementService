# #250 Legacy import can retain bytes that don't match its provenance

**Issue:** [#250](https://github.com/jbaker7989/VetManagementService/issues/250) (P2, deterministic). Related to #209.
**Branch:** `r21/250-legacy-retention-provenance`, from `r21/plan` (6f03e56).

## Story

As an operator moving a legacy clinic to database storage, I want retained source copies to match the bytes recorded in migration provenance, so I can verify the import and recover from the retained source.

## Acceptance criteria (verbatim)

- **AC1.** The retained copies and the committed ledger describe the same validated bytes, or the import fails cleanly with no committed records or success audit event.
- **AC2.** Retain a consistent result for each source on retry and keep diagnostics free of source values.
- **AC3.** Verify byte/hash equality at unit level, a changed-file case and committed authority state at integration level, and the normal migration command end to end.

## Reproduction on `r21/plan`

1. **The issue's sequence no longer reproduces.** `readLegacyStorage` on a two-byte `[]` `patients.json`, then a four-byte `  []` saved at the same path, then `retainLegacySources` on the reader's result: the retained copy is 2 bytes and its SHA-256 equals the ledger digest. #209 (round 16) made retention write the validated buffers (`entry.bytes`) and verify the copy.
2. **The proven defect: an interrupted retention leaves a partial, discoverable `legacy-import-*` directory.** Retention created the final `backups/legacy-import-<stamp>-<n>` directory first and then wrote each copy into it. When the import process is killed between copies (SIGKILL, or Ctrl-C), no cleanup runs. A synthetic source with `patients.json`, `backups/changes.1.jsonl` and `backups/changes.jsonl`, with the process killed as it writes `changes.jsonl`, left `legacy-import-2026-12-27T00-00-02.000Z-729888490` holding only `patients.json` and `changes.1.jsonl`. `discoverRetainedHistorySources` (the #21 history import) then reported `backups/legacy-import-…/changes.1.jsonl` as a retained cutover copy, although no ledger names that directory and it holds only part of the source. A retry retains into a new directory and leaves the partial one in place.

Scripts: `evidence/repro.log` records both runs.

## Requirements

- **R1 (AC1).** Retention writes only the validated, hashed bytes, verifies each copy's size and SHA-256 before the import commits, and fails the import with nothing committed if any copy cannot be made or verified.
- **R2 (AC1, AC2).** A `legacy-import-*` directory appears only once it holds every verified copy of one attempt. Copies are written into a hidden staging directory that never matches the #21 discovery pattern and is renamed into place after verification.
- **R3 (AC2).** A retry after a failed or interrupted retention retains again from the same validated bytes into its own directory. No partial directory is left under, or reused as, a `legacy-import-*` name.
- **R4 (AC2).** Errors and the command's output carry closed codes only, never source values.
