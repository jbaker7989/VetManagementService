# Implementation plan · #221

Follow the [round plan](../../docs/plans/story-remediation-rounds-23-24.md). PostgreSQL is the production authority and SQLite is the development/test authority. Review the authority ports and migrations, HA ADR, production runbook, deploy Compose config, archive policy and model-provider inventory before choosing a backend.

1. Compare database bytes and S3-compatible storage against the same transaction, clinic isolation, deployment, backup, archive and restore requirements. Explain the operational cost of each.
2. Put a machine-readable decision contract in the ADR. Document deployment-sensitive choices as comments in `.env.example` and check existing Compose storage selection. The comments are a reference for later stories.
3. Write and run three separate tests before publishing the contract and its checker. Use the standard npm script entry point for the end-to-end test.
4. Record quantitative assumptions and the clinic-owner approval required before processing real photos. Record the transfer estimate as a lower bound and distinguish operational backup readiness from the policy decision.
5. Run focused policy tests, adjacent documentation and production storage checks, and the diff check. Record red and green results, update the progress row, and open a PR for review.

The checker reads repository text only. It requires no credentials, database, image library, or network.
