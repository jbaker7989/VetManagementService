# Spec for #304

The managed replica proxy renderer mistakes `#` inside quoted text for a comment. It can skip retry directives that follow on the same line. The retry file can also disable retries with `off` or set unlimited tries with `0`. All three cases wrote an output file on `r29/plan`. See [the reproduction](evidence/reproduction.log) and [issue #304](https://github.com/jbaker7989/VetManagementService/issues/304).

## Acceptance criteria

- **AC1:** the render ignores `#` inside single- or double-quoted strings when it strips comments. A unit test with `add_header X "a#b"; proxy_next_upstream error non_idempotent;` fails loudly.
- **AC2:** the start script refuses a retry file whose `proxy_next_upstream` names `off`, or whose `proxy_next_upstream_tries` is not an integer from 2 to 3. Each refusal has a unit test.
