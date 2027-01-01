# Requirements checklist

- [x] A single issued session selects a replica through the real proxy ring.
- [x] Cases cover changed membership, malformed and empty IDs, upstream unavailability, and explicit session affinity with a cookie present.
- [x] The fixture covers proxy startup cleanup and keeps test resources isolated.
- [x] The original failover checks are required in full.
- [x] The repeat gate counts successful full-file runs without skips or retries.
