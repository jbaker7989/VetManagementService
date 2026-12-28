// #214 HA-10: a stub OpenAI-compatible chat-completions server on 127.0.0.1, for fault injection without any paid or
// network model call. Each request is answered by the current `mode`:
//   { type: "text", text }            a streamed assistant reply
//   { type: "tool", name, arguments } a streamed tool call (then the next request gets `after`, default a short text)
//   { type: "status", status }        an HTTP error (500, 503, 429, 400 ...)
//   { type: "hang" }                  accepts the request and never answers (a provider timeout)
//   { type: "gate", until, then }     holds the request until the promise `until` settles, then answers with mode `then`
// close() stops listening and drops open connections, so the next request gets a connection error.
// port (optional, #188) listens on a fixed port, so a stopped stub can come back at the same address.
import http from "node:http";
import { once } from "node:events";

const sse = (res, chunk) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);

export async function startStubProvider({ name = "stub", mode = { type: "text", text: "Stub reply." }, port: listenPort = 0, authorize } = {}) {
  const sockets = new Set();
  const state = { mode, requests: 0, models: [], queue: [] };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (authorize && !authorize(req.headers.authorization)) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Invalid synthetic credential" } }));
    }
    state.requests++;
    let parsed = {};
    try { parsed = JSON.parse(body); } catch { /* counted anyway */ }
    state.models.push(parsed.model);
    let current = state.queue.length ? state.queue.shift() : state.mode;
    if (current.type === "gate") { await current.until; current = current.then; } // #231: a request held by the test
    if (current.type === "hang") return; // never answered; dropped by close()
    if (current.type === "status") {
      res.writeHead(current.status, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: `stub ${name} status ${current.status}`, type: "stub_error" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const base = { id: `chatcmpl-${name}-${state.requests}`, object: "chat.completion.chunk", created: 1, model: parsed.model ?? "stub" };
    if (current.type === "tool") {
      sse(res, { ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${state.requests}`, type: "function",
        function: { name: current.name, arguments: JSON.stringify(current.arguments ?? {}) } }] }, finish_reason: null }] });
      sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
      if (current.after !== null) state.queue.unshift(current.after ?? { type: "text", text: "Done." });
    } else {
      sse(res, { ...base, choices: [{ index: 0, delta: { role: "assistant", content: current.text }, finish_reason: null }] });
      sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    }
    res.write("data: [DONE]\n\n");
    res.end();
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  server.listen(listenPort, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  let closed = false;
  return Object.assign(state, {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    set(next) { state.mode = next; state.queue = []; },
    async close() {
      if (closed) return;
      closed = true;
      const done = new Promise((resolve) => server.close(resolve));
      for (const socket of sockets) socket.destroy();
      await done;
    },
  });
}

// A pi models.json that points the openrouter and openai providers at two stubs. The key is a fixed placeholder that
// only the stub sees; no real credential is read or set.
export function stubModelsJson({ primary, failover, primaryId = "stub/primary", failoverId = "stub-failover" }) {
  const provider = (stub, id) => ({ baseUrl: stub.baseUrl ?? stub, api: "openai-completions", apiKey: "stub-placeholder-not-a-key",
    models: [{ id, name: id, reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  return { providers: { openrouter: provider(primary, primaryId), openai: provider(failover, failoverId) } };
}
