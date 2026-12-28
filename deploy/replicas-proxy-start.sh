#!/bin/sh
set -eu

# Keep HA-04's TLS, headers, connection settings and affinity policy. The managed stack supplies
# its pool as an include so an operator can withdraw a replica without restarting the TLS listener.
# The retry policy is not rewritten here (#286): replicas-proxy.conf includes
# /etc/nginx/vet/replicas-retry.conf, and Compose mounts replicas-retry-managed.conf at that path.
#
# Usage: replicas-proxy-start.sh                       render the mounted files, then start nginx
#        replicas-proxy-start.sh render BASE OUT RETRY  render and validate only (tests)
#
# The render works on each line's code: a trailing CR and any # comment are ignored for matching,
# and every kept line is printed unchanged, so indentation, blank lines and CRLF endings don't
# matter. It fails, naming the file and writing no OUT, unless BASE has exactly one closed
# `upstream vet_replicas {` block (replaced by the managed pool include), includes the retry file
# exactly once, and sets no retry directive itself, and RETRY has exactly one proxy_next_upstream
# (with http_503) and one proxy_next_upstream_tries. Neither file may name non_idempotent (#180).

RETRY_INCLUDE=/etc/nginx/vet/replicas-retry.conf
RETRY_PATTERN='/etc/nginx/vet/replicas-retry[.]conf'
POOL_INCLUDE=/var/lib/vet-routing/active.conf

render() {
    base=$1 out=$2 retry=$3
    if [ ! -r "$retry" ]; then
        printf 'replicas-proxy-start: %s: retry policy file is missing or unreadable\n' "$retry" >&2
        return 1
    fi
    awk -v file="$retry" '
      function fail(message) { print "replicas-proxy-start: " file ": " message > "/dev/stderr"; failed = 1 }
      {
        code = $0
        if (code ~ /\r$/) code = substr(code, 1, length(code) - 1)
        if ((hash = index(code, "#")) > 0) code = substr(code, 1, hash - 1)
        if (code ~ /(^|[ \t;{}])proxy_next_upstream[ \t]/) {
          policies++
          if (code !~ /[ \t]http_503([ \t;]|$)/) no503++
        }
        if (code ~ /(^|[ \t;{}])proxy_next_upstream_tries[ \t]/) tries++
        if (code ~ /non_idempotent/) unsafe++
      }
      END {
        if (policies != 1) fail("expected exactly one proxy_next_upstream directive (found " policies + 0 ")")
        else if (no503) fail("proxy_next_upstream must include http_503 so a draining replica'\''s 503 is retried on its peer")
        if (tries != 1) fail("expected exactly one proxy_next_upstream_tries directive (found " tries + 0 ")")
        if (unsafe) fail("must not name non_idempotent: a POST that reached a replica is never resent (#180)")
        exit failed
      }
    ' "$retry"

    next="$out.next.$$"
    if ! awk -v file="$base" -v retry_include="$RETRY_INCLUDE" -v retry_pattern="$RETRY_PATTERN" -v pool_include="$POOL_INCLUDE" '
      function fail(message) { print "replicas-proxy-start: " file ": " message > "/dev/stderr"; failed = 1 }
      {
        code = $0
        if (code ~ /\r$/) code = substr(code, 1, length(code) - 1)
        if ((hash = index(code, "#")) > 0) code = substr(code, 1, hash - 1)
        if (pool) {
          if (code ~ /^[ \t]*[}][ \t]*$/) pool = 0
          next
        }
        if (code ~ /^[ \t]*upstream[ \t]+vet_replicas[ \t]*[{][ \t]*$/) {
          if (++pools == 1) print "include " pool_include ";"
          pool = 1
          next
        }
        if (code ~ ("^[ \t]*include[ \t]+" retry_pattern "[ \t]*;[ \t]*$")) includes++
        if (code ~ /(^|[ \t;{}])proxy_next_upstream(_tries)?[ \t]/) inline++
        if (code ~ /non_idempotent/) unsafe++
        print
      }
      END {
        if (pools != 1) fail("expected the `upstream vet_replicas {` line (the managed pool include'\''s anchor) exactly once (found " pools + 0 ")")
        if (pool) fail("the `upstream vet_replicas {` block is not closed by a `}` line")
        if (includes != 1) fail("expected `include " retry_include ";` exactly once (found " includes + 0 ")")
        if (inline) fail("must not set proxy_next_upstream or proxy_next_upstream_tries; the retry policy comes from " retry_include)
        if (unsafe) fail("must not name non_idempotent: a POST that reached a replica is never resent (#180)")
        exit failed
      }
    ' "$base" > "$next"; then
        rm -f "$next"
        return 1
    fi
    mv "$next" "$out"
}

if [ "${1:-}" = render ]; then
    [ "$#" -eq 4 ] || { printf '%s\n' 'usage: replicas-proxy-start.sh render BASE OUT RETRY' >&2; exit 2; }
    render "$2" "$3" "$4"
    exit
fi

render /etc/nginx/vet/replicas-proxy.conf /etc/nginx/conf.d/default.conf "$RETRY_INCLUDE"

if [ ! -s "$POOL_INCLUDE" ]; then
    sh /etc/nginx/vet/replicas-routing.sh init app1 app2
fi
exec /docker-entrypoint.sh nginx -g 'daemon off;'
