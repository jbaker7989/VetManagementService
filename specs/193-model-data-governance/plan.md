# Implementation plan

- Record the agent, context, prompt sources, and tool result fields in a frozen inventory. Check the Markdown table against the inventory and check outbound tool fields against a closed projection.
- Enforce denied structured fields at model tool boundaries, apply best-effort prose masks before submission and retain owner names only for chat lookup and dated reminders. Test real HTTP routes and specialist prompts with recording sessions.
- Add proposal-card entry for private patient and visit fields and for full bills. Merge local input against the one proposal after validating permissions and before applying the existing approval and version fence. Reuse the editor for text intake. Structured uploads stay deterministic.
- Require explicit no-training and minimum-retention confirmations for production when a model is configured. Production without configured models already disables provider calls. Use the same check for an ordered failover list and a single pin.
- Document provider controls and prepare the clinic note with deployment facts marked for owner confirmation.
