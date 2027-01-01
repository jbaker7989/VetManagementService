# speckit.clarify

- AC1 and AC4: Keep the operational photo bytes with the existing transactional authority. Separate the concepts of an application snapshot, a recoverable database backup, and an off-server archive. Existing audit/retained-table archive configuration cannot authorize clinical photo archiving.
- AC2 and AC3: Specify a dedicated one-image binary body, with separate limits on compressed input, decoded input and encoded outputs. Normalize the HEIC primary still on the server. Keep only sanitized derivatives.
- AC4: The owner must approve the applicable visit retention schedule, authorized archive/data region, legal-hold and disposal terms, and the suitability of the stored rendition for the clinic's intended workflow. Missing approval blocks real-photo deployment while engineering can proceed using synthetic fixtures.
- AC5: Only a boolean presence indicator may cross the agent boundary. A separate decision is required for any use of image content by AI.
- AC6: Model volume, sizes and transfer throughput as planning assumptions. Real restore capacity is verified by an operational drill.
