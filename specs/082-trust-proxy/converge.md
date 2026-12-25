# Convergence #82

## Review correction to 34e033f

The review reverses the original /0 compatibility decision: trust-all CIDRs now
stop startup with `TRUST_PROXY trust-all is not allowed`. There is no /1-pair
normalization. Empty and whitespace-only values use the unset default (false).
Real IPv4/IPv6 subnets remain accepted with the same trust boundaries. README,
runbook, spec and plan reflect the revised configuration contract.

Failing first: four review tests failed before implementation (missing /0
rejection in parser/app construction, and blank values rejected by parser/HTTP
startup). The focused suite now passes 15/15: four unit, seven integration, three
end-to-end and one deployment configuration test. New blank HTTP coverage checks
both audit IP and anonymous bucket spoof resistance through real HTTP/SQLite.
The revised integration case checks startup rejection and boundaries of 10/8,
172.16/12 and fd00::/8. Evidence is in evidence/review-red.log and tasks.md.

Review verification (Node 24.20.0):

| Command | Result |
| --- | --- |
| `node --test test/trust-proxy.test.js` | 15 passed, 0 failed/cancelled/skipped |
| `npm test -- --test-concurrency=4` | 973 tests: 972 passed, 0 failed/cancelled/skipped, 1 existing #131 todo; 55.23 s |
| `npm run test:eval -- --replay` | 36/36, capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | 24/24, every Rx metric 100% |
| `git diff --cached --check` | clean |

Replay reports are ignored artifacts:
`eval/reports/2026-12-25T00-09-14-043Z.json` and
`eval/reports/rx-6a8b8534-9309-4124-9b89-78d021575522.json`.
There were no failing gate reruns for this review correction.

 No new route, UI, storage,
prompt, dependency or out-of-scope change; no replay re-recording. Docker was
already verified for the original story; the review requests the full suite and
both replays. One additional local coauthored commit carries this correction; its hash is in
the completion report. Nothing remains except coordinator review/integration.

## Original implementation and verification (historical)

The historical /0 normalization below is superseded by the review correction.

Implemented round 6 K2 within the permitted files, plus a new parser, tests and
Spec Kit artifacts. No scope deviation, new route, dependency, UI, storage or
prompt change. Browser and archive gates do not apply. No replay was re-recorded.

Acceptance evidence:

- AC1: lib/trustProxy.js accepts only unset, decimal hops 1–5, loopback or explicit
  IPv4/IPv6 CIDRs. Validation runs first in createApp, before any listener. App
  construction tests reject invalid values; HTTP tests exercise unset, hop,
  loopback and CIDR trust. Valid /0 CIDRs are normalized to equivalent /1 pairs
  because Express's parser rejects /0 directly; a failing-first regression covers
  successful compilation and both halves of each address family.
- AC2: deploy/local-proxy.conf is the only deploy nginx config. It now appends the
  observed peer via X-Forwarded-For and sets X-Real-IP. Static coverage and the
  existing Docker HTTPS proxy rehearsal verify compatibility.
- AC3: Chat and upload use actor:<id>, client:<id>, or ip:<req.ip>. The audited
  limiter wrapper carries locals to keyFor(req, res), preserving durable refusal
  recording and Retry-After. Two real OIDC staff and two bearer machine clients
  each get independent chat/upload buckets even with overlapping staff/client
  IDs. Changed forwarding headers and body identity claims cannot reset a staff
  or client bucket. Ask Rx retains its existing actor key and limiter behavior.
- AC4: Existing audit call sites already use req.ip, so proxy trust corrects the
  recorded value without rewriting those calls. Real HTTP/SQLite integration
  tests verify resolved diagnostic IPs and durable rate-limit refusal events.
  Unset/untrusted peers ignore spoofed forwarding; trusted paths use the nearest
  configured hop, not a forged earlier entry.

TDD: Initial 11-test run had 9 failures and 2 passes; the first failure reproduced
429 for the second authenticated staff actor after the first exhausted the shared
bucket. Additional /0 regression failed before normalization. The final focused
suite has 12 passes (2 unit, 7 integration, 2 end-to-end, 1 deployment test).
Failing output is committed under evidence/ and summarized in tasks.md. Clarify,
checklist, analyze and acceptance mapping are recorded in spec.md and plan.md.

Operator setup: TRUST_PROXY remains opt-in, as specified. Set the actual topology
in the application environment; hop counts require restricting direct access
and preventing shorter alternative ingress paths. Prefer explicit proxy CIDRs
when path lengths vary. Buckets remain in memory per process. README, production
runbook and an append-only .env.example comment document the configuration.

Final full verification: `npm test -- --test-concurrency=4` completed successfully:
**970 tests, 969 passed, 0 failed/cancelled/skipped, 1 existing todo**, one suite,
87.06 s. The unchanged todo is “follow-up #131: revert of a species change
re-checks extra-label records.” All twelve #82 tests passed within this full run.
`git diff --cached --check` is clean (captured red logs have trailing spaces
removed). No implementation work remains; coordinator review/integration is next.
The single local commit and its hash are reported via worker_done; no push, PR
or GitHub issue change was made.

Final replay/Docker gates on the completed implementation:

| Command | Result |
| --- | --- |
| `node --test test/trust-proxy.test.js` | 12 passed, 0 failed/cancelled/skipped |
| `npm run test:eval -- --replay` | 36/36 cases; capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | 24/24 cases; all Rx metrics 100% |
| `npm run test:docker` | 19 passed, 1 suite, 0 failed/cancelled/skipped; 156.43 s, including HTTPS proxy rehearsal |

Replay reports (ignored artifacts):
`eval/reports/2026-12-25T00-00-02-087Z.json` and
`eval/reports/rx-70c5e135-16be-44be-aea1-887767bc7108.json`.

The second full run reported 968 passed, 1 failed, 1 existing todo, 0 cancelled or
skipped (970 tests, 202.39 s). The unrelated approval-security test uses an 8 ms
proposal deadline and lost its queue entry before reading it under concurrent
Docker/replay load (`rejected.id` on undefined). It passed in the earlier full
run and passed the isolated diagnostic command immediately (1/1). No existing
approval test or implementation was changed; the final full gate is rerun after
the competing gate processes finished. The first full run's only failure was the
new /0 test's corrected address-family assumption, as documented in tasks.md.

The next default-concurrency full run encountered two unrelated timing failures:
C3R #18 saw two stale-lock reclaimers instead of one, and the nested eval CLI
exceeded its existing 170 s timeout. The approval-security test passed this time.
The host load average reached 422.45 (one minute), so the final full gate uses
`npm test -- --test-concurrency=4` to run the same files/assertions with less
scheduling pressure. No timeout, test assertion or production code was changed
for these failures. This is a verification-command adjustment, not an
implementation-scope deviation. That intermediate run had 970 tests: 967 passed,
2 failed, 1 existing todo, no cancellations/skips (261.34 s); the final successful
full run above supersedes it.
