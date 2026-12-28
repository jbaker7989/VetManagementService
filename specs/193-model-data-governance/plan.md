# Implementation plan

- Record the agent, context, prompt sources, and tool result fields in a frozen inventory. Check the Markdown table against the inventory and check outbound tool fields against a closed projection.
- Guard structured fields already known to stay local. Test specialist data projections and the real HTTP chat and Ask Rx routes with recording sessions. Apply the owner’s decision before changing disclosure rules for names, prices, contact details in staff text, or other sensitive values embedded in prose.
- Require explicit no-training and minimum-retention confirmations for production when a model is configured. Production without configured models already disables provider calls. Use the same check for an ordered failover list and a single pin.
- Document provider controls and prepare the clinic note with deployment facts marked for owner confirmation.
