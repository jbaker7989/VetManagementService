# Clarifications

- #87 defines client visibility. #189 concerns forwarding service diagnostics. The existing code and runbook provide no opt-in for recording hidden exception text, so this change introduces none.
- Correlation comes from a service-generated UUID. Use the HTTP request or workflow run when available. Approval can fall back to a proposal UUID, Rx can use its conversation UUID, and a specialist can use its job UUID. Model tool-call identifiers, raw HTTP paths and session arguments can contain arbitrary data.
- Log reviewed code and error class values. Generic categories remain available for unfamiliar values. Preserve the existing reason classification for log readers, including classification of SQLite I/O errors.
- Existing #87 tests that explicitly require the raw diagnostic suffix conflict with AC1. Update those assertions to check the exact approved metadata and keep the client and durable outcome assertions.
- The service sweep includes Rx, specialist jobs, reference data, and snapshots because their error paths also reach shared service output. The final snapshot change in `lib/shutdown.js` changes only its error logging.
