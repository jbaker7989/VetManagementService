import { validateRosterStaffLinks } from "./veterinarians.js";
import { createClinicIdentity } from "./clinicIdentity.js";
import { productionStorageProblems } from "./storage/config.js";
import { readMachineClients } from "./requestGuard.js";
import net from "node:net";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SETTINGS_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent-home", "settings.json");

const privateRanges = new net.BlockList();
privateRanges.addSubnet("127.0.0.0", 8);
privateRanges.addSubnet("10.0.0.0", 8);
privateRanges.addSubnet("172.16.0.0", 12);
privateRanges.addSubnet("192.168.0.0", 16);
privateRanges.addAddress("::1", "ipv6");
privateRanges.addSubnet("fc00::", 7, "ipv6");

function isPrivateHost(host) {
  const family = net.isIP(host);
  return family !== 0 && privateRanges.check(host, family === 4 ? "ipv4" : "ipv6");
}

// Defaults to loopback; binding anything reachable beyond the LAN (wildcard,
// public IP, or an unclassifiable hostname) needs an explicit opt-in.
export function resolveListenHost(env = process.env) {
  const host = env.HOST ?? "127.0.0.1";
  const family = net.isIP(host);
  if (!family || host.includes("%")) throw new Error("HOST must be an IP address without a scope");
  const normalized = family === 6 ? new URL(`http://[${host}]`).hostname.slice(1, -1) : host;
  if (normalized.startsWith("::ffff:")) throw new Error("HOST must not be an IPv4-mapped IPv6 address");
  if (!isPrivateHost(host) && env.ALLOW_PUBLIC_BIND !== "true") {
    throw new Error(
      `Refusing to bind to "${host}": it may be reachable from the public internet, and this app has no login. ` +
        "Use a loopback or private-network address, or set ALLOW_PUBLIC_BIND=true if a proxy restricts access.",
    );
  }
  return normalized;
}

export function resolveListenPort(env = process.env) {
  const value = env.PORT ?? "3000";
  if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65535) {
    throw new Error("PORT must be a decimal TCP port from 1 to 65535");
  }
  return Number(value);
}

export function assertSafeAgentSettings(settingsPath = SETTINGS_PATH) {
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  if (settings.defaultProjectTrust === "always") {
    throw new Error(`${settingsPath} must not set defaultProjectTrust to "always".`);
  }
}

// Called during app construction, before any listener can serve a clinic.
export function assertPrescriberLinks({ veterinarians, env = process.env }) {
  if (!env.VET_CLINIC_ID) return;
  if (veterinarians.listSync) validateRosterStaffLinks(veterinarians.listSync(), env);
}

// #190 K1: the operating mode. This is the only parser of VET_MODE; other modules call operatingMode().
export const OPERATING_MODES = Object.freeze(["development", "production"]);
export const DEVELOPMENT_WARNING = "VetScribe is running in DEVELOPMENT mode: not for real clinic data";
// Value-free and meant for operators (K3: expose).
const modeError = (message) => Object.assign(new Error(message), { expose: true, code: "VET_MODE_INVALID" });

// Strict by default: a missing or blank value refuses. `fallback` (one of the modes) applies only to a missing value,
// for in-process construction (createApp in tests: development) and the separately started MCP server (production).
export function operatingMode(env = process.env, { fallback } = {}) {
  if (fallback !== undefined && !OPERATING_MODES.includes(fallback)) throw new Error("operatingMode fallback must be development or production");
  const value = env.VET_MODE;
  if (value === undefined || value === "") {
    if (fallback) return fallback;
    throw modeError("VET_MODE is required: set it to development or production");
  }
  if (!OPERATING_MODES.includes(value)) throw modeError("VET_MODE must be development or production");
  return value;
}

// F4: the mode of an app or gate built in-process (createApp, the approval and prescriber gates). A missing VET_MODE is
// development only under the Node test runner (it sets NODE_TEST_CONTEXT in each test process); for any other
// embedder it is production, which then needs the full staff identity configuration.
export function embeddedMode(env = process.env, runner = process.env) {
  return operatingMode(env, { fallback: runner.NODE_TEST_CONTEXT ? "development" : "production" });
}

