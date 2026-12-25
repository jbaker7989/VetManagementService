// MA-17a: enforces one run's budget from agent.json. Fed every session event; a null or absent limit is unlimited.
// Token and cost figures are the provider's own usage report, so a provider that reports none is capped by tool calls and time.
export class BudgetExceeded extends Error {
  constructor(limit) { super("Agent budget exceeded"); this.code = "BUDGET_EXCEEDED"; this.limit = limit; }
}

export function createBudgetMeter({ maxToolCalls = null, maxTokens = null, maxCostUsd = null } = {}) {
  const used = { toolCalls: 0, tokens: 0, costUsd: 0 };
  let exceeded = null;
  return {
    used,
    get exceeded() { return exceeded; },
    observe(event) {
      if (event.type === "tool_execution_start") used.toolCalls++;
      if (event.type === "message_end" && event.message?.role === "assistant") {
        used.tokens += event.message.usage?.totalTokens ?? 0;
        used.costUsd += event.message.usage?.cost?.total ?? 0;
      }
      exceeded ??= maxToolCalls !== null && used.toolCalls > maxToolCalls ? "tool_calls"
        : maxTokens !== null && used.tokens > maxTokens ? "tokens"
        : maxCostUsd !== null && used.costUsd > maxCostUsd ? "cost" : null;
      return exceeded;
    },
  };
}
