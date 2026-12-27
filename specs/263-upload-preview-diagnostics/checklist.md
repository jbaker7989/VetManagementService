# Requirements checklist: #263 diagnostics

- [x] Every acceptance criterion (AC1–AC6) maps to at least one test in tasks.md.
- [x] Unit, integration and real-browser end-to-end tests are listed in tasks.md before implementation, and each fails before the code exists (evidence/red.log).
- [x] Redaction is allow-list based, and tests try file contents, file name, patient and owner values, session IDs, payloads and query strings.
- [x] Diagnostics are opt-in; a default page does not request `/vendor/tslog/`.
- [x] tslog is loaded through the app's static boundary under the existing CSP; no bare specifier reaches the browser.
- [x] AC7: every phase has span, status (start, success/fail, or pending marker), durationMs on terminals and a stable source; error records have a safe name, code, sanitized stack and callsite (unit + e2e).
- [x] AC7: the harness reports its own phases with status, duration and source, pending at its limit and failed on a Chrome error.
- [x] AC8: a stuck shared start-up renewal is reported pending, and an upload-started renewal that fails or hangs is reported fail or pending, before `upload.request.start`, with no session IDs, URLs, file names or payloads (unit, integration, e2e).
- [x] No budget, timeout or retry changed.
- [x] Existing browser suite and `npm test` pass on the diagnostics commit.
- [x] #263 is not marked resolved unless the evidence establishes the cause.
