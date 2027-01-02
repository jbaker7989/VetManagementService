# Convergence for #304

**Base** `r29/plan` (`1713a47`), **red commit** `bc2e472`.

The plan base wrote the rendered file and exited 0 for a hidden `non_idempotent` after `"a#b"`, `off http_503`, and tries of `0`. The same inputs now fail with the script's file-specific diagnostics. The shared scanner handles quotes, escapes, comments and multiline statements. The retry policy still requires one `proxy_next_upstream` containing `http_503` and one `proxy_next_upstream_tries`.

| AC | Unit result | Integration result | End-to-end result |
| --- | --- | --- | --- |
| AC1 | Single, double and escaped quotes expose subsequent unsafe directives. A real trailing comment is ignored. | CRLF, a multiline quoted hash and an unterminated quote produce the expected outcomes on all three awk implementations. | `nginx -t` passes with the quoted hash. The hidden `non_idempotent` stops the proxy before nginx starts. |
| AC2 | `off`, a quoted flag, unrelated `http_503`, invalid tries and repeated tries are refused. Decimal 2 and 3 pass. | Each required bad retry value is refused and the legal multiline value passes. | `off` and unlimited tries both stop the proxy before nginx starts. |

[Red](evidence/red.log) had 12 passes and 29 failures. [Green](evidence/green.log) had 41 passes, including the original #286 tests and the Docker-backed proxy tests. Each awk ran 13 integration tests successfully. The audit and diff checks passed. See [commands and counts](evidence/gates.log).

The pool anchor and its standalone closing brace retain the #286 shape requirement. #305 addresses per-location policy enforcement separately. No behaviour-digest input changed.
