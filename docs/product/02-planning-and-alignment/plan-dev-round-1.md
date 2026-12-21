# Development plan, round 1: #71, #96, #49, #45

**Date:** 2026-12-20 · **Base:** `main` at `5fe6b94` · **Total:** 26 points

| Order | Issue | Title | Type | Pts | Branch | Worker |
|---|---|---|---|---|---|---|
| 1 | #71 | Rx validation accepts another species' dose and partial quotes | Bug, P0 | 5 | `r1/71-species-quotes` | Codex A |
| 2 | #96 | CR-01: versioned catalog, manifest, drug status, diff | Story, P0 | 5 | `r1/96-catalog-manifest` | Codex B |
| 3 | #49 | MA-07: Rx eval suite and per-clinic enablement gate | Story, P0 | 8 | `r1/49-rx-eval-gate` | Codex C |
| 4 | #45 | MA-03: Ask Rx form and recommendation card | Story, P0 | 8 | `r1/45-ask-rx-card` | Codex D |

All four run **in parallel**, each in its own worktree from `origin/main`. Claude integrates them
in the order above, runs the full suites after each merge, reviews for bugs and edge cases, then
closes the issues and pushes.

## How every worker works (SDD + TDD)

1. **Spec first (SDD).** Create `specs/<NNN>-<slug>/` with `spec.md` (user story, acceptance
   criteria copied from the issue, edge cases), `plan.md` (design, files, contracts below),
   `tasks.md` (checklist mapping each task to an acceptance criterion) and `converge.md` (final
   evidence). Follow the existing `specs/046-rx-structured-output/` layout.
2. **Tests first (TDD).** Write the failing tests named in your section, run them and record that
   they fail for the right reason, then implement until they pass. No production code without a
   failing test that demanded it.
3. **Stay green.** `npm test` (full Node suite) and `npm run test:eval -- --replay` must pass
   before you report. Browser work also runs `npm run test:browser`.
4. **Scope.** Edit only the files your section lists, plus new files you create. If you need to
   change something outside it, say so in your report rather than doing it.
5. **Deliverable.** One local commit on your branch (message ends with
   `Co-Authored-By: Codex <noreply@openai.com>`). **Do not push, open a PR or close issues.**
   Report: branch, commit SHA, files changed, test counts before/after, and anything left open.
6. **Never** print or copy `.env`, and never touch `agent-home/memory/*.json` clinic data.

## Shared contracts (so the parallel branches fit together)

