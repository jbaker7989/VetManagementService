# Spec: #286 Replica proxy retry settings depend on exact-whitespace awk rewriting

**Issue:** [#286](https://github.com/jbaker7989/VetManagementService/issues/286) (P2, 2 points). **Round:** 23. **Base:** `r23/plan` (`a8b3a3e`). **Branch:** `r23/286-proxy-retry-include`.

## Problem
`deploy/replicas-proxy-start.sh` builds the managed replica stack's nginx config from the HA-04 file `deploy/replicas-proxy.conf` with `awk`. Two rules match exact lines, eight-space indentation included, to change `proxy_next_upstream error timeout;` to `... http_503;` and `proxy_next_upstream_tries 2;` to `3;`. A third rule replaces the `upstream vet_replicas {` block with the managed pool include, anchored at column 0. If the base file is reformatted, the rules match nothing and the script still exits 0. nginx starts, but a draining replica's 503 then reaches staff instead of being retried on its peer.

## Proven reproduction (`evidence/reproduction.log`, `evidence/reproduce.sh`)
The script's own awk program, run in `nginx:stable-alpine` on `r23/plan`:

| Base config | Render exit | Effective `proxy_next_upstream` / `_tries` | Pool include | `nginx -t` |
| --- | ---: | --- | ---: | --- |
| shipped | 0 | `error timeout http_503` / `3` | 1 | ok |
| tabs | 0 | `error timeout` / `2` | 1 | **ok (silently wrong)** |
| two-space indent | 0 | `error timeout` / `2` | 1 | **ok (silently wrong)** |
| CRLF line endings | 0 | `error timeout` / `2` | 1 | **ok (silently wrong)** |
| indented `upstream` line | 0 | `error timeout http_503` / `3` | **0** | fails here only because `app1` is unresolvable outside Compose; in the Compose network the static pool would load and drains would stop withdrawing replicas |

The claimed mechanism reproduces as reported. The pool rewrite has the same whitespace dependence.

## Acceptance criteria (verbatim)
- **AC1.** The managed settings are supplied as their own include or template rather than by editing another file's text. Otherwise the start script fails, with a clear message, when it hasn't applied each expected substitution exactly once.
- **AC2.** A test renders the managed config and asserts the effective `proxy_next_upstream` and `proxy_next_upstream_tries` values, plus the absence of `non_idempotent`.
- **AC3.** A second test reformats the base config's whitespace and shows that the result is still correct, or that the script fails loudly.

## Constraints
- #180's rule stays: no `non_idempotent`, so a POST that reached a replica is never sent to another one.
- HA-04's own retry policy (`error timeout`, 2 tries) is unchanged; only the managed stack (#181) adds `http_503` and 3 tries.
- No behaviour-digest input changes.
