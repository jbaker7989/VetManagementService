import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createApp, DEFAULT_LIMITS } from "../server.js";
import { createRateLimiter } from "../lib/rateLimiter.js";
import { createTempStore, startTestApp } from "./helpers/app.js";
import { call, serve, signIn, clinicEnv, machine, sha256 } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const limits = { ...DEFAULT_LIMITS, chatPerWindow: 1, uploadPerWindow: 1 };
const upload = { filename: "fixture.csv", content: "name,species\nExample,cat" };
const jsonHeaders = { "Content-Type": "application/json" };

async function authenticatedFixture(t) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const claims = { sub: "oidc|first" };
  const provider = await startOidcProvider({ claims });
  t.after(() => provider.close());
  const env = clinicEnv({ issuer: provider.issuer, members: [
    { sub: "oidc|first", id: "first", role: "staff" },
    { sub: "oidc|second", id: "second", role: "staff" },
  ] });
  const tokens = ["firstSyntheticToken0123456789abcdefghijk", "secondSyntheticToken0123456789abcdefghij"];
  env.VET_API_CLIENTS = JSON.stringify(tokens.map((token, i) => ({ id: i ? "second" : "first", sha256: sha256(token), permissions: ["chat", "upload"] })));
  env.TRUST_PROXY = "1";
  const app = createApp({ dataStore: temp.store, env, limits, allowLoopbackOIDCForTests: true,
    getSession: async () => ({ subscribe: () => () => {}, prompt: async () => {} }),
  });
  const running = await serve(app);
  t.after(() => running.close());
  const first = { ...await signIn(running.base, provider), ...jsonHeaders };
  claims.sub = "oidc|second";
  const second = { ...await signIn(running.base, provider), ...jsonHeaders };
  const clients = tokens.map(token => ({ ...machine(token), ...jsonHeaders }));
  async function post(headers, route, body) {
    return call(running.base, `/api/${route}`, { method: "POST", headers, body });
  }
  async function session(headers) {
    const result = await post(headers, "session", {});
    assert.equal(result.status, 200, result.body);
    return JSON.parse(result.body).sessionId;
  }
  return { first, second, clients, post, session };
}

test("#82 end-to-end: two OIDC staff behind one IP have separate chat and upload buckets", async t => {
  const f = await authenticatedFixture(t);
  for (const [route, body] of [["chat", { message: "Synthetic greeting" }], ["upload", upload]]) {
    for (const headers of [f.first, f.second]) {
      const sessionId = await f.session(headers);
      assert.equal((await f.post(headers, route, { sessionId, ...body })).status, 200, `${route}: actor gets its own bucket`);
      const denied = await f.post({ ...headers, "X-Forwarded-For": "198.51.100.99" }, route, { sessionId, ...body });
      assert.equal(denied.status, 429);
      assert.ok(Number(denied.headers["retry-after"]) > 0);
    }
  }
});

test("#82 end-to-end: machine clients have independent buckets and cannot collide with staff IDs", async t => {
  const f = await authenticatedFixture(t);
  for (const [route, body] of [["chat", { message: "Synthetic greeting" }], ["upload", upload]]) {
    for (const headers of [f.first, ...f.clients]) {
      const sessionId = await f.session(headers);
      assert.equal((await f.post(headers, route, { sessionId, ...body })).status, 200);
      // Caller-supplied actor/client fields never choose a fresh bucket.
      assert.equal((await f.post({ ...headers, "X-Forwarded-For": "198.51.100.99" }, route, { sessionId, ...body, actor: { id: "spoof" }, clientId: "spoof" })).status, 429);
    }
  }
});

test("#82 unit: keyFor receives req/res; independent keys expire and preserve Retry-After", async () => {
  let now = 0;
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => now,
    keyFor: (req, res) => `${res.locals.actor.id}:${req.kind}` });
  async function invoke(id) {
    const result = { locals: { actor: { id } }, set(name, value) { this[name] = value; return this; },
      status(code) { this.code = code; return this; }, json() {} };
    await limiter({ ip: "192.0.2.1", kind: "chat" }, result, () => { result.code = 200; });
    return result;
  }
  assert.equal((await invoke("one")).code, 200);
  assert.equal((await invoke("two")).code, 200);
  now = 200;
  assert.equal((await invoke("one")).code, 429);
  assert.equal((await invoke("one"))["Retry-After"], "1");
  now = 1000;
  assert.equal((await invoke("one")).code, 200);
});

test("#82 unit: strict TRUST_PROXY allowlist", async () => {
  const { resolveTrustProxy } = await import("../lib/trustProxy.js");
  assert.equal(resolveTrustProxy({}), false);
  for (let hop = 1; hop <= 5; hop++) assert.equal(resolveTrustProxy({ TRUST_PROXY: String(hop) }), hop);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: "loopback" }), "loopback");
  assert.deepEqual(resolveTrustProxy({ TRUST_PROXY: "10.0.0.0/8, 2001:db8::/32,127.0.0.1/32,::1/128" }), ["10.0.0.0/8", "2001:db8::/32", "127.0.0.1/32", "::1/128"]);
  for (const value of ["0", "6", "-1", "1.5", "01", "true", "false", "*", "linklocal", "uniquelocal", "localhost", "127.0.0.1", "10.0.0.0/33", "::/129", "10.0.0.0/-1", "::/x", "10.0.0.0/8,", "loopback,10.0.0.0/8", "bad/24", " 1 "]) {
    assert.throws(() => resolveTrustProxy({ TRUST_PROXY: value }), /TRUST_PROXY/, value);
  }
});

