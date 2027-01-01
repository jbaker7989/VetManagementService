# Held jobs during a mixed-version rollout

[Issue #343](https://github.com/jbaker7989/VetManagementService/issues/343) · [Remediation plan](../../docs/plans/bug-remediation-rounds-21-22.md) · [Reader activation #342](../342-hop-rollout/spec.md) · [Switch transaction #261](../261-switch-queue/spec.md)

- **AC1.** PostgreSQL Pause becomes available only after #342 activation fences legacy worker logins and sessions on that authority. A refused Pause leaves the clinic switch, queue and successful switch audit unchanged. A legacy worker cannot take held work after activation.
- **AC2.** Resume restores the same eligible held job and produces exactly one reviewable draft and one successful attempt audit, including across duplicate switches and worker restart.
- **AC3.** Real PostgreSQL runs pinned legacy, pinned bridge and current code against one authority across Pause, Off and Resume.
- **AC4.** Authenticated admin HTTP and the normal worker entry exercise the transition and expose the resulting draft to staff.
- **AC5.** Preserve paged queue work, lease recovery, clinic isolation, #261 transactional switches and #344 atomic publication. An explicit Off still skips waiting jobs according to #261.
