# Clarifications

- Costs are a replacement list; a costs proposal always shows its computed total, even if unchanged.
- Server-calculation note applies when the preview contains an office line; replacement note applies whenever the input contains one.
- Untyped/mixed input follows billing.isCategorized after stripping supplied office lines.
- Rate is fixed at module load for the lifetime of a process, shared by preview and save.
- Preserve current approval concurrency behavior; this feature does not add optimistic locking.
