# Plan for #304

Share a POSIX awk scanner between the retry and base checks in `deploy/replicas-proxy-start.sh`. Track token boundaries, quotes and backslash escapes. Validate the retry directives by statement and retain the standalone pool anchor, original rendered text, and conservative `non_idempotent` check. Leave the shipped configurations and mounts in place.

Use the #286 render tests for unit cases and real shell integration. Run the integration file under dash with mawk, BusyBox awk and GNU awk. Extend #286's real Compose proxy tests for startup on a quoted hash and refusal of hidden `non_idempotent` and unsafe retry values. Use synthetic files and the proxy service alone.
