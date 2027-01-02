# Clarifications for #304

- Check the actual arguments of each retry directive. A `http_503` value in another statement cannot satisfy the policy. Each tries statement takes one decimal integer whose value is 2 or 3.
- Preserve source lines when writing the base, including real comments and CRLF. Use the parsed text for checks and report an unterminated quoted string as a render error.
- Keep the managed pool replacement and #286 refusals. Preserve the `replicas-proxy-start: <file>: <reason>` diagnostic and publish the output only after validation.
