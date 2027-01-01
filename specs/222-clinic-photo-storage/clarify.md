# Clarifications

- The ADR requires separate main and thumbnail variants. Both use WebP metadata, and the same bytes may satisfy both slots when they meet both bounds and the metadata agrees.
- Normalized bytes enter through the staff store API. #223 owns decode, actual format detection and normalized output generation.
- Deduplication is per clinic. The same photo may be attached independently to different records. Repeated identical attachment references within one snapshot are invalid.
- Detachment changes the active link. Bytes and attribution remain available for recovery. Snapshots from before this story have no photo manifest, so recovery preserves still-valid active links.
- Schema rollback means returning to the preceding application with the additive schema and rows still present. Photo-aware recovery requires the new application.
