# Evidence-only timing harness (not part of the test suite)

Controlled load preload for test/mcp-approval.test.js, used as `LOAD_MS=40 node --import request-load.mjs --test --test-name-pattern="stays pending until" test/mcp-approval.test.js`:

```js
// Controlled scheduling load for timing-assumption reproduction (evidence only, not committed as a test helper):
// every HTTP request the in-process server handles first blocks the event loop for LOAD_MS, like a CPU-starved runner.
import http from "node:http";
const ms = Number(process.env.LOAD_MS || 40);
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, ...args) {
  if (event === "request") { const end = performance.now() + ms; while (performance.now() < end); }
  return emit.call(this, event, ...args);
};
```

Controlled stall for test/cycle2-lease.test.js. This line is inserted into a temporary copy right after `process.kill(s.pid, "SIGSTOP");`, and the committed file is restored afterwards:

```js
process.kill(a.pid, "SIGSTOP"); await sleep(Number(process.env.STALL_MS)); process.kill(a.pid, "SIGCONT");
```
