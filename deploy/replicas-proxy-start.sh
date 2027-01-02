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
# The render scans nginx statements, respecting quotes, escapes and comments. It prints kept
# lines unchanged, including CRLF endings. It names the file and writes no OUT unless BASE has one closed
# `upstream vet_replicas {` block (replaced by the managed pool include), includes the retry file
# exactly once, and sets no retry directive itself, and RETRY has exactly one proxy_next_upstream
# (with http_503 and without off) and one proxy_next_upstream_tries (2 or 3).
# Neither file may name non_idempotent (#180).

RETRY_INCLUDE=/etc/nginx/vet/replicas-retry.conf
RETRY_PATTERN='/etc/nginx/vet/replicas-retry[.]conf'
POOL_INCLUDE=/var/lib/vet-routing/active.conf

# Both checks scan the same nginx tokens. Only unquoted delimiters end statements.
scanner='
  function fail(message) { print "replicas-proxy-start: " file ": " message > "/dev/stderr"; failed = 1 }
  function finish_word() {
    if (in_word) words[++argc] = word
    in_word = 0
    word = ""
  }
  function append(ch) {
    in_word = 1
    word = word ch
  }
  function scan(line,    i, ch, code) {
    code = line
    line = line "\n"
    for (i = 1; i <= length(line); i++) {
      ch = substr(line, i, 1)
      if (ch == "\\") {
        ch = substr(line, ++i, 1)
        if (ch == "t") ch = "\t"
        else if (ch == "r") ch = "\r"
        else if (ch == "n") ch = "\n"
        else if (ch != "\\" && ch != "\"" && ch != "\047") ch = "\\" ch
        append(ch)
      } else if (quote != "") {
        if (ch == quote) quote = ""
        else append(ch)
      } else if (!in_word && (ch == "\"" || ch == "\047")) {
        quote = ch
        in_word = 1
      } else if (!in_word && ch == "#") {
        return substr(code, 1, i - 1)
      } else if (ch == ";" || (ch == "{" && substr(line, i - 1, 1) != "$") || (!in_word && ch == "}")) {
        # Braces inside a variable expansion are part of the current word.
        finish_word()
        statement(ch)
        argc = 0
      } else if (ch ~ /[ \t\r\n]/) {
        finish_word()
      } else {
        append(ch)
      }
    }
    return code
  }
'

render() {
    base=$1 out=$2 retry=$3
    if [ ! -r "$retry" ]; then
        printf 'replicas-proxy-start: %s: retry policy file is missing or unreadable\n' "$retry" >&2
        return 1
    fi
    awk -v file="$retry" "$scanner"'
      function statement(end,    i, condition) {
        if (end != ";" || !argc) return
        if (words[1] == "proxy_next_upstream") {
          policies++
          for (i = 2; i <= argc; i++) {
            condition = tolower(words[i])
            if (condition == "off") off = 1
            if (condition == "http_503") has503 = 1
          }
        } else if (words[1] == "proxy_next_upstream_tries") {
          tries++
          if (argc != 2 || words[2] !~ /^0*[23]$/) bad_tries = 1
        }
      }
      {
        code = $0
        if (code ~ /\r$/) code = substr(code, 1, length(code) - 1)
        if (tolower(scan(code)) ~ /non_idempotent/) unsafe = 1
      }
      END {
        if (quote != "") fail("unterminated quoted string")
        if (policies != 1) fail("expected exactly one proxy_next_upstream directive (found " policies + 0 ")")
        if (off) fail("proxy_next_upstream must not include off")
        else if (policies == 1 && !has503) fail("proxy_next_upstream must include http_503 so a draining replica'\''s 503 is retried on its peer")
        if (tries != 1) fail("expected exactly one proxy_next_upstream_tries directive (found " tries + 0 ")")
        else if (bad_tries) fail("proxy_next_upstream_tries must be an integer from 2 to 3")
        if (unsafe) fail("must not name non_idempotent: a POST that reached a replica is never resent (#180)")
        exit failed
      }
    ' "$retry" || return 1

    next="$out.next.$$"
    if ! awk -v file="$base" -v retry_include="$RETRY_INCLUDE" -v retry_pattern="$RETRY_PATTERN" -v pool_include="$POOL_INCLUDE" "$scanner"'
      function statement(end) {
        if (pool) {
          if (end == "{" && !starts_pool) pool++
          if (end == "}") {
            if (--pool == 0 && line !~ /^[ \t]*[}][ \t]*(#.*)?$/)
              fail("the `upstream vet_replicas {` block must close with a `}` line")
          }
          return
        }
        if (argc && words[1] ~ /^proxy_next_upstream(_tries)?$/) inline = 1
      }
      {
        line = $0
        if (line ~ /\r$/) line = substr(line, 1, length(line) - 1)
        starts_pool = !pool && quote == "" && !in_word && !argc && line ~ /^[ \t]*upstream[ \t]+vet_replicas[ \t]*[{][ \t]*(#.*)?$/
        if (starts_pool) {
          if (++pools == 1) print "include " pool_include ";"
          pool = 1
        }
        skip = pool
        code = scan(line)
        if (skip) next
        if (code ~ ("^[ \t]*include[ \t]+" retry_pattern "[ \t]*;[ \t]*$")) includes++
        if (tolower(code) ~ /non_idempotent/) unsafe = 1
        print
      }
      END {
        if (quote != "") fail("unterminated quoted string")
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
