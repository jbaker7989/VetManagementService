# How VetScribe uses a model provider

VetScribe’s chat, text intake, Ask Rx, and optional drafting assistants send pet details, clinical notes, medications, and staff questions when needed for a response or draft. The clinic chat assistant can use an owner’s name to find or tell apart matching patients. A dated reminder may use the owner’s first name. Structured CSV and JSON intake is handled inside VetScribe.

Use the local proposal form for owner phone numbers, email addresses, addresses, staff names and prices. Those fields stay in VetScribe. Before sending free text, VetScribe masks common phone, email and street-address patterns, recognizable prices, and staff names where it can identify them. This is best effort. Keep private details in the local fields even when a note or chat message is available.

| What to know | Clinic deployment |
| --- | --- |
| Provider and any upstream or fallback provider | [owner to confirm: provider] |
| Processing region | [owner to confirm: region] |
| Retention period and any exceptions | [owner to confirm: retention] |
| Link to the applicable provider terms | [owner to confirm: terms] |

Before turning on a model in production, the clinic operator must confirm each provider and route, the processing region, the applicable terms, and the shortest available retention. The operator also confirms that providers exclude clinic data from training. The clinic will fill in the table before publishing this note.
