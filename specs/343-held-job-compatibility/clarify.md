# speckit.clarify

- AC1 uses the deployment-gate option from the issue. The gate uses the authority's existing PostgreSQL #342 activation status. Activation closes the incompatible logins, drains their sessions and raises the reader floor. SQLite keeps the existing single-authority switch behavior.
- AC2 applies to work eligible after Pause and On. An authenticated Off intentionally cancels open waiting work under #261. Test the Off ordering with its own visit and assert that a later On never revives that explicit cancellation.
- AC3 pins the unmodified legacy revision used by #342 at `87026260be40c646cbefa0ab0714e3fc517d3035`. The released reader-capable bridge's claim logic already recognizes held rows. Its rollback remains supported after activation.
- AC5 separates an expired reservation from the eligible held job in the test. A legitimately expired running attempt has an audit debt under #257, while a held job that never ran has one successful attempt after resume.
