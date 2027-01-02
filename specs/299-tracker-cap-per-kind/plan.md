# Implementation plan

Partition `createAudit` by the two existing tool kinds. Keep touch order and an index of last alert order for each partition. Remove a victim from both indexes and choose it in constant time after the bounded expiry sweep. Keep exact-cutoff counting and threshold + 1 stamps. Give the explicit sweep one budget across both partitions and rotate its starting kind so a busy partition cannot starve the other.

Use the existing strict `auditTrackerSettings` parser and document the per-kind cap in `.env.example` and the operational metrics guide. Check both declared behaviour-digest input lists. Run against SQLite with synthetic tool inputs and a loopback model stub.