const blank = (value) => typeof value !== "string" || !value.trim();

// #208 DEP-03: unscoped MCP direct writes are removed. Every MCP write needs a clinic identity and the staff approval
// gate (#78), in every mode. Both texts are value-free and name the replacement (K3: expose).
export const MCP_WRITE_NEEDS_CLINIC = "MCP writes need a clinic identity: set VET_CLINIC_ID and VET_MCP_INTEGRATION_ID so each " +
  "change goes to staff approval as a clinic-scoped proposal (see agent-home/mcp/SKILL.md). Nothing was saved.";
export const MCP_DIRECT_WRITES_REMOVED = "VET_MCP_DIRECT_WRITES has been removed and is ignored: MCP writes go to staff approval as " +
  "clinic-scoped proposals (set VET_CLINIC_ID, VET_MCP_INTEGRATION_ID, VET_MCP_API_URL and VET_MCP_API_TOKEN; see agent-home/mcp/SKILL.md)";
// Any non-blank value, "false" included: the variable no longer does anything, so setting it at all is a mistake to report.
export const mcpDirectWritesSet = (env = process.env) => !blank(env.VET_MCP_DIRECT_WRITES);

// Every reason production cannot start, in a fixed order, naming variables only (never their values).
// Development needs none of them, so it has no problems.
export function productionProblems(env = process.env) {
  const problems = [];
  if (operatingMode(env) !== "production") return problems;
  const problem = (variable, message) => problems.push({ variable, message: `${variable} ${message}` });
  let clinicValid = false;
  if (blank(env.VET_CLINIC_ID)) problem("VET_CLINIC_ID", "is required");
  else {
    try { createClinicIdentity({ VET_CLINIC_ID: env.VET_CLINIC_ID }); clinicValid = true; } catch { problem("VET_CLINIC_ID", "must be a stable clinic identifier"); }
  }
  for (const variable of ["VET_OIDC_ISSUER", "VET_OIDC_CLIENT_ID", "VET_OIDC_REDIRECT_URI"]) {
    if (blank(env[variable])) problem(variable, "is required for staff sign-in");
  }
  // The staff map is checked on its own: with a missing or invalid clinic ID a stand-in clinic validates its shape.
  let members = null;
  try { members = JSON.parse(env.VET_STAFF_MEMBERS ?? ""); } catch { /* reported below */ }
  if (blank(env.VET_STAFF_MEMBERS)) problem("VET_STAFF_MEMBERS", "is required: a non-empty staff map");
  else if (!Array.isArray(members) || members.length === 0) problem("VET_STAFF_MEMBERS", "must be a non-empty staff map");
  else {
    try {
      createClinicIdentity({ VET_CLINIC_ID: clinicValid ? env.VET_CLINIC_ID : "clinic", VET_STAFF_MEMBERS: env.VET_STAFF_MEMBERS });
    } catch { problem("VET_STAFF_MEMBERS", "must map unique OIDC subjects to staff IDs and valid roles"); }
  }
  try { readMachineClients(env.VET_API_CLIENTS, { requireExpiry: true }); }
  catch (error) { problems.push({ variable: "VET_API_CLIENTS", message: error.message }); }
  return problems;
}

// Process start-up (server.js start()): returns the mode, or throws one exposed error listing every problem.
// #211: `storage: true` (the startup guard and start()) adds the production storage policy (PostgreSQL only) to the
// same refusal. Without it the check is #190's staff identity only, for createApp, whose storage is injected or is
// the process store that configuredAuthority() already checked.
export function assertOperatingMode(env = process.env, { storage = false } = {}) {
  const mode = operatingMode(env);
  const problems = productionProblems(env);
  if (storage && mode === "production") problems.push(...productionStorageProblems(env));
  if (problems.length) {
    throw Object.assign(new Error(`Production mode refuses to start: ${problems.map((p) => p.message).join("; ")}`),
      { expose: true, code: "PRODUCTION_NOT_CONFIGURED", variables: problems.map((p) => p.variable) });
  }
  return mode;
}
