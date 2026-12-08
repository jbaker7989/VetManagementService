# SEC-002 P1 bug development plan

This plan follows up on commit `84de0e0`. It covers the two P1 stories, issues [#6](https://github.com/jbaker7989/VetManagementService/issues/6) and [#9](https://github.com/jbaker7989/VetManagementService/issues/9). Verify with synthetic records and an agent stub. The private or staff-authenticated ingress remains the boundary for browser access.

## Issue #6 — Staff review of integration proposals

1. Keep proposal ownership on the integration session. Surface a marked copy of each eligible proposal in the browser queue without including the submitting session ID. Keep proposals created in the browser visible only to their originating browser session.
2. Require an active browser session for listing and deciding actions. Deny machine credentials on both decision routes, including credentials with the deprecated approval scope. Resolve proposal ownership on the server, preserve expiry and audit behavior, and claim the action once.
3. Handle failures in the browser review card. Re-enable its controls if the request fails and the action is still visible. Show the error in the card. If another reviewer already claimed the action, refresh the queue and show that it is unavailable if refresh also fails. Preserve the prohibition on automatic retries.
4. Exercise the browser review controls using a synthetic proposal. Cover a transient failure followed by a human retry. Exercise the machine-to-staff handoff with the actual approval gate, both decision routes, single-use behavior, and the existing browser-session isolation tests.

## Issue #9 — Basic-auth ingress compatibility

1. Keep Host and browser provenance checks in front of credential routing. Accept forwarded Basic only when it has a valid Base64 user/password representation, and treat it as an opaque ingress credential. It still has to pass the same-origin browser path and its application header check.
2. Keep Bearer authentication and scopes unchanged. Reject invalid, duplicate, and mixed authorization without selecting a different authentication path. Keep credentials out of responses and logs.
3. Exercise API reads and writes with forwarded Basic, malformed Basic, valid Bearer, invalid Bearer, and missing browser request signals. Verify the actual local TLS proxy preserves forwarded Basic for same-origin browser calls and still denies failed requests. Use test credentials exclusively.

## Response and state checks

| Scenario | Expected result |
| --- | --- |
| Staff lists pending actions | The queue shows the browser session's own proposals and live integration proposals. Integration cards disclose no machine session IDs. |
| Machine lists or decides pending actions | `403`. The proposal remains pending and storage stays untouched. |
| Staff approves twice, or two decisions race | One request claims the proposal. The other receives `404`. Clinical storage records at most one mutation. |
| Staff rejects an integration proposal | The proposal disappears from the queue. The waiting agent can finish and clinical data remains unchanged. |
| Decision submission fails temporarily | The card announces a failure and staff can click again. The browser sends no automatic retry. |
| Well-formed forwarded Basic and valid same-origin signals | The request follows the browser path for both reads and JSON writes. |
| Well-formed forwarded Basic with missing application header or mismatched origin | `403`. |
| Malformed Basic or invalid Bearer | `401` with a Bearer challenge. |
| Multiple Authorization values | `403` before routing. |
| Valid scoped Bearer behind the TLS proxy | Authorized machine routes remain available. Browser review routes remain separate. |

## Verification and handoff

- Run the Node 24 HTTP and approval regression suite.
- Run the Chromium smoke tests, including a real approval card retry.
- Run Docker acceptance against the local HTTPS proxy.
- Link results and the implementation from the SEC-002 branch. Production ingress must enforce staff access to review routes and preserve the machine credential contract.

## Verification results

122 Node 24 tests, 17 Docker tests, and two Chromium tests passed. Coverage includes staff approval and rejection, one write under competing approvals, manual retry after a transient error, duplicate credentials, and Basic and Bearer forwarding through the local TLS proxy. The production ingress was outside this test run.
