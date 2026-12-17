# Analysis
`auditPermission` binds staff authority to an admin with a valid clinic and no machine client. `/api/me` applies that helper only for staff and uses get(..., []) to deny all machine clients. Existing OIDC middleware handles unauthenticated deployment requests; local anonymous mode reveals no capability.

The UI makes only the existing history/export requests, with allowlisted filters and no clinic parameter. It requests limit=100 and preserves each nextCursor, including empty progress pages. Changing filters or opening/closing records increments a generation, so stale list and export completions do not alter the active view. Existing API validation handles oversized filters, invalid dates, foreign cursors and export limits. Read and denial auditing remain covered by real SQLite/HTTP tests and browser fixtures that use actual OIDC sessions through a same-origin test relay.

No Spec Kit command scripts are installed in this repository; clarify, checklist, analyze and converge are recorded as reviewed feature artifacts. The only issue/plan mismatch is documented in clarify.md: oldest-first API order is mandatory under the supplied plan and the API must stay unchanged.
