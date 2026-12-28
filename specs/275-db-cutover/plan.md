# Plan

- Share the rolling lock and drain all app services while nginx serves an updating response with HTTP 503 and Retry-After.
- Stream a PostgreSQL custom-format restore point to a restricted timestamped host file before running the migrator. Restore as one database transaction.
- Restart the configured pool under maintenance, check each internal readiness route, then reopen the public endpoint.
- Document failure recovery, verification, and measured rehearsal time.
