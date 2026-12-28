import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const probePaths = new Set(["/health", "/readyz", "/livez"]);
// audit-read / audit-export (#19) are explicit tenant audit-history scopes; no other scope implies them.
// metrics-read (#186) is the explicit operational metrics scrape scope; no other scope implies it either.
const scopes = new Set(["read", "contact", "chat", "upload", "propose", "approval", "assignment", "audit-read", "audit-export", "metrics-read"]);
const digest = (token) => createHash("sha256").update(token).digest();
const MAX_MACHINE_CLIENTS = 256;
const MAX_EXPIRY_SECONDS = 253402300799; // 9999-12-31T23:59:59Z

function authority(value) {
  const match = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?$/i.exec(value ?? "");
  if (!match || Number(match[2]) > 65535) throw new Error("Invalid authority");
  let host = match[1].toLowerCase();
  const labels = host.split(".");
  if (host.startsWith("[")) {
    if (isIP(host.slice(1, -1)) !== 6) throw new Error("Invalid IPv6 authority");
    host = new URL(`http://${host}`).hostname;
  } else if (host.length > 253 || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    (isIP(host) !== 4 && /^(?:[0-9]+|0x[0-9a-f]+)$/i.test(labels.at(-1)))) {
    throw new Error("Invalid host authority");
  }
  return { host, port: match[2] };
}

function parseOrigin(value, rootSlash = false) {
  const match = /^(https?):\/\/([^/?#]+)(\/?)$/i.exec(value);
  if (!match || (!rootSlash && match[3])) throw new Error("Invalid HTTP origin");
  const scheme = match[1].toLowerCase();
  const { host, port } = authority(match[2]);
  const defaultPort = scheme === "https" ? "443" : "80";
  const canonical = port && port !== defaultPort ? `${host}:${port}` : host;
  return { value: `${scheme}://${canonical}`, authorities: port && port !== defaultPort ? [canonical] : [host, `${host}:${defaultPort}`] };
}

function entries(value, name) {
  if (value === undefined || value === "") return [];
  const parts = value.split(",").map((item) => item.trim());
  if (parts.some((item) => !item)) throw new Error(`Invalid ${name} list`);
  return parts;
}

function isForwardedBasic(authorization) {
  const value = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(authorization ?? "")?.[1];
  if (!value) return false;
  const decoded = Buffer.from(value, "base64");
  return decoded.toString("base64") === value && decoded.includes(58); // ":" separates user and password.
}

export function readMachineClients(raw, { requireExpiry = false } = {}) {
  if (!raw) return [];
  try {
    const values = JSON.parse(raw);
    if (!Array.isArray(values) || values.length > MAX_MACHINE_CLIENTS) throw new Error();
    const seen = new Set();
    const perId = new Map();
    return values.map(({ id, sha256, permissions, exp }) => {
      if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(id) ||
        typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) || seen.has(sha256) ||
        !Array.isArray(permissions) || !permissions.length || permissions.some((scope) => !scopes.has(scope))) throw new Error();
      if ((requireExpiry || exp !== undefined) &&
        (!Number.isSafeInteger(exp) || exp < 0 || exp > MAX_EXPIRY_SECONDS)) throw new Error();
      const count = (perId.get(id) ?? 0) + 1;
      if (count > 2) throw new Error();
      perId.set(id, count);
      seen.add(sha256);
      return { id, digest: Buffer.from(sha256, "hex"), permissions: new Set(permissions), exp };
    });
  } catch {
    throw new Error("VET_API_CLIENTS must contain up to 256 records with client IDs (two records per ID), unique SHA-256 digests, valid permissions and exp in whole Unix seconds (required in production)");
  }
}

