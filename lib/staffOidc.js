import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import * as oidc from "openid-client";
import { createMemoryState } from "./durableState.js";

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const STATE_TTL_MS = 5 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 30 * 1000; // openid-client's default JWT clock tolerance, also used for iat (#178 N1)
const MAX_SESSIONS = 10000;
const COOKIE_FLAGS = "; Path=/; HttpOnly; Secure; SameSite=Lax";
const clearCookie = (name) => `${name}=; Max-Age=0${COOKIE_FLAGS}`;

function readCookie(req, name) {
  const values = req.headersDistinct?.cookie ?? (req.headers.cookie ? [req.headers.cookie] : []);
  if (values.length !== 1) return null;
  const found = values[0].split(";").map((part) => part.trim()).filter((part) => part.startsWith(`${name}=`));
  if (found.length !== 1) return null;
  return found[0].slice(name.length + 1);
}

function validateUrl(raw, name, allowTestHttp) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(`${name} must be a valid URL`); }
  if (url.username || url.password || url.search || url.hash || !url.hostname ||
    !(url.protocol === "https:" || (allowTestHttp && url.protocol === "http:" && ["127.0.0.1", "::1", "localhost"].includes(url.hostname)))) {
    throw new Error(`${name} must use a trusted HTTPS URL`);
  }
  return url;
}

// #139 (K5): login states and staff sessions live in the durable state (oidc_states, staff_sessions), so a sign-in
// survives a restart and works on every replica. Neither secret is stored as such: a state row is keyed by a SHA-256
// of the state value and its nonce and PKCE verifier are AES-256-GCM sealed under a key derived from that value
// (which only the browser cookie and the redirect carry), and a session row is keyed by a SHA-256 of the cookie.
const digest = (label, value) => createHash("sha256").update(`vetscribe:${label}\0${value}`).digest();
export const oidcStateKey = (state) => digest("oidc-state-id", state).toString("hex");
export const staffSessionKey = (sessionId) => digest("staff-session-id", sessionId).toString("hex");
export function sealOidcState(state, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", digest("oidc-state-key", state), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(secret), "utf8"), cipher.final()]);
  return { v: 1, iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), ct: ct.toString("base64url") };
}
// Null for a wrong state value, a tampered row or anything unreadable.
export function openOidcState(state, sealed) {
  try {
    if (sealed?.v !== 1) return null;
    const decipher = createDecipheriv("aes-256-gcm", digest("oidc-state-key", state), Buffer.from(sealed.iv, "base64url"));
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64url"));
    const plain = Buffer.concat([decipher.update(Buffer.from(sealed.ct, "base64url")), decipher.final()]).toString("utf8");
    const secret = JSON.parse(plain);
    return typeof secret?.nonce === "string" && typeof secret?.verifier === "string" ? secret : null;
  } catch {
    return null;
  }
}

