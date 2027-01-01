# Clarify #317

- **AC1** Use the issue's `mustMention` option. The staff guidance directs private data entry to the proposal card, in line with the local-field policy. Require the relevant `upsert_*` call to rule out a reply-only pass.
- **AC1** Propose a new patient with name and species and update the reason for an existing visit. The scripted reviewer supplies neither missing field. SQLite represents both unset fields as `null` in the resulting records.
- **AC2** Check in hand-written reference transcripts for deterministic replay. Generate and record live evidence only after explicit authorization. A recorded live report must cover the complete suite with the pinned model and default thresholds.
