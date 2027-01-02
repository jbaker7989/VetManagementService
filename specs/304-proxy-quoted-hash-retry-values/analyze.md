# Spec analysis for #304

AC1 addresses comment recognition on both files. Accepted quoted headers and ignored true comments guard against over-rejection. AC2 is independent of formatting and needs assertions on statement arguments, missing and repeated directives, and values beyond the allowed range. Checking one statement at a time also prevents an `http_503` value elsewhere on the line from satisfying the policy. The existing #286 tests cover pool replacement, output cleanup and the managed mounts. No datastore is involved.
