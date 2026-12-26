// #87 e2e only: loaded with `node --import` into the real MCP server. It swaps the MCP server's lib/store.js for a
// wrapper whose listed operations fail with raw driver text (a path and SQLITE_IOERR), as a failing disk would.
import { registerHooks } from "node:module";

const wrapper = new URL("./failing-store.js", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/(?:^|\/)lib\/store\.js$/.test(specifier) && /\/agent-home\/mcp\/server\.js$/.test(context.parentURL ?? "")) {
      return { url: wrapper, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
