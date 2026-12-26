// #191 SEC-03b browser end-to-end (AC2). Chromium signs in through the real OIDC redirects and loads the real clinic UI
// with the app's own response headers. A pass-through relay adds only one external same-origin probe script (allowed
// by script-src 'self') that records CSP violations and then tries a benign injected inline script and eval. The page
// must initialize and load clinic data with no violation from the app itself, and both unapproved scripts must be
// blocked by the real policy.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createApp } from "../../server.js";
import { CONTENT_SECURITY_POLICY } from "../../lib/securityHeaders.js";
import { createTempStore } from "../helpers/app.js";
import { clinicEnv } from "../helpers/audit-history.js";
import { startOidcProvider } from "../helpers/oidc-provider.js";

const run = promisify(execFile);

const PROBE = `(() => {
  const root = document.documentElement;
  const seen = [];
  document.addEventListener("securitypolicyviolation", (event) => {
    seen.push(event.effectiveDirective + " " + (event.blockedURI || "-"));
    root.dataset.cspViolations = seen.join("|");
  });
  document.addEventListener("DOMContentLoaded", () => {
    const injected = document.createElement("script");
    injected.textContent = 'document.documentElement.dataset.inlineRan = "yes"';
    document.head.append(injected);
    try { eval('document.documentElement.dataset.evalRan = "yes"'); } catch { root.dataset.evalBlocked = "yes"; }
    root.dataset.probe = "ready";
  });
})();`;

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

test("Chromium: real clinic UI signs in via OIDC and initializes under the real CSP, which blocks injected inline script and eval", { timeout: 60000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to the path of a Chromium or Chrome executable");
  const temp = await createTempStore({ patients: [{ id: "p-csp", name: "Policy Browser Cat", species: "cat" }] });
  t.after(() => temp.close());
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  t.after(() => provider.close());

  // The relay is the browser-facing origin; it forwards every request and response unchanged except the probe tag.
  let appPort;
  const relay = createServer((req, res) => {
    if (req.url === "/__probe.js") { res.writeHead(200, { "Content-Type": "text/javascript" }); return res.end(PROBE); }
    const upstream = request({ host: "127.0.0.1", port: appPort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
      const html = answer.statusCode === 200 && /text\/html/.test(answer.headers["content-type"] ?? "");
      if (!html) { res.writeHead(answer.statusCode, answer.headers); return answer.pipe(res); }
      const chunks = [];
      answer.on("data", (chunk) => chunks.push(chunk));
      answer.on("end", () => {
        const body = Buffer.concat(chunks).toString().replace("</head>", '<script src="/__probe.js"></script></head>');
        const headers = { ...answer.headers };
        delete headers["content-length"];
        delete headers.etag;
        res.writeHead(200, headers);
        res.end(body);
      });
    });
    upstream.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  const relayPort = await listen(relay);
  t.after(() => { relay.closeAllConnections(); return new Promise((resolve) => relay.close(resolve)); });
  const origin = `http://127.0.0.1:${relayPort}`;
  const env = { ...clinicEnv({ issuer: provider.issuer }), ALLOWED_ORIGINS: origin, VET_OIDC_REDIRECT_URI: `${origin}/auth/callback` };
  const server = createApp({ dataStore: temp.store, env, allowLoopbackOIDCForTests: true }).listen(0, "127.0.0.1");
  await once(server, "listening");
  appPort = server.address().port;
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });

  const check = await fetch(`${origin}/index.html`);
  assert.equal(check.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY, "the relay keeps the app's policy");

  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-csp-browser-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout: dom } = await run(process.env.QA_CHROME, ["--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, "--virtual-time-budget=10000", "--dump-dom", `${origin}/`], { timeout: 40000 });

  assert.match(dom, /data-probe="ready"/, "the approved same-origin script ran");
  assert.match(dom, /Policy Browser Cat/, "OIDC sign-in completed and the page loaded clinic data through its API requests");
  assert.doesNotMatch(dom, /data-inline-ran=/, "the injected inline script was blocked");
  assert.doesNotMatch(dom, /data-eval-ran=/, "eval was blocked");
  assert.match(dom, /data-eval-blocked="yes"/);
  const violations = (/data-csp-violations="([^"]*)"/.exec(dom)?.[1] ?? "").split("|").filter(Boolean);
  assert.ok(violations.some((v) => /^script-src(-elem)? inline$/.test(v)), `inline script reported: ${violations}`);
  assert.ok(violations.some((v) => /^script-src eval$/.test(v)), `eval reported: ${violations}`);
  const unexpected = violations.filter((v) => !/^script-src(-elem)? (inline|eval)$/.test(v));
  assert.deepEqual(unexpected, [], "the real UI itself causes no CSP violation");
});
