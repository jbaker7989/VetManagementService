# Plan: #286

## Files
| File | Change |
| --- | --- |
| `deploy/replicas-retry.conf` (new) | HA-04 retry policy: `proxy_next_upstream error timeout;`, `proxy_next_upstream_tries 2;`. |
| `deploy/replicas-retry-managed.conf` (new) | Managed stack (#181) retry policy: `proxy_next_upstream error timeout http_503;`, `proxy_next_upstream_tries 3;`. |
| `deploy/replicas-proxy.conf` | `location /` replaces the two directives with `include /etc/nginx/vet/replicas-retry.conf;`. The comment says where the policy lives. |
| `deploy/replicas-control.conf` | `/routed/readyz` includes the same file instead of its own copy. |
| `docker-compose.replicas.yml` | The proxy mounts `deploy/replicas-retry-managed.conf` at `/etc/nginx/vet/replicas-retry.conf`. |
| `deploy/replicas-proxy-start.sh` | No retry rewriting. A `render <base> <out> <retry>` mode, used by the default start, renders the pool include in a whitespace-, CRLF- and comment-tolerant way, validates the base and the retry file, and fails with a `replicas-proxy-start:` message. It writes `default.conf` only on success. |
| `test/helpers/nginxHostRoute.js` | `startReplicaProxy` also mounts the HA-04 retry file. |
| `test/helpers/replicaProxyRender.js` (new) | Runs the render, inlines includes, reformats whitespace, and reads directives. |
| `docs/devops/production-runbook.md`, `docs/devops/chat-transcripts.md` | One sentence each on where the retry policy lives. |

## Render rules (`deploy/replicas-proxy-start.sh render`)
Each line is matched on its code: trailing `\r` and `#` comments are removed for matching only, and the line is printed unchanged.
- `upstream vet_replicas {` (any indentation) must occur exactly once and be closed by a `}` line. Its block is replaced by `include /var/lib/vet-routing/active.conf;`.
- `include /etc/nginx/vet/replicas-retry.conf;` must occur exactly once.
- No `proxy_next_upstream` or `proxy_next_upstream_tries` directive is allowed in the base.
- `non_idempotent` is allowed in neither file.
- The retry file must have exactly one `proxy_next_upstream` directive, which includes `http_503`, and exactly one `proxy_next_upstream_tries`.

A failure prints `replicas-proxy-start: <file>: <reason>` lines to stderr and exits 1. With `set -e`, the container stops before nginx starts, and Compose shows the message in `docker compose logs proxy`.

## Tests (constitution III)
- **Unit** `test/ha05-proxy-retry-include-unit.test.js`: render the shipped base with the managed retry file (AC2); the include wiring (AC1); each refusal and its message (AC1).
- **Integration** `test/ha05-proxy-retry-include-integration.test.js`: reformatted bases (tabs, two spaces, blank lines, CRLF, trailing blanks, commented decoys) still render correctly; an unsupported block shape fails loudly (AC3).
- **End-to-end** `test/ha05-proxy-retry-include-e2e.test.js` (Docker): the real Compose proxy service, with its real entrypoint and mounts. `nginx -T` shows the effective managed values for the shipped base and for a reformatted (tabs and CRLF) base. A base without the include stops the container with the message (AC1–AC3).
- **Regression:** the existing #181 Docker test `test/docker/ha05-rolling-deploy.docker.test.js` (drain, roll and rollback under TLS traffic with zero failures), run alone. Also the HA-04 nginx tests, which use the shipped file.
