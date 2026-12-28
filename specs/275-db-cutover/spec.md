# HA-06a / #275

- **AC1.** The runbook gives the stop, migrate and start order for a changed history, its expected downtime, and how to check `/readyz`.
- **AC2.** It covers rollback when the old image can't serve the new history, either from a restore point or by fixing forward.
- **AC3.** A Docker test runs the procedure and shows the old replicas refused and the new ones ready.