// recordDenial (optional) durably records a denial and emits its diagnostic; it must
// never reject. Without it, denials only reach the diagnostic audit logger.
export function createRequestGuard({ env = process.env, audit, anonymousActor, machineActor, recordDenial, now = Date.now } = {}) {
  const listenHost = env.HOST ?? "127.0.0.1";
  const listenPort = env.PORT;
  const originMap = new Map();
  const configured = entries(env.ALLOWED_ORIGINS, "ALLOWED_ORIGINS");
  const legacy = entries(env.ALLOWED_HOSTS, "ALLOWED_HOSTS");
  if (!configured.length && !legacy.length && !["127.0.0.1", "::1"].includes(listenHost)) {
    throw new Error("ALLOWED_ORIGINS is required for a non-loopback listener");
  }
  try {
    for (const entry of [...configured, ...legacy.map((host) => `https://${host}`)]) {
      const origin = parseOrigin(entry, true);
      for (const host of origin.authorities) {
        if (originMap.has(host) && originMap.get(host) !== origin.value) throw new Error();
        originMap.set(host, origin.value);
      }
    }
  } catch {
    throw new Error("ALLOWED_ORIGINS and ALLOWED_HOSTS must define valid, unambiguous authorities");
  }
  const probes = new Set(entries(env.HEALTH_HOSTS, "HEALTH_HOSTS").map((value) => {
    const { host, port } = authority(value);
    return port ? `${host}:${port}` : host;
  }));
  const clients = readMachineClients(env.VET_API_CLIENTS, { requireExpiry: env.VET_MODE === "production" });
  const denied = async (res, action, actor, reason, status) => {
    if (recordDenial) await recordDenial({ action, outcome: "denied", actor, requestId: res.locals.requestId, metadata: { source: "http", reason, ...(status ? { status } : {}) } });
    else audit?.activity({ action, outcome: "denied", source: "http", actor });
  };
  // The denial is awaited before responding; a failed audit write never turns a denial into access.
  const deny = async (res, reason, actor = anonymousActor?.()) => {
    await denied(res, "request_guard", actor, reason);
    return res.set("Cache-Control", "no-store").status(403).json({ error: "Request not allowed" });
  };

  async function checkHost(req, res, next) {
    const hosts = req.headersDistinct.host ?? [];
    if (hosts.length !== 1 || !req.url.startsWith("/") || req.url.startsWith("//")) return deny(res, "host");
    let parsed;
    try { parsed = authority(hosts[0]); } catch { return deny(res, "host"); }
    const { host, port } = parsed;
    const key = port ? `${host}:${port}` : host;
    const localPort = String(listenPort ?? req.socket.localPort);
    const isProbe = ["GET", "HEAD"].includes(req.method) && probePaths.has(req.url);
    if (originMap.has(key)) {
      res.locals.origin = originMap.get(key);
    } else if (!configured.length && ["127.0.0.1", "::1"].includes(listenHost) &&
      (listenHost === "::1" ? host === "[::1]" : host === "127.0.0.1" || host === "localhost") &&
      (port ?? "80") === localPort) {
      res.locals.origin = `http://${host}${localPort === "80" ? "" : `:${localPort}`}`;
    } else if (!(isProbe && (probes.has(key) || (host === "127.0.0.1" && (port ?? "80") === localPort)))) {
      return deny(res, "host");
    }
    if (isProbe) res.set("Cache-Control", "no-store");
    next();
  }

  async function checkApi(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (req.method === "OPTIONS" || !res.locals.origin) return deny(res, "origin");
    const names = ["origin", "referer", "sec-fetch-site", "x-requested-with", "authorization"];
    if (names.some((name) => (req.headersDistinct[name]?.length ?? 0) > 1)) return deny(res, "headers");
    const { origin, referer, "sec-fetch-site": site, authorization } = req.headers;
    const read = req.method === "GET" || req.method === "HEAD";
    try {
      if (origin !== undefined && parseOrigin(origin).value !== res.locals.origin) return deny(res, "origin");
      if (referer !== undefined) {
        const source = /^(https?:\/\/[^/?#]+)(?:[/?][^#]*)?$/i.exec(referer);
        if (!source || parseOrigin(source[1]).value !== res.locals.origin) return deny(res, "origin");
      }
    } catch {
      return deny(res, "origin");
    }
    if (site !== undefined && site !== "same-origin") return deny(res, "origin");

    // Some ingress proxies forward browser Basic credentials after authenticating
    // them. They carry no authority here and still require the browser checks.
    if (authorization !== undefined && !isForwardedBasic(authorization)) {
      const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/i.exec(authorization)?.[1];
      const hash = token && digest(token);
      const matches = hash ? clients.filter((client) => timingSafeEqual(client.digest, hash)) : [];
      const client = matches[0];
      const expired = client?.exp !== undefined && now() >= client.exp * 1000;
      if (!client || expired) {
        await denied(res, "machine_authentication", anonymousActor?.(), expired ? "credential_expired" : "credential");
        return res.set("WWW-Authenticate", "Bearer").status(401).json({ error: "Valid client credential required" });
      }
      res.locals.machineClient = client;
    } else if (req.headers["x-requested-with"] !== "vet-agent" ||
      (origin === undefined && referer === undefined && !(read && site === "same-origin"))) {
      return deny(res, "headers");
    }

    if (!read && !req.is("application/json")) {
      const client = res.locals.machineClient;
      await denied(res, "request_rejected", client ? machineActor?.(client) : anonymousActor?.(), "invalid_request", 415);
      return res.status(415).json({ error: "Expected application/json" });
    }
    next();
  }

  function allowMachine(...permissions) {
    return async (_req, res, next) => {
      const client = res.locals.machineClient;
      if (client && !permissions.some((scope) => client.permissions.has(scope))) return deny(res, "scope", machineActor?.(client));
      next();
    };
  }
  return { checkHost, checkApi, allowMachine, credentialClients: clients.map(({ exp }) => ({ exp })) };
}