// record/recordDenial (optional) are the durable HTTP audit recorder (lib/httpAudit.js).
// When present, a staff session is only issued after its login event commits.
export function createStaffOidc({ env = process.env, identity, audit, record, recordDenial, allowLoopbackOIDCForTests = false, now = Date.now, state: store } = {}) {
  const keys = ["VET_OIDC_ISSUER", "VET_OIDC_CLIENT_ID", "VET_OIDC_REDIRECT_URI"];
  const enabled = keys.some((key) => env[key] !== undefined && env[key] !== "");
  if (!enabled) return null;
  if (keys.some((key) => typeof env[key] !== "string" || !env[key].trim()) || !identity?.clinicId || !env.VET_STAFF_MEMBERS) {
    throw new Error("OIDC requires VET_CLINIC_ID, issuer, client ID, redirect URI, and VET_STAFF_MEMBERS");
  }
  const issuerUrl = validateUrl(env.VET_OIDC_ISSUER, "VET_OIDC_ISSUER", allowLoopbackOIDCForTests);
  const redirectUrl = validateUrl(env.VET_OIDC_REDIRECT_URI, "VET_OIDC_REDIRECT_URI", allowLoopbackOIDCForTests);
  if (redirectUrl.pathname !== "/auth/callback") throw new Error("VET_OIDC_REDIRECT_URI must use /auth/callback");
  const clientId = env.VET_OIDC_CLIENT_ID;
  const clientSecret = env.VET_OIDC_CLIENT_SECRET;
  store ??= createMemoryState({ now });
  const unavailable = (res) => res.set("Cache-Control", "no-store").status(503).send("Authentication temporarily unavailable");
  const denied = async (res, action, source, reason) => {
    const actor = identity.anonymous();
    if (recordDenial) await recordDenial({ action, outcome: "denied", actor, requestId: res.locals.requestId, metadata: { source, reason } });
    else audit?.activity({ action, outcome: "denied", source, actor });
  };
  // Resolves true when the success event is durable (or no durable recorder is configured).
  const succeeded = async (res, action, actor) => {
    if (!record) {
      audit?.activity({ action, source: "oidc", actor });
      return true;
    }
    return Boolean(await record({ action, outcome: "success", actor, requestId: res.locals.requestId, metadata: { source: "oidc" } }));
  };
  let configPromise;

  async function config() {
    if (!configPromise) {
      configPromise = oidc.discovery(issuerUrl, clientId, clientSecret || undefined, undefined, {
        execute: [...(allowLoopbackOIDCForTests ? [oidc.allowInsecureRequests] : []), oidc.enableNonRepudiationChecks],
        timeout: 8,
      }).catch((error) => { configPromise = undefined; throw error; });
    }
    return configPromise;
  }
  // #178 HA-02 (N1): the library checks exp and nbf against Date.now() + clockSkew. On a database clock the skew is the
  // measured offset (database time minus this host's Date.now), so a skewed host neither refuses a live token nor
  // accepts an expired one; the 30 s tolerance is unchanged. The client is frozen, so a skewed configuration is a copy
  // of the discovered one (same server metadata, client, hooks and JWKS cache), kept for the last offset used.
  let skewed;
  async function configAt(skewSeconds) {
    const base = await config();
    if (!skewSeconds) return base;
    if (skewed?.base !== base || skewed.skewSeconds !== skewSeconds) {
      const copy = new oidc.Configuration(base.serverMetadata(), clientId, { ...base.clientMetadata(), [oidc.clockSkew]: skewSeconds });
      if (allowLoopbackOIDCForTests) oidc.allowInsecureRequests(copy);
      oidc.enableNonRepudiationChecks(copy);
      copy.timeout = base.timeout;
      const jwks = oidc.getJwksCache(base);
      if (jwks) oidc.setJwksCache(copy, jwks);
      skewed = { base, skewSeconds, config: copy };
    }
    return skewed.config;
  }

  // Expired rows are never returned (the expiry sweep removes them). A storage failure is "no session".
  async function session(req) {
    const id = readCookie(req, "__Host-vet-staff");
    if (!id) return null;
    const entry = await store.get("staff_sessions", staffSessionKey(id)).catch(() => null);
    if (!entry) return null;
    // A durable session outlives restarts, so it is re-checked against the current staff mapping on every use:
    // removing (or re-roling) a subject ends its sessions at once, as a restart used to.
    const actor = identity.staff(entry.data.subject);
    if (!actor || actor.id !== entry.data.actor?.id || actor.role !== entry.data.actor?.role) return null;
    return { id, actor };
  }

  async function login(req, res) {
    const busy = () => res.set("Cache-Control", "no-store").status(503).send("Authentication temporarily unavailable");
    try {
      if (await store.count("oidc_states") >= 1000 || await store.count("staff_sessions") >= MAX_SESSIONS) return busy();
    } catch {
      return busy();
    }
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const verifier = oidc.randomPKCECodeVerifier();
    const challengePromise = oidc.calculatePKCECodeChallenge(verifier);
    return challengePromise.then(async (challenge) => {
      await store.put("oidc_states", { id: oidcStateKey(state), data: sealOidcState(state, { nonce, verifier }), expiresAt: now() + STATE_TTL_MS });
      const authorization = oidc.buildAuthorizationUrl(await config(), {
        redirect_uri: redirectUrl.href, response_type: "code", scope: "openid profile email",
        code_challenge: challenge, code_challenge_method: "S256", state, nonce,
      });
      res.set("Cache-Control", "no-store");
      res.append("Set-Cookie", `__Host-vet-oidc=${state}; Max-Age=300${COOKIE_FLAGS}`);
      res.redirect(302, authorization.href);
    }).catch(() => res.set("Cache-Control", "no-store").status(503).send("Authentication temporarily unavailable"));
  }

  async function callback(req, res) {
    res.set("Cache-Control", "no-store");
    const state = req.query.state;
    // One-time use before remote token exchange: the take is atomic across every replica, so a replayed callback
    // finds nothing. An unexpired row is taken (and so spent) even when the callback itself is refused.
    let pending = null;
    if (typeof state === "string" && state.length <= 256 && readCookie(req, "__Host-vet-oidc") === state) {
      const row = await store.take("oidc_states", oidcStateKey(state)).catch(() => null);
      const secret = row && openOidcState(state, row.data);
      if (secret) pending = { state, ...secret };
    }
    if (!pending || req.query.error || typeof req.query.code !== "string") {
      await denied(res, "oidc_callback", "oidc", "callback");
      res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
      return res.status(401).send("Sign-in could not be verified");
    }
    try {
      const currentUrl = new URL(redirectUrl.href);
      currentUrl.search = new URLSearchParams(Object.entries(req.query).filter(([, v]) => typeof v === "string")).toString();
      // #178 HA-02 (F2, N1): token times are checked, and the session capped, on the state's clock (database time),
      // read before validation so the library is given the same time.
      const before = Date.now();
      const at = await store.clock().catch(() => null);
      if (at === null) {
        res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
        return unavailable(res);
      }
      const skewSeconds = store.clockSource === "database" ? Math.round((at - (before + Date.now()) / 2) / 1000) : 0;
      const tokens = await oidc.authorizationCodeGrant(await configAt(skewSeconds), currentUrl, {
        pkceCodeVerifier: pending.verifier, expectedState: pending.state, expectedNonce: pending.nonce,
      });
      const claims = tokens.claims();
      const actor = identity.staff(claims.sub);
      // The library only type-checks iat: one issued beyond the clock tolerance in the future is refused here.
      const issuedInFuture = !Number.isFinite(claims.iat) || claims.iat * 1000 > at + CLOCK_TOLERANCE_MS;
      if (!actor || claims.iss !== issuerUrl.href || !Number.isFinite(claims.exp) || claims.exp * 1000 <= at || issuedInFuture) throw new Error("Unmapped staff identity");
      if (!await succeeded(res, "staff_login", actor)) {
        res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
        return unavailable(res);
      }
      const id = randomBytes(32).toString("base64url");
      const lifetimeMs = Math.min(SESSION_TTL_MS, claims.exp * 1000 - at);
      try {
        await store.put("staff_sessions", { id: staffSessionKey(id), data: { actor, subject: claims.sub }, ttlMs: SESSION_TTL_MS, notAfter: claims.exp * 1000 });
      } catch {
        res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
        return unavailable(res);
      }
      res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
      res.append("Set-Cookie", `__Host-vet-staff=${id}; Max-Age=${Math.max(1, Math.floor(lifetimeMs / 1000))}${COOKIE_FLAGS}`);
      res.redirect(302, "/");
    } catch {
      await denied(res, "oidc_callback", "oidc", "credential");
      res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
      res.status(401).send("Sign-in could not be verified");
    }
  }

  async function authenticate(req, res, next) {
    const current = await session(req);
    if (current) {
      res.locals.actor = current.actor;
      res.locals.authSessionId = current.id;
      return next();
    }
    if (res.locals.machineClient) {
      res.locals.actor = identity.machine(res.locals.machineClient);
      return next();
    }
    await denied(res, "api_access", "http", "session");
    res.set("Cache-Control", "no-store").set("WWW-Authenticate", "OIDC").status(401).json({ error: "Staff sign-in required" });
  }

  // The session ends even when its logout event cannot be written; the client is told
  // with a generic 503 so the missing evidence is not silent.
  async function logout(req, res) {
    const current = await session(req);
    let removed = true;
    if (current) removed = await store.remove("staff_sessions", staffSessionKey(current.id)).then(() => true, () => false);
    const recorded = current ? await succeeded(res, "staff_logout", current.actor) : true;
    res.set("Cache-Control", "no-store");
    res.append("Set-Cookie", clearCookie("__Host-vet-staff"));
    if (!recorded || !removed) return res.status(503).json({ error: "Service temporarily unavailable" });
    res.status(200).json({ status: "signed-out" });
  }

  return { enabled: true, login, callback, authenticate, logout, async actorFor(req) { return (await session(req))?.actor ?? identity.anonymous(); } };
}
