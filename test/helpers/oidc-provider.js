import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { once } from "node:events";
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";

// stallPaths (test-only, #264): requests to these paths are held open and never answered, so a fixture
// can force a deterministic stalled local dependency. `held` records whether each held socket closed.
// truncatePaths (test-only): the response promises 40 bytes, sends 4 and the socket is destroyed.
export async function startOidcProvider({ subject = "oidc|staff-1", corruptSignature = false, claims: claimOverrides = {}, tls, clientSecret, stallPaths = [], truncatePaths = [] } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "fixture-key", use: "sig", alg: "RS256" };
  const pendingCodes = new Map();
  let issuer;
  const held = [];
  const heldWaiters = [];
  const handle = async (req, res) => {
    const url = new URL(req.url, issuer);
    if (stallPaths.includes(url.pathname)) {
      const entry = { path: url.pathname, closed: false };
      held.push(entry);
      res.on("close", () => { entry.closed = true; });
      heldWaiters.splice(0).forEach((resolve) => resolve(entry));
      return;
    }
    if (truncatePaths.includes(url.pathname)) {
      res.writeHead(200, { "content-type": "text/plain", "content-length": "40" });
      res.write("half");
      return setImmediate(() => res.destroy());
    }
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}authorize`, token_endpoint: `${issuer}token`, jwks_uri: `${issuer}jwks`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], token_endpoint_auth_methods_supported: [clientSecret ? "client_secret_post" : "none"] }));
    }
    if (req.method === "GET" && url.pathname === "/jwks") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ keys: [jwk] }));
    }
    if (req.method === "GET" && url.pathname === "/authorize") {
      const code = randomBytes(12).toString("hex");
      pendingCodes.set(code, Object.fromEntries(url.searchParams));
      const redirect = new URL(url.searchParams.get("redirect_uri"));
      redirect.searchParams.set("code", code);
      redirect.searchParams.set("state", url.searchParams.get("state"));
      res.writeHead(302, { location: redirect.toString() });
      return res.end();
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      if (clientSecret && body.get("client_secret") !== clientSecret()) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_client" }));
      }
      const params = pendingCodes.get(body.get("code"));
      pendingCodes.delete(body.get("code"));
      const challenge = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
      if (!params || challenge !== params.code_challenge) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      const now = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "fixture-key", typ: "JWT" })).toString("base64url");
      const claims = Buffer.from(JSON.stringify({ iss: issuer, aud: body.get("client_id"), sub: subject, exp: now + 300, iat: now, nonce: params.nonce, ...claimOverrides })).toString("base64url");
      const payload = `${header}.${claims}`;
      const signer = createSign("RSA-SHA256");
      signer.update(payload); signer.end();
      const signature = signer.sign(privateKey);
      if (corruptSignature) signature[0] ^= 0xff;
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ access_token: "fixture-access-token", token_type: "Bearer", expires_in: 300, id_token: `${payload}.${signature.toString("base64url")}` }));
    }
    res.writeHead(404); res.end();
  };
  const server = tls ? createHttpsServer(tls, handle) : createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  issuer = `${tls ? "https" : "http"}://127.0.0.1:${server.address().port}/`;
  return {
    issuer,
    held,
    // Deterministic readiness: resolves when the first stalled request has actually arrived.
    whenHeld: () => (held.length ? Promise.resolve(held[0]) : new Promise((resolve) => heldWaiters.push(resolve))),
    port: server.address().port,
    async startLogin(redirectUri, clientId = "vet-test-client") {
      const login = new URL(`${issuer}authorize`);
      login.searchParams.set("client_id", clientId);
      login.searchParams.set("response_type", "code");
      login.searchParams.set("scope", "openid profile");
      login.searchParams.set("redirect_uri", redirectUri);
      return login;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
