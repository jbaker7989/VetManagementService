# Converge: #286 Replica proxy retry settings depend on exact-whitespace awk rewriting

**Base:** `r23/plan` (`a8b3a3e`). **Branch:** `r23/286-proxy-retry-include`. **Red commit:** `4d4d210`.

## Reproduction (proven on the base)
The start script's own awk program, run in `nginx:stable-alpine` (`evidence/reproduction.log`, `evidence/reproduce.sh`). With the base re-indented with tabs or two spaces, or saved with CRLF endings, the render exits 0. The effective policy stays `proxy_next_upstream error timeout;` / `proxy_next_upstream_tries 2;`, and `nginx -t` passes. An indented `upstream vet_replicas {` line silently skips the managed pool include. The reported mechanism is the defect. The pool rewrite had the same weakness and is fixed too.

## Change
- **The retry policy is its own include (AC1, first branch).**
  - `deploy/replicas-retry.conf` holds HA-04's `error timeout` with 2 tries, unchanged from #180.
  - `deploy/replicas-retry-managed.conf` holds the managed stack's `error timeout http_503` with 3 tries, as in #181.
  - `replicas-proxy.conf` (`location /`) and `replicas-control.conf` (`/routed/readyz`) both `include /etc/nginx/vet/replicas-retry.conf;`.
  - `docker-compose.replicas.yml` mounts the managed file at that path. No retry text is edited anywhere.
- **The start script (AC1, second branch, for the pool rewrite that remains).**
  - `deploy/replicas-proxy-start.sh` matches on each line's code, ignoring a trailing CR and `#` comments, and prints lines unchanged.
  - It replaces exactly one closed `upstream vet_replicas {` block with the pool include.
  - It fails with `replicas-proxy-start: <file>: <reason>` and writes no `default.conf` if any of these holds:
    - the anchor isn't found exactly once, or its block isn't closed;
    - the retry include isn't present exactly once;
    - the base sets `proxy_next_upstream` or `proxy_next_upstream_tries` itself;
    - either file names `non_idempotent`;
    - the retry file lacks exactly one `proxy_next_upstream` with `http_503` and one `proxy_next_upstream_tries`.
  - `render BASE OUT RETRY` runs only the render, for the tests.
- **HA-04 harness.** `test/helpers/nginxHostRoute.js` `startReplicaProxy` also mounts `deploy/replicas-retry.conf` at the include path.
- **Docs.** One sentence in `docs/devops/production-runbook.md` (replica section) and one in `docs/devops/chat-transcripts.md`.
- **#180's rule is kept:** no `non_idempotent` anywhere, and the start script now enforces it.

## AC results
| AC | Unit | Integration | E2E | Result |
| --- | --- | --- | --- | --- |
| AC1 | `unit AC1: the managed retry policy is its own include, mounted by Compose over the HA-04 default`; `unit AC1: the start script refuses ...` (14 cases) | `integration AC1/AC3: a base shape the render cannot vouch for fails loudly ...` | `e2e AC1/AC3: a base without the retry include stops the proxy with the start script's message` | Met |
| AC2 | `unit AC2: the rendered managed config retries a draining replica's 503 three times and never non-idempotent requests` | `integration AC2/AC3: reformatted bases ...` | `e2e AC2: the Compose proxy's effective config ...` (`nginx -T` of the running Compose proxy) | Met |
| AC3 | — | `integration AC2/AC3: reformatted bases ...` (tabs, two spaces, deeper indent, blank lines, CRLF, trailing blanks, tabs+CRLF); `integration AC3: comments that mimic the anchors ...` | `e2e AC3: a tab- and CRLF-reformatted base still runs with the managed retry policy` | Met |

Regression: the #181 Docker test (`test/docker/ha05-rolling-deploy.docker.test.js`) passes alone with 360 verified TLS requests and zero failures. The HA-04 nginx and replica-chat tests and the HA-05 unit and integration tests pass.

## Evidence
- `evidence/red.log`: 1 of 5 pass. Unit and integration can't load because the managed include doesn't exist. E2E AC3 shows `error timeout` instead of `error timeout http_503`. E2E AC1/AC3 shows nginx starting without the include. E2E AC2 on the shipped base passes on the base, as the reproduction predicts.
- `evidence/green.log`: 36/36 (new and touched-module tests, with PostgreSQL 16 and Docker); #181 Docker 1/1; 6/6 under dash with mawk, busybox, and GNU awk.
- `evidence/gates.log`: the commands and counts, a mutation check, the audit gate and `git diff --check`.

## Notes and follow-ups
- Two assertions in my own red unit test were narrowed after red, without weakening intent. "No text substitution" now matches `sub(`, `gsub(` and `sed` as words; the old pattern matched "clo**sed** ". "No retry values in the script" now looks for retry text that the script *prints*, because the validator legitimately names `http_503`.
- Accepted limit: the pool anchor must have `{` on the `upstream` line, and the block must close with a `}` on its own line. Other shapes (brace on the next line, a one-line block) fail loudly and aren't rewritten.
- A `#` inside a quoted nginx string would be treated as the start of a comment, for matching only. The shipped files have none, and output is never altered by it.
- No behaviour-digest input changed.
