import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";

export async function startOidcProvider({ subject = "oidc|staff-1", corruptSignature = false, claims: claimOverrides = {} } = {}) {
  let { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let jwk = { ...publicKey.export({ format: "jwk" }), kid: "fixture-key", use: "sig", alg: "RS256" };
  const pendingCodes = new Map();
  let issuer; let jwksReads=0; let discoveryReads=0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, issuer);
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") { discoveryReads++;
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}authorize`, token_endpoint: `${issuer}token`, jwks_uri: `${issuer}jwks`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], token_endpoint_auth_methods_supported: ["none"] }));
    }
    if (req.method === "GET" && url.pathname === "/jwks") { jwksReads++;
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
      const params = pendingCodes.get(body.get("code"));
      pendingCodes.delete(body.get("code"));
      const challenge = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
      if (!params || challenge !== params.code_challenge) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      const now = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: jwk.kid, typ: "JWT" })).toString("base64url");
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
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  issuer = `http://127.0.0.1:${server.address().port}/`;
  return {
    issuer,
    counts: () => ({jwksReads, discoveryReads}),
    rotate() {
      ({privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048}));
      jwk={...publicKey.export({format:"jwk"}),kid:"rotated-fixture-key",use:"sig",alg:"RS256"};
    },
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
