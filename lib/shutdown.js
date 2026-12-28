import { log, logError } from "./log.js";
import { logHiddenError } from "./publicError.js";

export function createRequestDrain() {
  let draining = false;
  let active = 0;
  let onIdle;

  return {
    isDraining: () => draining,
    begin() { draining = true; },
    track(res) {
      active++;
      const settled = () => {
        res.off("finish", settled);
        res.off("close", settled);
        if (--active === 0) onIdle?.();
      };
      res.once("finish", settled);
      res.once("close", settled);
    },
    wait(ms) {
      if (!active) return Promise.resolve(true);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          onIdle = undefined;
          resolve(false);
        }, ms);
        onIdle = () => {
          clearTimeout(timer);
          onIdle = undefined;
          resolve(true);
        };
      });
    },
  };
}

// Keep drainMs plus timeoutMs below the orchestrator's stop grace period.
export function installShutdown(server, { snapshot, timeoutMs, drain, drainMs, exit = process.exit, onDrain = () => {} }) {
  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    drain?.begin();
    onDrain();
    log(`shutdown: received ${signal}, draining server`);
    const finished = drain ? await drain.wait(drainMs) : true;
    const deadline = setTimeout(() => {
      logError(`shutdown: not finished after ${timeoutMs}ms, forcing exit`);
      exit(1);
    }, timeoutMs);
    deadline.unref();

    const closed = new Promise((resolve) => server.once("close", resolve));
    server.close();
    server.closeIdleConnections();
    if (!finished) server.closeAllConnections();
    await closed;

    try {
      await snapshot();
    } catch (err) {
      clearTimeout(deadline);
      logHiddenError(err, { context: "shutdown: final snapshot failed", log: logError });
      exit(1);
      return;
    }
    clearTimeout(deadline);
    log("shutdown: complete");
    exit(0);
  }

  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => shutdown(signal));
}
