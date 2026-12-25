# MA-17a and MA-22 to MA-31: agent safety, provenance and runtime findings

Source: multi-agent review of `1b0ab46`, 2026-12-25. Full stories: `docs/product/02-planning-and-alignment/feature-multi-agent-clinic.md`.

## MA-22 Ask Rx works with the server's own drug catalog

As a veterinarian, I want a valid recommendation to reach me in production, so the feature works where it matters and not only in tests.

- AC1: The server's lazily loaded catalog exposes every member of the full catalog; a parity test fails if one is missing.
- AC2: A consultation through the server's own catalog object returns a verified option with its catalog version.
- AC3: A defect in the validator is reported as an agent failure and logged for operators; the model is not asked to retry.

## MA-23 Every new medication needs its prescriber's approval

As a practice owner, I want every medication approved by the vet it names, so no record claims a sign-off that never happened.

- AC1: A proposal with any new medication entry can be approved only by its prescribing vet, whether or not it has an FDA citation.
- AC2: Any staff member can still reject it, and can still approve visit changes that add no medication.
- AC3: The field that used to decide this (`fdaReference`) is chosen by the proposing agent and no longer affects who can approve.

## MA-24 The agent log names who really sent each message

As a compliance reviewer, I want the permanent log to name the real sender, so I can rely on it.

- AC1: Ask Rx requests are logged from `ask-rx`, and event-triggered jobs from `workflow`; the clinic agent appears only when it takes part.
- AC2: Existing rows are unchanged, still verify, and still show their patient and visit.
- AC3: The runbook states the change of wording and when it took effect.

## MA-25 Rx evaluation evidence expires when the agent's behaviour changes

As a medical director, I want a passing evaluation to count only for the version it tested, so nobody relies on stale evidence.

- AC1: Reports record a digest of the prompt, tools, catalog, validator and safety rules.
- AC2: A digest that no longer matches turns Ask Rx off with reason `agent behavior changed`, and an old report cannot turn it back on.
- AC3: Consequence, documented: each catalog refresh needs a new live evaluation before Ask Rx works again.

## MA-26 Known drug dangers are checked by code

As a veterinarian, I want well-known dangers flagged even when the model forgets them.

- AC1: Code raises alerts for MDR1-sensitive breeds, a second NSAID, an NSAID with a corticosteroid, and recorded pregnancy or lactation.
- AC2: Alerts appear in the answer, on the card and in the validation log, separate from the model's own cautions.
- AC3: An alert never hides an option, and the text never implies that no alert means safe.

## MA-27 Record allergies and check them

As a veterinarian, I want recorded allergies checked against each option.

- AC1: Patients have an `allergies` field, shown in Ask Rx and changed only through approval.
- AC2: An allergy to the drug, or to its class (NSAIDs, penicillins, cephalosporins, sulfonamides, corticosteroids), raises an alert.
- AC3: `none known` raises nothing; unclear text raises the alert.

## MA-28 A failed model request is shown as a failure

As front-desk staff, I want to know when the assistant failed, so I don't assume my request was handled.

- AC1: When the provider fails, chat and upload show an error, not `done`, and the run is audited as a failure.
- AC2: A provider error the runtime recovers from is not reported.
- AC3: Provider details go to the operator log, never to the browser.

## MA-29 One agent turn at a time per session

As an auditor, I want every tool call recorded under the message that caused it.

- AC1: A second message during a turn gets 409 `SESSION_BUSY` and starts no run.
- AC2: The first turn finishes normally and the session then accepts messages.

## MA-30 Idle cleanup leaves other work alone

As front-desk staff, I want a chat proposal to survive when an old upload session times out.

- AC1: Closing an idle context cancels only that context's proposals.
- AC2: Closing the whole session still cancels everything.

## MA-31 The Rx agent sees clinical data only

As a practice owner, I want owner and billing data kept from the model provider unless it is needed.

- AC1: Rx reads leave out owner details, staff names, bills, clinic location and DEA numbers.
- AC2: Diagnosis, notes, medications and allergies are still available.

## MA-17a Run budgets

- AC1: `maxToolCalls`, `maxTokens` and `maxCostUsd` in agent.json stop a run; null is unlimited.
- AC2: One budget covers a whole Rx consultation, retry included; exceeding it returns no recommendation and is logged.
- AC3: The Rx agent ships with 20 tool calls (#84) and 500,000 tokens. These are starting assumptions to adjust from live usage.

## Clarifications

- Every medication needs the prescriber (product owner decision, 2026-12-25). There is no exception for over-the-counter items.
- Alerts inform and never remove an option. The first lists were written by software and need MA-33 before clinical use.
- Rows already in the agent log keep their old sender name; the log is append-only.
