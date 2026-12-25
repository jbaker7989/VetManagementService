// MA-28: the runtime resolves normally when the provider fails, so the last assistant message's stop reason is the only
// signal. Only the last one counts: the runtime may have recovered from an earlier error.
export function createStopTracker() {
  let last;
  return {
    observe(event) { if (event.type === "message_end" && event.message?.role === "assistant") last = event.message.stopReason; },
    get failed() { return last === "error"; },
    get aborted() { return last === "aborted"; },
  };
}