test("#82 integration: invalid TRUST_PROXY prevents app startup", () => {
  for (const TRUST_PROXY of ["true", "6", "10.0.0.0/99"]) {
    assert.throws(() => createApp({ env: { TRUST_PROXY } }), /TRUST_PROXY/);
  }
});

for (const [label, env, expected] of [
  ["unset ignores spoofed forwarding", {}, "127.0.0.1"],
  ["one hop honours only nearest forwarded address", { TRUST_PROXY: "1" }, "198.51.100.7"],
  ["loopback", { TRUST_PROXY: "loopback" }, "198.51.100.7"],
  ["trusted CIDR", { TRUST_PROXY: "127.0.0.0/8" }, "198.51.100.7"],
  ["untrusted CIDR ignores spoofed forwarding", { TRUST_PROXY: "10.0.0.0/8" }, "127.0.0.1"],
]) {
  test(`#82 integration: anonymous bucket and audit IP — ${label}`, async t => {
    const seen = [];
    const audit = { screenText: event => seen.push(event), toolCall() {}, toolResult() {}, approvalRejected() {}, systemEvent() {} };
    const f = await startTestApp({ env, limits, audit });
    t.after(() => f.close());
    const post = (xff, body) => f.fetch("/api/chat", { method: "POST", headers: { ...jsonHeaders, "X-Requested-With": "vet-agent", "X-Forwarded-For": xff }, body: JSON.stringify({ sessionId: f.sessionId, message: "Synthetic greeting", ...body }) });
    assert.equal((await post("203.0.113.9, 198.51.100.7")).status, 200);
    assert.equal(seen[0].ip, expected);
    // A fresh browser session is still the same anonymous caller.
    assert.equal((await post("203.0.113.10, 198.51.100.7", { sessionId: "spoof", actor: { id: "spoof" } })).status, 429);
    const changedIP = await post("198.51.100.8");
    assert.equal(changedIP.status, expected === "127.0.0.1" ? 429 : 200);
    assert.ok((await f.store.listAuditEvents({ action: "request_rejected" })).some(event => event.metadata.reason === "rate_limited"));
  });
}

test("#82 deployment: nginx forwards both client address headers", async () => {
  const conf = await readFile(new URL("../deploy/local-proxy.conf", import.meta.url), "utf8");
  assert.match(conf, /proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/);
  assert.match(conf, /proxy_set_header X-Real-IP \$remote_addr;/);
});

test("#82 review integration: trust-all CIDRs prevent startup and real subnets compile", () => {
  for (const TRUST_PROXY of ["0.0.0.0/0", "::/0", "192.0.2.9/0", "fd00::/0", "10.0.0.0/8,::/0"]) {
    assert.throws(() => createApp({ env: { TRUST_PROXY } }), /TRUST_PROXY.*trust-all is not allowed/i);
  }
  for (const [TRUST_PROXY, inside, outside] of [
    ["10.0.0.0/8", "10.2.3.4", "11.2.3.4"],
    ["172.16.0.0/12", "172.31.255.255", "172.32.0.1"],
    ["fd00::/8", "fdff::1", "fc00::1"],
  ]) {
    const trust = createApp({ env: { TRUST_PROXY } }).get("trust proxy fn");
    assert.equal(trust(inside, 0), true);
    assert.equal(trust(outside, 0), false);
  }
});

test("#82 review unit: every zero-prefix CIDR is refused, including within lists", async () => {
  const { resolveTrustProxy } = await import("../lib/trustProxy.js");
  for (const TRUST_PROXY of ["0.0.0.0/0", "::/0", "192.0.2.9/0", "fd00::/0", "10.0.0.0/8, ::/0", "0.0.0.0/0,fd00::/8"]) {
    assert.throws(() => resolveTrustProxy({ TRUST_PROXY }), /TRUST_PROXY.*trust-all is not allowed/i);
  }
  assert.deepEqual(resolveTrustProxy({ TRUST_PROXY: "10.0.0.0/8,172.16.0.0/12,fd00::/8" }), ["10.0.0.0/8", "172.16.0.0/12", "fd00::/8"]);
});

test("#82 review unit: empty and whitespace-only configuration means no trust", async () => {
  const { resolveTrustProxy } = await import("../lib/trustProxy.js");
  for (const TRUST_PROXY of ["", " ", "\t\r\n "]) assert.equal(resolveTrustProxy({ TRUST_PROXY }), false);
  assert.equal(resolveTrustProxy({}), false);
});

test("#82 review end-to-end: blank configuration ignores forged IPs in chat buckets and audit", async t => {
  for (const TRUST_PROXY of ["", " \t\n "]) {
    const seen = [];
    const f = await startTestApp({ env: { TRUST_PROXY }, limits, audit: { screenText: event => seen.push(event) } });
    t.after(() => f.close());
    const post = ip => f.fetch("/api/chat", { method: "POST", headers: { ...jsonHeaders, "X-Requested-With": "vet-agent", "X-Forwarded-For": ip }, body: JSON.stringify({ sessionId: f.sessionId, message: "Synthetic greeting" }) });
    const first = await post("198.51.100.1");
    assert.equal(first.status, 200);
    await first.text();
    assert.equal(seen[0].ip, "127.0.0.1");
    assert.equal((await post("203.0.113.1")).status, 429);
    assert.equal((await f.store.listAuditEvents({ action: "request_rejected" })).at(-1).metadata.reason, "rate_limited");
  }
});
