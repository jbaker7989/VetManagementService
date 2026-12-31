// Hold the first request until both reach the store's writer entry point. Hold the second until the worker commits.
export function overlappingReruns() {
  const bothAtWriter = Promise.withResolvers();
  const secondReleased = Promise.withResolvers();
  let arrivals = 0;
  return {
    bothAtWriter: bothAtWriter.promise,
    release() {
      bothAtWriter.resolve();
      secondReleased.resolve();
    },
    wrap(store) {
      return {
        ...store,
        async appendAuditEvent(input, options) {
          if (input.action === "agent.job_requested") {
            const arrival = ++arrivals;
            if (arrival === 1) await bothAtWriter.promise;
            if (arrival === 2) {
              bothAtWriter.resolve();
              await secondReleased.promise;
            }
          }
          return store.appendAuditEvent(input, options);
        },
      };
    },
  };
}
