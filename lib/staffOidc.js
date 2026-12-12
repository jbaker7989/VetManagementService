import { randomBytes } from "node:crypto";
import * as oidc from "openid-client";

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const STATE_TTL_MS = 5 * 60 * 1000;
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

export function createStaffOidc({ env = process.env, identity, audit, allowLoopbackOIDCForTests = false, now = Date.now } = {}) {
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
  const states = new Map();
  const sessions = new Map();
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

  function session(req) {
    const id = readCookie(req, "__Host-vet-staff");
    const entry = id && sessions.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= now()) { sessions.delete(id); return null; }
    return { id, actor: entry.actor };
  }

  function login(req, res) {
    for (const [key, entry] of states) if (entry.expiresAt <= now()) states.delete(key);
    for (const [key, entry] of sessions) if (entry.expiresAt <= now()) sessions.delete(key);
    if (states.size >= 1000) return res.set("Cache-Control", "no-store").status(503).send("Authentication temporarily unavailable");
    if (sessions.size >= MAX_SESSIONS) return res.set("Cache-Control", "no-store").status(503).send("Authentication temporarily unavailable");
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const verifier = oidc.randomPKCECodeVerifier();
    const challengePromise = oidc.calculatePKCECodeChallenge(verifier);
    return challengePromise.then(async (challenge) => {
      states.set(state, { state, nonce, verifier, expiresAt: now() + STATE_TTL_MS });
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
    const pending = typeof state === "string" && readCookie(req, "__Host-vet-oidc") === state ? states.get(state) : null;
    if (!pending || pending.expiresAt <= now() || req.query.error || typeof req.query.code !== "string") {
      if (typeof state === "string") states.delete(state);
      audit?.activity({ action: "oidc_callback", outcome: "denied", source: "oidc", actor: identity.anonymous() });
      res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
      return res.status(401).send("Sign-in could not be verified");
    }
    states.delete(state); // One-time use before remote token exchange.
    try {
      const currentUrl = new URL(redirectUrl.href);
      currentUrl.search = new URLSearchParams(Object.entries(req.query).filter(([, v]) => typeof v === "string")).toString();
      const tokens = await oidc.authorizationCodeGrant(await config(), currentUrl, {
        pkceCodeVerifier: pending.verifier, expectedState: pending.state, expectedNonce: pending.nonce,
      });
      const claims = tokens.claims();
      const actor = identity.staff(claims.sub);
      if (!actor || claims.iss !== issuerUrl.href || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now()) throw new Error("Unmapped staff identity");
      const id = randomBytes(32).toString("base64url");
      const expiresAt = Math.min(now() + SESSION_TTL_MS, claims.exp * 1000);
      sessions.set(id, { actor, expiresAt });
      audit?.activity({ action: "staff_login", source: "oidc", actor });
      res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
      res.append("Set-Cookie", `__Host-vet-staff=${id}; Max-Age=${Math.max(1, Math.floor((expiresAt - now()) / 1000))}${COOKIE_FLAGS}`);
      res.redirect(302, "/");
    } catch {
      audit?.activity({ action: "oidc_callback", outcome: "denied", source: "oidc", actor: identity.anonymous() });
      res.append("Set-Cookie", clearCookie("__Host-vet-oidc"));
      res.status(401).send("Sign-in could not be verified");
    }
  }

  function authenticate(req, res, next) {
    const current = session(req);
    if (current) {
      res.locals.actor = current.actor;
      res.locals.authSessionId = current.id;
      return next();
    }
    if (res.locals.machineClient) {
      res.locals.actor = identity.machine(res.locals.machineClient);
      return next();
    }
    res.set("Cache-Control", "no-store").set("WWW-Authenticate", "OIDC").status(401).json({ error: "Staff sign-in required" });
    audit?.activity({ action: "api_access", outcome: "denied", source: "http", actor: identity.anonymous() });
  }

  function logout(req, res) {
    const current = session(req);
    if (current) sessions.delete(current.id);
    if (current) audit?.activity({ action: "staff_logout", source: "oidc", actor: current.actor });
    res.set("Cache-Control", "no-store");
    res.append("Set-Cookie", clearCookie("__Host-vet-staff"));
    res.status(200).json({ status: "signed-out" });
  }

  return { enabled: true, login, callback, authenticate, logout, actorFor(req) { return session(req)?.actor ?? identity.anonymous(); } };
}
