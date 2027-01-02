# Clarify #306

- Resolve `agent-home` first so a home reached through a symlink remains valid. A file or agent directory symlink, including a relative one, is allowed when its canonical target is inside that home.
- A direct agent directory link already failed with `unexpected_entry` on the plan base. AC1 makes it `outside_home` when the directory resolves outside and allows an in-home link to a directory. A symlink to a non-directory remains an `unexpected_entry`.
- A dangling or cyclic symlink cannot be resolved and uses `unreadable`. An escaping directory is refused before resolving its definition file.
- Validate and read the opened regular-file descriptor. On Linux with procfs, check its kernel-reported path before reading. On platforms without that interface, opening the canonical path without following its final component where supported narrows the race. A concurrent parent-directory change can still affect the open on those platforms. The round plan accepts that limitation because it requires writes to the host tree during startup.
- Checked the input lists in `lib/eval/clinicalReport.js` and `lib/rx/behavior.js`. Both exclude `lib/agents/registry.js` from the behaviour digests.
