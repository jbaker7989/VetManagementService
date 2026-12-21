# #96 CR-01: Versioned FDA catalog

As a catalog maintainer I can reproduce and review a catalog build, and as a veterinarian I receive only approved options with the validated catalog version.

Acceptance criteria (issue #96):
1. The manifest is written on every build. A catalog without a manifest fails to load with a clear error, and the current catalog is migrated in this story.
2. The diff of two fixture catalogs reports exact added, removed, withdrawn and changed sets.
3. A withdrawn drug never appears in search results, and an option citing it is rejected by the #46 validator.
4. catalogVersion appears in the Rx validation row of the A2A log.
5. The existing Rx tests stay green.

Edge cases: missing raw inputs during migration; unchanged catalogs; zero old records; failed later source; below-floor parsing; missing manifest; withdrawn history accessible by CFR; failed output staging. No future source provenance is fabricated.
