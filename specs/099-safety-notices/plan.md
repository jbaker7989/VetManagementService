# Implementation plan

Separate pure notice parsing/application from source I/O and build publication.
Use Federal Register metadata plus XML, isolate withdrawal sections in mixed rules,
and retain uncertain records as unmatched review items rather than dropping them.
Local --notices-from fixtures exercise the same parser as live imports.
Live full builds import notices; offline builds require explicit local fixtures.
DEA-only builds preserve existing safety state and provenance.

Spike: see docs/devops/catalog-refresh.md, Safety notices, for exact queries, field
formats, source checks and fixture provenance. No dependencies or new HTTP routes.

Analyze: K1 defaults notices in catalog reads; K2 diff adds version and importer data;
K3 applies only application matches, preserving all unresolved withdrawals for humans.
Existing search and validation already block status withdrawn; test through both.
