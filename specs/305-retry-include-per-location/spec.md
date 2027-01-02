# Spec for #305

The managed proxy renderer counts retry includes across the whole base file. On `r29/plan`, a second location that proxies to `vet_replicas` renders with no retry include of its own. Adding the include to that location makes the render fail. See [the reproduction](evidence/reproduction.log) and [issue #305](https://github.com/jbaker7989/VetManagementService/issues/305).

## Acceptance criteria

- **AC1:** every `location` with `proxy_pass http://vet_replicas` includes the retry file exactly once, and the render fails loudly otherwise.
- **AC2:** tests with two locations, one with a single include and one with two.
