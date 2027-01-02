# Plan for #305

Reuse the #304 scanner to read nginx statements in `deploy/replicas-proxy-start.sh`. Track opening and closing braces and the nearest location at each level. Record static pool proxy directives and direct managed retry includes by location. Reject missing, repeated and misplaced includes with the base filename and location number where applicable. Keep replacing the managed pool and preserve kept lines.

Extend the existing #286 unit, integration and Compose proxy test files. Cover a pair of proxying locations with one include each, a pair with a missing include, and a pair with a duplicate. Exercise nested blocks, URI suffixes, quoted braces, multiline statements and a different upstream. Use `nginx -T` to check the running proxy's locations and the separately mounted control listener.
