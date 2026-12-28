# Tasks

- [x] Record acceptance criteria and trace all model-input paths.
- [ ] AC1 unit. Check the inventory’s registered contexts, tool names, immutability and correspondence to the document.
- [ ] AC1 integration. Record real chat, intake and Rx tools and specialist prompts. Assert approved fields and absent canaries for structured local-only data.
- [ ] AC1 end-to-end. Exercise HTTP chat and Ask Rx through real routes, record prompts and tool results, and assert that local-only canaries never reach the session.
- [ ] AC2 unit and end-to-end. Check production pins, failover, and false or missing confirmations. Verify refusal through `node server.js` before binding or accessing the datastore.
- [ ] AC3 unit and integration. Verify the clinic notice includes the provider, region, and terms and marks every deployment fact needing confirmation. Align the notice’s scope with the inventory and operator settings.
- [ ] Close structured field leaks and document the pending AC1 owner decision.
- [ ] Record red, green and targeted regression evidence, the audit gate, and the diff check. Record digest inputs separately.
