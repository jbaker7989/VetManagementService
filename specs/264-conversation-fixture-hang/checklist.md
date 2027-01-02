# Requirements checklist #264

- [x] CHK1 Each AC maps to at least one test (see the tasks for T3).
- [x] CHK2 Failure output names the fixture, phase, deadline, step and completed phases, and contains no query, cookie or token.
- [x] CHK3 A cancelled phase aborts its in-flight operation (the provider sees the socket close before cleanup).
- [x] CHK4 Cleanup is reverse order and bounded per resource, a stall does not block later releases, and incomplete cleanup is reported.
- [x] CHK5 The servers refuse connections, and the store and profile temporary directories are gone after cleanup.
- [x] CHK6 The real-Chrome success path still passes, with the Chrome arguments, virtual-time budget and 30-second limit unchanged (#262 boundary).
- [x] CHK7 No production file changes, the data is synthetic, there are no provider calls, and staging is untouched.
- [x] CHK8 The red run against unchanged fixture behavior is recorded with its expected assertion failures.
- [x] CHK9 A truncated response fails its phase at once with byte counts, and a silent socket still relies on the phase deadline.
