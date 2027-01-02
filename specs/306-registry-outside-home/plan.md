# Plan for #306

## Implementation

- Share the path containment predicate between instruction validation and the definition loader. Check the real path of each agent directory and each definition against the canonical home.
- Preserve the regular directory and stray entry checks while recognising directory symlinks. Open the resolved definition, check the descriptor's file type and kernel-reported path where available, and read through that descriptor. Close the descriptor on each outcome.
- Add `outside_home` to the closed #279 diagnostic vocabulary. Use `agents/<id>/agent.json` as its sole file path.

## Verification

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | Closed reason and diagnostic, plus path checks before definition open or read | Real links to an outside file, direct agent directory, and parent; internal links and unresolvable links | Copied-tree `node server.js` exits 1 with one reviewed line for an outside file or directory link |
| AC2 | Simulated file link and agent directory link | Real file and directory links | Both link shapes through server startup |
