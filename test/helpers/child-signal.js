// #36: explicit signals between a test and a child process, so tests wait for what happened
// rather than for how long it usually takes.

// Resolves with the first complete line on `stream` that equals `expected` (or satisfies it, when
// `expected` is a function). Rejects, naming what was read, if the stream ends first or `timeoutMs`
// passes. The bound only turns a broken child into a failure; it never decides the outcome.
export function waitForLine(stream, expected, { timeoutMs = 30000 } = {}) {
  const matches = typeof expected === "function" ? expected : (line) => line === expected;
  const label = typeof expected === "function" ? "the expected line" : JSON.stringify(expected);
  return new Promise((resolve, reject) => {
    let buffer = "";
    let seen = "";
    const finish = (error, line) => {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("close", onEnd);
      stream.off("error", onError);
      if (error) reject(error); else resolve(line);
    };
    const onData = (chunk) => {
      buffer += chunk;
      seen += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (matches(line)) return finish(null, line);
      }
    };
    const onEnd = () => finish(new Error(`stream ended before ${label}; read: ${seen.slice(-2000)}`));
    const onError = (error) => finish(error);
    const timer = setTimeout(() => finish(new Error(`no ${label} within ${timeoutMs} ms; read: ${seen.slice(-2000)}`)), timeoutMs);
    stream.setEncoding?.("utf8");
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("close", onEnd);
    stream.once("error", onError);
  });
}

// True when `promise` has not settled after `ms` milliseconds. Use it only where something the test
// controls (such as a held lock) keeps the promise from settling, so the answer cannot depend on load.
export async function isPending(promise, ms = 50) {
  const pending = Symbol("pending");
  let timer;
  const outcome = await Promise.race([
    promise.then(() => null, () => null),
    new Promise((resolve) => { timer = setTimeout(() => resolve(pending), ms); }),
  ]);
  clearTimeout(timer);
  return outcome === pending;
}
