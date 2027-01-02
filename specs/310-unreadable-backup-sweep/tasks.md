# Tasks and acceptance checklist

- [x] Capture the real permission failure on the plan base and the separately verified retention failure.
- [x] AC1 unit in `test/unreadable-backup-sweep-310-unit.test.js`: check the three closed codes from both filesystem operations, propagate EIO intact, and leave candidates untouched after an incomplete scan.
- [x] AC1 and AC2 integration in `test/unreadable-backup-sweep-310-integration.test.js`: on real mode 0300 check the dry run, idempotent rerun and deliberate fresh-import refusal. Verify the ledger, records and retained directories.
- [x] AC1 and AC2 end to end in `test/unreadable-backup-sweep-310-e2e.test.js`: run npm against mode 0300 and an absent backup directory. Verify status, closed text and JSON diagnostics, and retention outcomes.
- [x] Implement the change, document refusal and reporting, and pass targeted gates.
