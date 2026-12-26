// #191 SEC-03b unit: the browser response policy values and the trusted-TLS selection, with isolated inputs.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { CONTENT_SECURITY_POLICY, HSTS_VALUE, securityHeaders, securityHeadersMiddleware } from "../lib/securityHeaders.js";
import { resolveTrustProxy } from "../lib/trustProxy.js";

const directives = (policy) => Object.fromEntries(policy.split(";").map((part) => part.trim()).filter(Boolean)
  .map((part) => { const [name, ...values] = part.split(/\s+/); return [name, values]; }));

test("unit AC1: the CSP forbids inline and eval script, framing, plugins and base rewriting, and names only UI sources", () => {
  const csp = directives(CONTENT_SECURITY_POLICY);
  assert.deepEqual(csp["script-src"], ["'self'"]);
  assert.deepEqual(csp["frame-ancestors"], ["'none'"]);
  assert.deepEqual(csp["object-src"], ["'none'"]);
  assert.deepEqual(csp["base-uri"], ["'none'"]);
  assert.deepEqual(csp["form-action"], ["'self'"]);
  assert.deepEqual(csp["default-src"], ["'self'"]);
  assert.deepEqual(csp["connect-src"], ["'self'"]);
  assert.deepEqual(csp["style-src"], ["'self'", "https://fonts.googleapis.com"]);
  assert.deepEqual(csp["font-src"], ["'self'", "https://fonts.gstatic.com"]);
  assert.deepEqual(csp["img-src"], ["'self'", "data:", "blob:"]);
  for (const [name, values] of Object.entries(csp)) {
    for (const unsafe of ["'unsafe-inline'", "'unsafe-eval'", "*", "http:", "https:"]) {
      assert.ok(!values.includes(unsafe), `${name} must not allow ${unsafe}`);
    }
  }
});

test("unit AC1: securityHeaders gives the full policy and adds HSTS only for TLS", () => {
  const plain = securityHeaders({ tls: false });
  assert.equal(plain["Content-Security-Policy"], CONTENT_SECURITY_POLICY);
  assert.equal(plain["X-Content-Type-Options"], "nosniff");
  assert.equal(plain["Referrer-Policy"], "same-origin");
  assert.equal(plain["X-Frame-Options"], "DENY");
  for (const feature of ["camera", "microphone", "geolocation", "payment", "usb"]) {
    assert.match(plain["Permissions-Policy"], new RegExp(`(^|, )${feature}=\\(\\)(,|$)`), `${feature} disabled`);
  }
  assert.ok(!("Strict-Transport-Security" in plain));
  assert.equal(securityHeaders({ tls: true })["Strict-Transport-Security"], HSTS_VALUE);
  assert.equal(HSTS_VALUE, "max-age=31536000");
});

// A real Express request object over an isolated socket stand-in: req.secure is Express's own trusted-proxy logic.
function request(trustProxy, { encrypted = false, remoteAddress = "127.0.0.1", headers = {} } = {}) {
  const app = express();
  app.set("trust proxy", resolveTrustProxy({ TRUST_PROXY: trustProxy }));
  const req = Object.create(app.request, {
    app: { value: app }, socket: { value: { encrypted, remoteAddress } }, connection: { value: { encrypted, remoteAddress } },
    headers: { value: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) },
  });
  const set = new Map();
  const res = { setHeader: (name, value) => set.set(name.toLowerCase(), value), writeHead() {} };
  securityHeadersMiddleware()(req, res, () => {});
  return set;
}

test("unit AC1: HSTS follows the trusted-proxy TLS decision for direct and forwarded requests", () => {
  const https = { "X-Forwarded-Proto": "https" };
  const cases = [
    ["direct HTTP", undefined, {}, false],
    ["direct TLS socket", undefined, { encrypted: true }, true],
    ["forwarded https with no trusted proxy", undefined, { headers: https }, false],
    ["forwarded https from a trusted loopback hop", "loopback", { headers: https }, true],
    ["forwarded https from a trusted hop count", "1", { headers: https }, true],
    ["forwarded https from an untrusted address", "10.0.0.0/8", { remoteAddress: "198.51.100.7", headers: https }, false],
    ["forwarded https from a trusted CIDR", "10.0.0.0/8", { remoteAddress: "10.1.2.3", headers: https }, true],
    ["trusted hop forwarding plain http", "loopback", { headers: { "X-Forwarded-Proto": "http" } }, false],
  ];
  for (const [label, trust, input, expected] of cases) {
    const headers = request(trust, input);
    assert.equal(headers.get("strict-transport-security") === HSTS_VALUE, expected, label);
    assert.equal(headers.get("content-security-policy"), CONTENT_SECURITY_POLICY, `${label}: CSP always`);
  }
});

test("unit AC1: the policy is reasserted when headers are written, replacing a later framework CSP", () => {
  const app = express();
  const req = Object.create(app.request, { app: { value: app }, socket: { value: { encrypted: false } }, headers: { value: {} } });
  const headers = new Map();
  const written = [];
  const res = {
    setHeader: (name, value) => headers.set(name.toLowerCase(), value),
    writeHead(status) { written.push([status, new Map(headers)]); return this; },
  };
  securityHeadersMiddleware()(req, res, () => {});
  res.setHeader("Content-Security-Policy", "default-src 'none'");
  res.setHeader("Cache-Control", "no-store");
  res.writeHead(404);
  const [[status, sent]] = written;
  assert.equal(status, 404);
  assert.equal(sent.get("content-security-policy"), CONTENT_SECURITY_POLICY);
  assert.equal(sent.get("cache-control"), "no-store", "route headers outside the policy are untouched");
});
