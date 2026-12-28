# Tasks

- [x] Record acceptance criteria and trace all model-input paths.
- [x] AC1 unit. Check the inventory’s registered contexts, tool names, immutability and correspondence to the document.
- [x] AC1 integration. Record real chat, intake and Rx tools and specialist prompts. Assert inventoried fields and absent canaries for structured local-only data.
- [x] AC1 end-to-end. Exercise HTTP chat and Ask Rx through real routes, record prompts and tool results, and assert that local-only canaries never reach the session.
- [x] AC2 unit and end-to-end. Check production pins, failover, and false or missing confirmations. Verify refusal through `node server.js` before binding or accessing the datastore.
- [x] AC3 documentation. Check the note has every required deployment field and the inventory names both operating-mode controls.
- [x] Close structured field leaks and document the pending AC1 owner decision.
- [ ] Apply the owner’s AC1 decisions and verify the data paths they affect.
- [ ] Confirm the clinic-specific AC3 values.
- [x] Record red, green and targeted regression evidence, the audit gate, and the diff check. Record digest inputs separately.
