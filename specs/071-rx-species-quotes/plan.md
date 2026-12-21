# Implementation plan

Add lib/rx/conditions.js with K1 speciesSubsections(section), using speciesIn's
canonical names. Recognize explicit species headings and numbered species
paragraphs; preserve the clause wording and normalize whitespace for matching.
Fail closed for ambiguous/unrecognized structures; never infer from species
words in indications or cautions. Keep the catalog JSON unchanged.

In recommendation.js, require the full Amount or an entire period-terminated
sentence, match indications only inside the patient's Indications clause, and
label cautions only inside that species' subsection. Preserve old rejection
strings for nonverbatim whole-section quotes and introduce K2 reasons for the
new species/completeness checks. If an unparseable section leaves no valid
options, use the existing response-validation retry/failure path to HTTP 422.

Owned files: conditions.js, recommendation.js, test/rx-*.test.js, Rx brain.md,
and this spec directory. Other K3–K6 implementations and UI messaging belong to
the parallel workers. The coordinator expanded scope (message msg_1d2e3846ea4a)
to correct test/multi-agent-rx.test.js: add a numbered Indications paragraph and
a matching quote, preserving the existing consultation logging test.

Clarify: full Amount clauses may span several sentences; individual sentences
must match sentence boundaries, so decimal points cannot create fragments.
Checklist/analyze: map each acceptance criterion to tests, preserve exact words,
reject ambiguity and wrong-species cautions, run full suite and replay, measure
catalog parse coverage without making the 90% target a hard gate.

Review follow-up: replace the global marker scan with paragraph-boundary
tokenization and a paragraph tree. Parse each species scope independently;
retain inline references and distinguish uppercase clause markers from Roman
species markers. Use a unique catalog species only when the Conditions heading
does not name species. Recognize combined clauses and preserve their full text
as both Amount and Indications. Coverage is now gating: dog/cat >=95%, overall
>=85%. Record all remaining failed species and sections grouped by shape.
