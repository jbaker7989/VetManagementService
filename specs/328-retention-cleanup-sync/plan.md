# Implementation plan

1. Inject failures at the filesystem boundary around the real rename, removal and parent sync. Run the new unit, SQLite integration and CLI tests before touching production code.
2. Route attempt cleanup through a shared removal and parent sync for published copies. Keep cleanup metadata closed and preserve the original import error.
3. Render the fixed cleanup warning at the CLI boundary, including JSON mode, and document the restart procedure.
4. Verify the focused suite and adjacent legacy import, retention and history suites. Audit transaction ownership, retry behavior and diff scope before opening the PR.
