# #310 Unreadable backup directory during the stale-staging sweep

- **AC1:** if `sweepStaleStaging` can't list or `lstat` entries, the run reports a closed line (for example `could not check for stale staging directories`), with no path, and goes on with the dry run or import as before.
- **AC2:** integration tests with `backups/` at mode 0300, for a dry run and for an import.
