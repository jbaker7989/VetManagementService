# Convergence for #193

| AC | Unit | Integration | End-to-end | Evidence |
| --- | --- | --- | --- | --- |
| AC1 | `model-data-governance.test.js` checks the frozen inventory and redaction patterns. `local-proposal-fields.test.js` checks the typed merge. | The governance tests capture tool and specialist output with canaries. `clinical-local-fixtures.test.js` checks fixture separation and exercises the scripted approval path. | `model-data-governance-e2e.test.js` records chat, signed-in Ask Rx and text intake. `local-proposal-fields.test.js` exercises local owner, staff and bill changes through HTTP. The browser test completes both card types and initiates text intake. | Pass. |
| AC2 | `model-data-governance.test.js` tests confirmed, missing, false and malformed flags for single pins and a failover list. | Existing `production-mode-integration.test.js` covers production app construction and staff requirements. | `model-data-governance-e2e.test.js` verifies process refusal before serving. | Pass. Operators verify provider account controls and attest to both settings. |
| AC3 | `model-data-governance.test.js` checks required note fields and operator variable names. | The operator instructions and startup refusal list the deployment details to verify. | Documentation only. | The clinic notice is ready for the owner to complete. |

## Evidence

- `evidence/red.log` records 21 passes and nine intended failures on the base implementation. `evidence/red-specialist.log` isolates a further nested-field disclosure with one intended failure.
- `evidence/green.log` records 49 passes, including the legacy visit note regression. `evidence/gates.log` records the targeted regression commands, audit and diff check.
- `evidence/owner-red.log`, `evidence/local-red.log`, `evidence/local-browser-red.log` and `evidence/fixtures-red.log` capture the new failures before the owner policy, local forms and fixtures were implemented. `evidence/owner-green.log`, `evidence/local-green.log`, `evidence/local-browser-green.log` and `evidence/fixtures-green.log` capture the corresponding checks. `evidence/owner-gates.log` lists the follow-up commands and counts.

## Pending decisions and release evidence

- Fill `[owner to confirm: provider]`, `[owner to confirm: region]`, `[owner to confirm: retention]`, and `[owner to confirm: terms]` before publishing the clinic notice.
- The clinical and Rx digests cover the edited `lib/tools.js`, `lib/modelViews.js`, and `lib/modelDataInventory.js` and the new `lib/modelPrivacy.js`. The clinical digest also covers the edited `agent-home/brain/brain.md` and the newly listed `lib/intake.js` and `lib/localProposalFields.js`. Rx also covers the edited `lib/rxAgent.js` and `lib/rx/behavior.js`. `lib/eval/clinicalReport.js` changed the clinical file list. The synthetic clinical suite cases and reference recordings also changed. Production eligibility requires fresh live reports for the deployed models.
- Best-effort masks can miss unconventional contact details, unlabelled names and bare amounts in prose. Staff use the local fields for this information.
