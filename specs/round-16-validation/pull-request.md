## Summary

- Store approved operational tool-call metadata without patient or owner values.
- Recover chat and intake activity after replica loss with fenced session-context leases and a bounded typed handover.
- Replace legacy startup file discovery with an explicit one-time import command and verified retained source bytes.
- Support prescriber-signed prescription voids and amendments with an append-only controlled-substance correction record.
- Expose pool and retry metrics through the normally configured PostgreSQL storage selector.

## Validation

Codex's independently executed baseline and integrated checks, story evidence, findings and remaining work are recorded in `specs/round-16-validation/converge.md` and the per-story evidence directories. The exact pushed revision must pass the PostgreSQL, replay, browser, Docker and archive acceptance suites before these stories are complete.

Issues: #180, #209, #196, #245, #236.
