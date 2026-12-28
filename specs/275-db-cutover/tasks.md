# Tasks

- AC1/AC3 unit: verify the cutover order and that a failed step leaves maintenance on without advancing.
- AC2 unit: distinguish a committed contract, an unchanged ledger, and unavailable diagnostics. Integration: take a real PostgreSQL restore point, migrate and restore.
- AC1/AC2/AC3 end-to-end: use an incompatible test-only migration, prove refusal to roll, observe HTTPS maintenance, check stopped old replicas and ready new replicas, read the original synthetic record, and restore the old image.
- Record red and green evidence, gate counts, and downtime with the date.
