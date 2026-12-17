# Converge #32

Implementation follows the supplied shared rules and story section 2. Base was af10adb on
origin/feat/office-charge; working branch is feat/32-approval-bill-preview; runtime Node v24.20.0.
Dependencies were already installed, so npm ci was unnecessary.

## Acceptance evidence

| Issue acceptance criterion | Status | Automated evidence |
| --- | --- | --- |
| Shared applyOfficeCharge preview | Met | buildDiff bill preview matrix in test/approval-bill-preview.test.js |
| Derived total with before/after, server calculation | Met | unit matrix and Chrome calculated-badge/before/after assertions; audit fields test |
| Readable item/type/two-decimal amounts and office label | Met | Chromium approval card shows escaped bill line items, office charge and calculated total |
| Agent office replaced with note | Met | replace agent office unit + integration; Chrome rejects 999.00 and shows 40.00 + replacement note |
| Legacy untyped note | Met | legacy untyped and mixed typed/untyped unit cases |
| Approval saves preview exactly for add/change/remove/replacement/legacy | Met | gate/store integration matrix, comparing persisted costs and total to pending preview |
| No-cost proposals unchanged | Met | proposals without costs keep their existing diff |
| Unit and browser coverage | Met | new unit/integration file and new Chrome test; red/green evidence retained |

## Validation

- RED: `node --test test/approval-bill-preview.test.js`: 1 passed, 24 failed, 0 skipped;
  reproduced missing computed costs/total/notes.
- RED browser: Chrome, `--test-name-pattern='approval card shows escaped'`: 0 passed, 1 failed, 0 skipped.
- `node --test --test-reporter=tap test/approval-bill-preview.test.js`: 25 passed, 0 failed, 0 skipped.
- `npm test`: 327 passed, 0 failed, 0 skipped (evidence/full-node.log).
- `QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser`:
  11 passed, 0 failed, 0 skipped. No Docker suite required by the plan for #32 (no server route changes).
- `git diff --check`: passed.

The first full run had 326 passed/1 failed because approval-security's exact expected diff predates #32.
Its expectation now includes the required note and derived total; all prior assertions remain.
The existing suite reports one Bash 4-specific configured-case assertion unavailable under this host's Bash 3;
Node reports zero skipped tests.

## Risks outside scope

Approval has no optimistic concurrency check. Reproduction: seed a visit at total 110, propose a replacement
vet fee of 200 (preview 220), write a concurrent replacement fee of 300 (saved total 330), then approve the
pending proposal. Its saved total is 220, exactly the preview, but the displayed before remains 110 and
the concurrent bill is replaced. Confirmed by evidence/concurrency-probe.log; this is existing approval
behavior, unchanged by #32. Conflict handling needs a separate story.

The browser tests use the real public app and a server-built diff with a stubbed queue, while the integration
matrix independently uses a real approval gate, durable audit and store. No new paths, logs, permissions,
environment variables, billing rules or schema changes. Push, PR and independent review belong to coordinator.
