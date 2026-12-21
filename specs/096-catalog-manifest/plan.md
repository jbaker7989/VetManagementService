# Implementation plan

Follow round-1 section 2 and K1–K6. Only K3 changes here: status and provenance, withdrawn rejection and code-derived catalogVersion. Species quote logic, enablement and UI remain with their owners.

Refactor the importer to return catalog and raw-input provenance without side effects; its CLI delegates to the build orchestrator. Collect every source and validate floors before staging catalog, manifest and JSON/Markdown diff. Rename after all staging succeeds and roll back on publication errors. Report source-qualified errors. Preserve CLI --date, --from and --as-of.

Disk catalogs require an adjacent manifest. In-memory fixtures may supply a manifest explicitly or derive eCFR version/date from their asOf. Hash the actual raw bytes, never the serialized catalog. Diff by CFR with bounded changed text excerpts and field deltas. Migrate existing 589 records without fetching inputs.

Owned files: lib/rx/drugCatalog.js, lib/rx/catalogDiff.js, lib/rx/recommendation.js (K3 only), lib/rxAgent.js (log only), importer/build/diff scripts, catalog/manifest, tests, this specification, docs/devops/multi-agent-rx.md.

Clarify: no open product questions; migrated input provenance explicitly unknown. Checklist/analyze: each acceptance criterion maps to tasks below, existing model recordings never need catalogVersion. Multi-file publication uses staged renames with rollback, not a filesystem-wide transaction.
