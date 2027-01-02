# Implementation plan

Change `lib/audit.js` to use distinct namespaces for session IDs, source and actor identities, and anonymous calls. Encode the source and actor ID as a tuple, then hash the encoding before storing it so delimiter characters cannot alias pairs and long IDs do not inflate retained key bytes. The per-kind cap still applies. Logs continue through the existing field allowlists and tracker stats expose counts only.

Test the real public diagnostic entry point against a serialized sink and the metrics renderer. In a spawned `node server.js`, preload a test adapter to inject the same diagnostic sequence into the server's audit instance and scrape the actual authenticated metrics endpoint. Use a local SQLite authority and synthetic fixtures.
