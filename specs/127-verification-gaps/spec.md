# #127 Verification gaps from #14 and #11

Issue: https://github.com/jbaker7989/VetManagementService/issues/127

1. Reject wrong OIDC aud, nonce, iss, expired exp and unmapped sub with 401 and no staff session. Demonstrate each regression assertion can fail.
2. MCP tool arguments actor, clinicId and initiator cannot change persisted audit identity.
3. Document HTTP proposal URL, bearer token and propose client scope. Scoped HTTP MCP startup verifies the token-backed integration ID against its configured identity, with value-free failure before workflow creation.
4. Ask Rx administrator denial uses the nonthrowing HTTP audit boundary and stays 403 on append failure.
5. GET and HEAD on both readiness aliases reject null, missing-id and non-object rows in both collections, including legacy pre-cutover input, and recover after in-place SQLite UPDATE repair.
6. Post-repair readiness assertions retry for at most five seconds without changing production readiness behavior.
7. Readiness and operator docs identify SQLite records as the post-cutover repair target; JSON files are compatibility copies.
