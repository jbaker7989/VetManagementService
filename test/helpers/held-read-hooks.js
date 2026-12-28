// #237 e2e only: loaded with `node --import` into a real server.js. It swaps lib/agentSession.js's lib/store.js for
// held-read-store.js, whose clinic authority holds every read for a fixed time while a hold file exists.
import { registerHooks } from "node:module";

const wrapper = new URL("./held-read-store.js", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./store.js" && /\/lib\/agentSession\.js$/.test(context.parentURL ?? "")) return { url: wrapper, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
