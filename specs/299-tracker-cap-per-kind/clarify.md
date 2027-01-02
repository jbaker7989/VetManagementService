# Clarifications

- Apply the existing 1 to 1,000,000 range to each kind. The unlabeled gauge and both eviction counters aggregate across kinds, so the total bound is twice the configured value.
- Among live windows that have alerted, evict the earliest last alert. Without an alerted window, evict the oldest touch. Preserve an active window's latest alert position across touches that do not alert.
- Both tool calls and explicit sweeps share the `sweepBatch` visit limit. Each tool call can also select one capacity victim from its own kind.
