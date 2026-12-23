# #70 Dependency audit gate

AC1: PR/reusable CI runs a Node 24 production dependency audit and fails on new high/critical advisory identities; lower severities are ignored.
AC2: Exceptions require id, package, reason, owner, added, expires and fixing issue. Invalid, expired, future-added or longer-than-60-day exceptions fail. Summaries list accepted exceptions.
AC3: Weekly/manual main audit creates or updates one exact-title issue on failure, including its summary, with no duplicate issues.
AC4: Weekly npm/Actions Dependabot updates group security updates. Owner runbooks require audit alongside test/eval/docker; workers do not change settings.

Clarify: use concrete npm via advisory objects, deduplicated by advisory id/package, not inherited package severity. IDs use GHSA from the public advisory URL. Expiry is exclusive at midnight UTC (the entry is invalid on its expires date). All entries are validated even if no longer present.
