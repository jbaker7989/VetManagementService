# How VetScribe uses a model provider

VetScribe’s chat, text intake, Ask Rx, and optional drafting assistants send information to the clinic’s model provider to prepare responses and drafts. The information can include a pet’s details, visit notes, treatment and medication history, and what staff type or upload in free-text workflows. Depending on the task, the clinic assistant can also see owner names, staff display names and visit charges. Ask Rx uses clinical information and the veterinarian’s question. Structured CSV and JSON intake is handled inside VetScribe.

VetScribe holds back saved owner phone numbers, email addresses and street addresses from the assistant’s structured records. It also holds back staff account IDs, DEA registration numbers, billing account details and credentials from those records. Information staff type into chat or Ask Rx, paste into a note, or upload as free text can still be included in a model request. The clinic is reviewing the disclosure rules for those workflows.

| What to know | Clinic deployment |
| --- | --- |
| Provider and any upstream or fallback provider | [owner to confirm: provider] |
| Processing region | [owner to confirm: region] |
| Retention period and any exceptions | [owner to confirm: retention] |
| Link to the applicable provider terms | [owner to confirm: terms] |

For production use, the clinic operator must confirm that model providers exclude clinic data from training and use the shortest available retention for the configured endpoints. This note needs the confirmed deployment details before it can describe the clinic’s specific setup.
