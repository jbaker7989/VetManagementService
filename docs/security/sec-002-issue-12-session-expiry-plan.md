# SEC-002 development plan for issue #12

**Story** Recover the staff review queue after session expiry (P2)

**Implementation baseline** `security/sec-002-network-qa` at `2ac5832`, which includes the approval fixes from `f51fbeb`.

A Chromium probe left an integration proposal visible, simulated session expiry, and clicked Approve. Queue polling silently ignored the resulting `403`. The card showed the expired-session error and stayed visible, but the browser never requested a replacement session. Staff should be able to resume review in the same tab without a decision being submitted on their behalf. [GitHub issue #12](https://github.com/jbaker7989/VetManagementService/issues/12)

## Expected behavior

- When the approval list detects a session the server can no longer resume, renew the browser session and reload the list once. Keep review controls unavailable until the replacement list arrives.
- When a decision receives that response, renew the session and refresh the list. Approval or rejection after recovery requires a fresh staff click.
- Show a queue-level message during recovery and when it fails. This message must remain visible if the old card disappears.
- Reloaded results may include still-pending integration proposals. Browser-owned proposals stay linked to their original session. Expired proposals and proposals another reviewer has decided disappear when the list refreshes.
- Preserve the current session lifetime. Routine queue polling must not extend it. Preserve existing staff ingress requirements, browser request checks, machine restrictions, and single-use approval behavior.

## Implementation

### 1. Make session loss distinguishable in the API

In `server.js`, add a stable error code such as `SESSION_UNAVAILABLE` to the existing `403` from the session guard. Keep the existing `error` text and status for callers that only use those fields. Use one code for missing, unknown, expired, and wrong-owner sessions that reach the guard. The response must not reveal whether a supplied session belongs to someone else.

- Keep Host, origin, and caller permission checks ahead of session validation. Their denials must never carry the recovery code.
- Reuse `POST /api/session` for renewal. It may resume a valid owned ID or issue a replacement when the current ID is unavailable. Keep that endpoint's request and response format.
- Keep the queue list on the existing non-touching session check. Preserve the decision handlers and the existing `404` when a proposal has been claimed, expired, or is unavailable to the current reviewer.
- At the boundary, verify the failed decision returns before proposal lookup and before any mutation or approval audit event. Keep the owner and proposal checks on the replacement session.

### 2. Coordinate the browser session

In `public/app.js`, use one in-flight session request per tab shared by startup, chat, upload, and approval recovery. Snapshot the session ID associated with each request. Make a recovery triggered by an old response reuse a session that has already changed instead of requesting another replacement.

- Persist only a successful, validated session response. Ignore responses superseded by a newer session. NDJSON session events acknowledge the session used by that stream and must not overwrite a newer browser session or restore an obsolete upload preview.
- On an actual session change, invalidate requests tied to the old session, reset the queue's render key, and remove old cards and their controls. The new list must render even if it contains the same integration action IDs.
- Keep existing chat and upload entry points. If a session rotates while an upload preview is open or an old stream is returning its preview, require a fresh preview before confirmation. Check the preview's original session at send time after session initialization. Never submit a confirmation with a pending ID from a different session.
- Test two tabs sharing an initial stored ID. Keep request coordination per tab and tolerate independent recovery. One tab's late completion must not restore old cards or overwrite the session used by its newer requests.

### 3. Make queue refresh safe under concurrent requests

Keep the existing poll cadence during healthy operation. Allow only one queue load or recovery at a time per tab. If a decision completes while another load is in flight, coalesce its refresh into one follow-up load so an older list cannot hide the effect of the decision. Check the request's session or generation before rendering.

- Renew only after a `403` with the session-unavailable code. A plain `403`, a `401`, or a malformed response should display an appropriate queue error without renewing.
- After renewal, retry the safe list request once. If renewal or that retry fails, leave stale controls unavailable, show a retryable message, and delay subsequent background recovery attempts. Use a bounded delay, for example five seconds increasing to a 30-second cap, and reset it after a successful list. Coalesce manual and automatic retries through the same in-flight request.
- A transient network or server failure while the session is still valid should follow the queue's refresh error path. Keep browser session IDs out of messages and logs.

### 4. Handle approval and rejection results

Bind each rendered card to the session and queue generation that produced it. Capture the session ID at click time and submit the requested decision once. Keep both controls disabled while that decision is in flight.

| Decision result | Browser behavior |
| --- | --- |
| Success | Refresh the current queue and retire the decided card. Ignore a stale response from a prior session. |
| Session-unavailable `403` | Clear stale controls, renew and refresh the list, then prompt staff to review and click again if the proposal is still present. |
| Other `401` or `403` | Show the access error. Keep the session renewal logic idle. |
| Proposal `404` | Refresh the list and report that the proposal is no longer available. |
| Network failure or `5xx` | Show that the outcome could not be confirmed. Refresh the list before offering another click. The browser must never automatically submit the decision again. |

Use a persistent queue-level status region for recovery and access messages. Keep card-level status for errors tied to a card that is still current. Ensure cleanup for an older request cannot re-enable controls rendered for a different session.

## Regression tests

Use a fake clock with `createSessionRegistry` for HTTP tests and controlled response ordering in the browser fixture. Use synthetic proposals and an agent stub.

| Case | Assertions |
| --- | --- |
| Staff session expires while the queue is open | Initial list succeeds. Expiry returns the coded `403`. The browser renews once, retries GET once, and renders the current integration proposals. No decision POST occurs. |
| Approve or Reject is clicked just after expiry | Count exactly one decision POST from the first click and confirm no mutation. Renew and refresh. If the proposal remains available, a second click sends a single decision under the new session. |
| Browser-owned proposal and integration proposal coexist | The old browser proposal does not transfer to the new session. The live integration proposal remains visible. The list exposes no machine session IDs. |
| Proposal expires or another reviewer decides during recovery | The refreshed queue removes the card. A late decision remains single-use and does not change patient data twice. |
| Generic guard denial | Host, origin, missing application header, and machine denials produce no session-renewal request. Existing cross-session and machine decision tests still pass. |
| Startup, poll, and decision refresh overlap | One renewal runs. A delayed GET or decision response from the former session cannot restore the old list or enable old controls. A queued refresh observes a successful decision. |
| Renewal fails or the safe retry is also rejected | No refresh loop or automatic decision submission. The queue displays a failure, suppresses stale controls, and recovers after service returns. |
| Session changes during chat or upload | Late events cannot restore the old session. A stale upload preview cannot be confirmed under the replacement ID. Normal chat and upload streaming still work. |
| Tab resumes after being hidden or offline | The first usable poll recovers the list if needed. Controls reflect the current queue and no mutation is replayed. |

## Delivery checks

1. Add an HTTP regression for the new error contract and a Chromium regression that fails on the current behavior.
2. Implement the error code and browser recovery, then add deterministic race and guard-denial checks. Reuse the existing approval, network boundary, and browser fixtures.
3. Run the Node 24 suite, the Chromium browser suite, and the Docker HTTPS acceptance suite. Confirm session renewal, forwarding, and the existing approval flows still work through the local proxy.
4. Record test outcomes on issue #12. Link the implementation commit and QA results before marking the story complete.

## Verification results

123 Node 24 tests, 8 Chromium tests, and 17 Docker tests passed. Coverage includes expiry during polling and a decision, a fresh click after renewal, unchanged integration action IDs, a competing tab's stored ID, stale list and upload responses, persistent recovery errors, and backoff. The Docker proxy test covers a coded denial and a successful queue load with a replacement session. Production ingress was outside this test run.