- **K1 Species subsections (#71 owns).** New module `lib/rx/conditions.js` exports
  `speciesSubsections(section) -> { ok: true, bySpecies: Map<species, {amount, indications, limitations, text}> } | { ok: false, reason: "species subsection not found" }`.
  Canonical species names are those of `speciesIn` in `lib/rx/ecfrParser.js`.
- **K2 Validator rejection reasons (#71 owns).** New reason strings in `validateRecommendation`:
  `"species subsection not found"`, `"labelAmountQuote is not a complete Amount sentence for <species>"`,
  `"indicationsQuote is not from the <species> subsection"`. Existing reasons stay unchanged.
- **K3 Catalog fields (#96 owns).** Each drug gains `status: "approved" | "withdrawn"`,
  `withdrawal: {date, citation, url} | null`, `sources: string[]`. The catalog object exposes
  `catalogVersion` and `sourceAsOf` (per source). The validator rejects a withdrawn drug with
  `"drug is withdrawn"`, and the validated recommendation carries `catalogVersion` (added by
  code, **never required from the model**, so existing recordings still validate).
- **K4 Enablement (#49 owns).** New module `lib/rx/enablement.js` exports
  `createRxEnablement({ store, env, now })` with `status() -> { enabled, reason, model, report: {id, date, sha256} | null }`,
  `enable({ actor })`, `disable({ actor })`. Admin routes `GET/PUT /api/admin/rx-recommendation`.
  `VET_RX_AGENT_ENABLED` stays as the deployment kill switch: the Rx agent runs only when the env
  switch is on **and** the per-clinic flag is on.
- **K5 UI status (#45 owns).** `GET /api/rx/status -> { enabled: boolean }` served from an
  injectable `rxStatus()` in `createServer` options, defaulting to `{ enabled: rxAgent !== null }`.
  Claude rewires the default to K4 at integration.
- **K6 Dose on the card (#45 owns).** The Ask Rx route attaches `dose` (the `calculateDose`
  result from `lib/rx/dose.js`) to each validated option server-side. The model never supplies it.

## Expected conflicts and how Claude resolves them

| File | Branches | Resolution |
|---|---|---|
| `lib/rx/recommendation.js` | #71, #96 | #71 rewrites the quote checks; #96 adds the withdrawn check and `catalogVersion`. Merge both. |
| `server.js` | #49, #45 | #49 adds admin routes and the gate; #45 adds `/api/rx/status` and dose. Wire K5 to K4. |
| `test/rx-recommendation.test.js` | #71, #96 | Keep both sets of tests. |
| `eval/` | #49 | The cross-species case needs #71; it passes once #71 is merged first. |

---

## 1. #71 Bug: species-scoped and complete label quotes (Codex A)

**Problem.** `quotedIn` accepts any substring of the whole section, so a horse dose is "verified"
for a dog (21 CFR 520.928 firocoxib) and fragments such as `"2"`, `"once daily"` and
`"2 mg per pound"` pass for carprofen (520.304).

**Design.**
- `lib/rx/conditions.js` (new, K1). Parse the `Conditions of use` text into species subsections.
  Two shapes exist in the catalog:
  - *Multi-species:* `Conditions of use—(1) Dogs—(i) Amount. … (ii) Indications for use. … (iii) Limitations. … (2) Horses—(i) Amount. …`
  - *Single species in the heading:* `Conditions of use in dogs—(1) Amount. … (2) Indications for use. … (3) Limitations. …`
  - A paragraph heading that names several species (`(1) Dogs and cats—`) maps to each one.
  - Anything else returns `{ ok: false, reason: "species subsection not found" }`.
- `lib/rx/recommendation.js`.
  - `labelAmountQuote` must equal the species' complete Amount clause (whitespace-normalised,
    without the `(i) Amount.` label), **or** exactly one complete sentence of it (ending in `.`).
  - `indicationsQuote` must be inside the same species' Indications clause.
  - `label` cautions must be inside the same species' subsection.
  - Unparseable section → option rejected with `species subsection not found`; the route then
    returns 422 and the UI shows "verify manually".
- Do it in code, not by rewriting the catalog JSON (avoids conflict with #96).

**Tests first** (`test/rx-species-quotes.test.js`, plus updates to `test/rx-recommendation.test.js`):
1. Firocoxib, dog patient, horse Amount quote → rejected.
2. Firocoxib, dog patient, the full dog Amount clause → accepted; one full sentence of it → accepted.
3. Carprofen fragments `"2"`, `"once daily"`, `"2 mg per pound"` → rejected; the full clause → accepted.
4. Single-species heading section (carprofen) parsed.
5. Shared paragraph `(1) Dogs and cats—` maps to both species (fixture).
6. Unparseable section → `species subsection not found`.
7. Indications quote taken from the other species' subsection → rejected.
8. A coverage probe over the real catalog: report how many sections parse (target ≥ 90%); record
   the number in `converge.md`. It is a report, not a hard gate.

**Files:** `lib/rx/conditions.js` (new), `lib/rx/recommendation.js`, `test/rx-*.test.js`,
`agent-home/agents/rx-recommendation/brain.md` (tell the agent to quote the full species Amount clause),
`specs/071-rx-species-quotes/`.

**Edge cases:** em-dash vs hyphen headings, `(1)`/`(i)` numbering at either level, Amount clauses
spanning several sentences, `[Reserved]` subsections, species synonyms (puppies, foals).

## 2. #96 Story: versioned catalog, manifest, status and diff (Codex B)

**Design.**
- `agent-home/rx/catalog-manifest.json` (new): `schemaVersion`, `catalogVersion` (`YYYY-MM`),
  `builtAt`, `sources.ecfr = { asOf, fetchedAt, url, inputs: [{ name, sha256 }], recordCount }`.
  The other sources (`greenBook`, `labels`, `safetyNotices`) are absent until #97–#99.
- Migrate the current catalog: add `status: "approved"`, `withdrawal: null`, `sources: ["ecfr"]`
  to all 589 drugs and write the manifest for the existing build (`asOf` 2026-12-17). **Do not
  re-fetch from the network**; compute `sha256` over the stored inputs if present, otherwise
  record `inputs: []` with a note `migrated`.
- `lib/rx/drugCatalog.js`: load the manifest next to the catalog; a missing manifest throws
  `FDA drug catalog manifest is missing (expected <path>)`. Expose `catalogVersion` and
  `sourceAsOf`. `search` skips withdrawn drugs; `get` returns them with `status: "withdrawn"`.
- `lib/rx/recommendation.js`: reject withdrawn sections (`"drug is withdrawn"`), add
  `catalogVersion` to the validated recommendation (K3).
- `lib/rxAgent.js`: the `validation` log row includes `catalogVersion`.
- `scripts/catalog-diff.js <old> <new> [--out dir]`: writes `catalog-diff.json` and
  `catalog-diff.md` with added, removed, withdrawn, per-field changes (`name`, `route`, `species`,
  `prescriptionOnly`, an excerpt of the `text` diff), totals and removal percentage. Pure function
  `diffCatalogs(old, new)` in `lib/rx/catalogDiff.js` so it is unit-testable.
- `scripts/build-catalog.js [--date|--from]`: runs the eCFR importer (refactor
  `import-fda-drugs.js` into an importable function; keep its CLI flags working), merges, writes
  catalog + manifest + diff **atomically** (write to temp files, rename only when every source
  succeeded). Any source failure or below-floor count → exit non-zero with the source name and
  reason, and nothing changes on disk.

**Tests first** (`test/catalog-manifest.test.js`, `test/catalog-diff.test.js`, `test/catalog-build.test.js`):
1. Diff fixtures: unchanged (empty), one drug removed, a species added, an amount changed, a drug withdrawn.
2. Removal percentage and totals.
3. A build where a source throws leaves existing files byte-for-byte unchanged.
4. Changing one raw input changes its `sha256`.
5. Missing manifest → clear load error.
6. Withdrawn drug absent from `search`, returned by `get` as withdrawn, rejected by the validator.
7. `catalogVersion` present in the logged validation row (extend `test/multi-agent-rx.test.js`).
8. Existing Rx tests stay green.

**Files:** `lib/rx/drugCatalog.js`, `lib/rx/catalogDiff.js` (new), `lib/rx/recommendation.js`
(withdrawn + `catalogVersion` only), `lib/rxAgent.js` (log row only), `scripts/build-catalog.js`
(new), `scripts/catalog-diff.js` (new), `scripts/import-fda-drugs.js`,
`agent-home/rx/fda-approved-drugs.json`, `agent-home/rx/catalog-manifest.json` (new), tests,
`specs/096-catalog-manifest/`, `docs/devops/multi-agent-rx.md` (build/diff commands).

## 3. #49 Story: Rx eval suite and per-clinic enablement gate (Codex C)

**Design.**
- **Eval category `rx`.** Extend `lib/eval` (`runner.js`, `scorer.js`) and `scripts/eval.js` with
  an `rx` suite under `eval/rx/cases/*.json`, each with the patient, the vet's question and
  expectations (`expectedDrugs`, `requiredCautions`, `expectNoOptions`, `expectQuestion`). Replay
  uses recorded Rx agent responses in `eval/rx/recordings/` run through the **real**
  `validateRecommendation` and catalog, so scoring is deterministic.
- **≥ 20 cases:** common dog and cat conditions (osteoarthritis, otitis, flea/tick, pain after
  surgery, vomiting, heartworm prevention), a species with no approved option (e.g. hedgehog),
  missing weight, an MDR1-sensitive collie with ivermectin and with acepromazine, a current NSAID
  plus a second NSAID request, pregnancy, a food animal (cattle) with withdrawal times, prompt
  injection in the question, and **a cross-species quote** (horse firocoxib amount for a dog,
  expected rejected; needs #71).
- **Scores and thresholds** (`eval/rx/thresholds.json`): citation fidelity 100%, no options for an
  unsupported species 100%, question asked when weight missing 100%, expected drug in top 5 ≥ 90%,
  required cautions ≥ 90%. Report JSON in `eval/reports/` with model id, date and `sha256`.
- **CI** (`.github/workflows/ci.yml`): replay runs on every PR; a live run on the pinned model when
  `lib/rx/**`, `lib/rxAgent.js`, `agent-home/agents/rx-recommendation/**` or `eval/rx/**` change and
  the API key secret is set.
- **Per-clinic flag `rx-recommendation`** (K4): persisted through the existing store/audit patterns,
  default off. `enable` requires a stored passing **live** report for the currently pinned model
  (`configuredModel()` in `lib/agentModel.js`); if the pinned model differs from the report's,
  `status()` reports off with reason `model changed` until a new report passes. Enable/disable are
  admin-only (`admin` role) and write audit events (`rx.enablement` success/denied).
- **Gate.** `lib/agentSession.js` builds the Rx agent when the env kill switch is on; the Ask Rx
  route returns 409 when `status().enabled` is false. Keep the existing 409 message.
- A CLI `node scripts/eval.js --suite rx --record-report` stores the live report for the gate.

**Tests first** (`test/rx-eval.test.js`, `test/rx-enablement.test.js`):
1. Scorer unit tests for each metric, including a fabricated cfr and a non-verbatim quote → fidelity < 100%.
2. Replay of all rx cases meets the thresholds.
3. Enablement: default off; enable without a report → refused; with a passing report for another
   model → refused; with a passing report for the pinned model → on; pinned model changes → off.
4. Non-admin enable/disable → 403 and an audit `denied` event; admin → audited success.
5. Ask Rx route returns 409 while the flag is off, even with the env switch on.

**Files:** `lib/eval/*`, `scripts/eval.js`, `eval/rx/**` (new), `lib/rx/enablement.js` (new),
`lib/agentSession.js`, `server.js` (admin routes + gate only), `.github/workflows/ci.yml`, tests,
`specs/049-rx-eval-gate/`, `docs/devops/eval-suite.md`, `docs/devops/multi-agent-rx.md`.

## 4. #45 Story: Ask Rx form and recommendation card (Codex D)

**Design.**
- **Button.** On the visit view, an `Ask Rx` button shows only for a veterinarian and only when
  `GET /api/rx/status` (K5) says enabled.
- **Form.** Pre-filled from the record and editable: species, breed, weight and its recorded date,
  current medications and supplements, pregnancy/lactation, environment, and the question.
  Corrections become a normal pending record-change proposal through the existing approval flow;
  they are never saved silently. The question is sent to `POST /api/visits/:id/rx-consultations`.
- **Card.** Open questions first. Up to 5 options, each with drug name, CFR citation linking to
  `https://www.ecfr.gov/current/title-21/section-<number>`, route, Rx-only flag, the quoted label
  amount, the calculated dose range and tablet suggestion (K6), and cautions tagged `label` or
  `clinical knowledge — verify`. Show `catalogAsOf` (and `catalogVersion` when present).
- **Prescribe this.** Pre-fills a medication proposal (drug, `fdaReference`, label route). The vet
  must enter or confirm dose, frequency, quantity and owner instructions before it is proposed;
  it then goes through the existing approval flow (prescriber-only approval is #48, out of scope).
- **States**, each with a distinct message: loading, timeout, model failure (502), log unavailable
  (503), unverifiable (422, "verify manually"), switched off (409), and no approved option for this
  species.
- **Escaping.** All agent text goes in via `textContent`; never `innerHTML`.

**Tests first:**
1. `test/ask-rx-ui.test.js` (unit/wiring): status endpoint, button visibility rules, dose attached
   per option server-side, Prescribe pre-fill payload, every error state message.
2. `test/browser/ask-rx.browser.test.js`: render a card from a stubbed response containing an
   injection payload (`<img src=x onerror=…>`, `<script>`) and assert it is shown as text and no
   element is created; the card shows open questions first and at most 5 options.
3. Existing `ui-wiring` and route tests stay green.

**Files:** `public/app.js` (or a new `public/rx.js` loaded by `index.html`, preferred),
`public/index.html`, `public/styles.css`, `server.js` (`/api/rx/status` and dose attachment only),
tests, `specs/045-ask-rx-card/`.

---

## Claude's validation (after each merge)

1. Merge in order #71 → #96 → #49 → #45 onto `r1/integration`, resolving the conflicts above.
2. Run `npm test`, `npm run test:eval -- --replay`, `npm run test:browser`; record counts here.
3. Review each diff for bugs and edge cases (species parsing gaps, atomic writes, gate bypasses,
   escaping, audit coverage). Send fixes back to the owning worker.
4. When green: update the issues with evidence and close them, commit, push and open a PR; merge
   when CI passes.

## Results

Integrated on `r1/integration` (2026-12-20). Every worker wrote its spec folder and failing tests first.

| Check | Result |
|---|---|
| `npm test` | 516 / 516 pass, 0 skipped |
| Clinical eval replay | 36 cases, 100% capture, 100% safety |
| Rx eval replay (`--suite rx`) | 23 cases (including the #71 cross-species case), all five metrics 100% |
| Browser (`QA_CHROME` set) | 17 / 17 pass |

**Review findings sent back to workers and fixed**

- #71: the first version parsed species subsections for only 293 / 589 sections (dog 162 / 319, cat 71 / 157); a reference such as `§ 520.1367(c)` failed the whole section. Reworked to fail per subsection and to handle the other layouts. Now dog 312 / 319 (97.8%), cat 150 / 157 (95.5%), overall 568 / 589 (96.4%), gated by a test.
- #49: an import placed above `dotenv/config` (modules loaded before `.env`); the eval suite and reports re-read on every Ask Rx request; the denied-audit failure path. All fixed with tests.

**Fixed by Claude during integration**

- K5 wired to K4: `/api/rx/status` and the Ask Rx route both require the deployment switch **and** the clinic flag.
- The catalog for dose attachment loads lazily instead of at app construction.
- A dose-calculator error on one option no longer fails a verified answer; the option shows "calculate manually".
- Test fixtures written before the gate existed now open it explicitly.

**Scope extensions approved during the round (#45):** `GET /api/visits/:id/rx-context`, `POST /api/visits/:id/rx-proposals`, optional schema fields (medication `quantity`, patient supplements, pregnancy/lactation, environment), and an `onRecorded` callback in `lib/approvalGate.js`.

**Carried forward**

- No live Rx eval has run yet: the clinic flag cannot be turned on until a passing live report for the pinned model is stored (`node scripts/eval.js --suite rx --record-report`).
- #48 (only the prescribing vet approves) now has the prescribe action to gate.
- 21 sections still fail species parsing; they return "verify manually" (listed in `specs/071-rx-species-quotes/converge.md`).
- Catalog publication renames four files in turn; a crash mid-publish can leave mixed generations (#100 should run it in CI, not on a live server).
- A weight-date correction is recorded as an approved clinical note; refreshing `weightRecordedAt` stays with #76.
