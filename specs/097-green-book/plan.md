# Implementation plan

Create lib/rx/greenBook.js for strict RFC4180-style CSV parsing, sponsor-code XML
parsing and deterministic reconciliation. CSV only: no dependency-free XLSX
reader exists in this repository. Exact expected header map is provisional and
must be checked against an actual edition before enabling production imports.
Require an explicit source as-of date; never infer an edition date from fetch time.

Create scripts/importers/green-book.js for local bytes or explicit public HTTPS
FDA URLs, with injected fetch for tests, exact input hashing and the 80% floor.
Integrate before staging in build-catalog.js; retain existing atomic publication
and rollback. Read the preceding manifest for the floor and preceding crossCheck
for historical unmatched identities. Read 510.600 from part510.xml in local
source builds (or a dedicated flag), fetch the eCFR section in live builds.
Record its hash separately from Green Book bytes.

Add K1 fields to the build diff and Markdown, without claiming a disabled source
was checked. Expose application arrays through drugCatalog.js, update only the
authorized tool description and brain note. Add empty application arrays to the
bundled catalog and disabled Green Book manifest metadata without fabricating
source dates or rewriting the catalog from synthetic FDA data.

Authorized follow-up: scripts/import-fda-drugs.js returns actual skipped-section
counts from raw bytes it already loaded; a new ecfrCoverage.js observes omissions
without changing parse behavior. Provisional threshold 0: the historical baseline
is unknown (no retained XML, pinned API returns HTTP 406). Reused catalog builds
report status unknown. Enabled importer status is ok, per the #101 gate contract.
The coordinator also authorized two commented env entries in .env.example;
the env documentation test now recognizes commented assignments. Disabled-source
manifest assertions forbid inventing dates and hashes. No recordings changed.

Checklist/analyze: tests at all three levels; no fuzzy matching; explicit CFR
must not fall back on a different sponsor if the cited section is absent; old
unmatched rows retained; both directions of conflict; no source work after
staging; no network in tests; no edits to other round-3 features.
