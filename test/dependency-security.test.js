// #67 unit: the committed production dependency graph (package-lock.json) must exclude every version
// affected by the advisories that a compatible `npm audit fix` (no --force) resolves, package.json ranges
// stay aligned with the lockfile, and every direct dependency still resolves inside its declared range.
//
// CURRENT_ADVISORIES are the exact per-advisory vulnerable ranges reported by `npm audit --omit=dev --json`
// on current main 0a342a7 (specs/batch-37-40-67/evidence/baseline-audit.json). PRIOR_ADVISORIES were fixed
// on main before this story (they were the df68396 targets) and stay as regression guards. RESIDUAL is the
// only advisory left without a compatible fix; it may disappear, but no new residual may appear.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

// [package, advisory, vulnerable range as printed by npm audit]
const CURRENT_ADVISORIES = [
  ["@modelcontextprotocol/sdk", "GHSA-22jm-h49p-29qw", ">=1.24.0 <1.32.0"],
  ["@modelcontextprotocol/sdk", "GHSA-46jr-4wx8-v453", ">=1.3.0 <1.32.0"],
  ["@modelcontextprotocol/sdk", "GHSA-rvq5-wwqv-78pq", ">=1.6.0 <1.32.0"],
  ["@modelcontextprotocol/sdk", "GHSA-f897-62hf-6gxq", ">=1.10.0 <1.30.1"],
  ["@modelcontextprotocol/sdk", "GHSA-6prh-2h8m-c8cw", "<1.32.0"],
  ["@modelcontextprotocol/sdk", "GHSA-6qxp-vccf-f47h", ">=1.12.0 <1.31.0"],
  ["body-parser", "GHSA-27r3-jxmh-p828", ">=2.0.0 <2.4.0"],
  ["fast-uri", "GHSA-qw65-cvwx-89v3", ">=3.0.0 <3.1.7"],
  ["fast-uri", "GHSA-58mr-gqgx-xq4g", "=3.1.6"],
  ["fast-uri", "GHSA-hrr3-gc8f-f4qj", ">=3.0.0 <3.1.8"],
  ["fast-uri", "GHSA-w74x-v6f9-j3xg", ">=3.0.0 <3.1.9"],
  ["fast-uri", "GHSA-xhq7-xmqj-769h", ">=3.0.0 <3.1.9"],
  ["fast-uri", "GHSA-wjr9-j795-jxcr", ">=3.1.3 <3.1.9"],
  ["fast-uri", "GHSA-333x-w4r6-6crp", ">=3.0.0 <3.1.9"],
  ["hono", "GHSA-hxh3-vqpv-xpqv", "<4.13.7"],
  ["hono", "GHSA-5r4p-p66f-jhc7", ">=4.12.4 <4.13.11"],
  ["hono", "GHSA-4m76-xfj5-7975", "<4.13.16"],
  ["hono", "GHSA-h7mg-cq63-vhpq", ">=4.1.4 <=4.13.15"],
  ["hono", "GHSA-46wx-v44x-9hh2", "<4.13.16"],
  ["hono", "GHSA-4h7h-rv7c-7m2v", ">=4.5.1 <=4.13.15"],
  ["hono", "GHSA-3gg2-335m-rxc6", ">=3.12.0 <=4.13.15"],
  ["hono", "GHSA-fchq-xxfc-3c5m", "<4.13.26"],
  ["@hono/node-server", "GHSA-rmxm-3fg6-px4f", ">=1.19.10 <2.1.3"],
  ["@hono/node-server", "GHSA-jpvv-r467-5p4w", ">=2.0.0 <2.1.6"],
  ["@hono/node-server", "GHSA-qv5m-9pm6-hqp3", ">=2.0.0 <2.1.6"],
  ["ip-address", "GHSA-j6r3-76f7-8jcv", "<=10.7.0"],
  ["ip-address", "GHSA-h3mg-xc3c-68pw", "<=10.7.0"],
  ["ip-address", "GHSA-rxp7-6hxx-x8q5", "<=10.7.3"],
  ["minimatch", "GHSA-3924-r96c-gp9w", ">=11.0.6 <=11.0.9"],
];
const PRIOR_ADVISORIES = [
  ["proxy-addr", "GHSA-jqcg-44mw-7w3h", ">=1.1.0 <=2.0.7"],
  ["qs", "GHSA-x5fp-wj9c-mxmx", ">=2.2.5 <=6.16.0"],
  ["ws", "GHSA-37g9-w4hg-h9qr", ">=8.0.0 <=8.22.2"],
  ["brace-expansion", "GHSA-q2hr-2g5m-vwhr", ">=4.0.0 <=5.0.11"],
  ["protobufjs", "GHSA-vr58-973w-rrxh", "<=7.6.5"],
];
// This residual applies only while pi-coding-agent pins semver 7.8.5 exactly. A compatible pi update can
// remove the residual, so the dependency guard must follow the lockfile instead of freezing that old version.
const RESIDUAL = [["node_modules/semver", "GHSA-rfgr-cjwv-66j6"]];
export const ADVISORIES = [...CURRENT_ADVISORIES, ...PRIOR_ADVISORIES, ["semver", "GHSA-rfgr-cjwv-66j6", ">=7.0.0 <7.8.6"]];

// Direct dependency inventory established by #67 and later approved updates. Keep the names stable while
// allowing Dependabot to advance versions; lockfile synchronization and semver compatibility are checked below.
const EXPECTED_DIRECT_DEPENDENCIES = {
  dependencies: [
    "@aws-sdk/client-s3", "@earendil-works/pi-coding-agent", "@modelcontextprotocol/sdk", "dotenv",
    "express", "openid-client", "pg", "typebox", "zod",
  ],
  devDependencies: ["@types/express", "@types/node", "acorn", "esbuild", "tsx", "typescript"],
};

function sameDependencyNames(actual, expected) {
  return ["dependencies", "devDependencies"].every((kind) =>
    JSON.stringify(Object.keys(actual[kind] ?? {}).sort()) === JSON.stringify(expected[kind].toSorted()));
}

export function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(version));
  if (!match) throw new Error(`unparseable version ${version}`);
  return { parts: match.slice(1, 4).map(Number), prerelease: match[4] ?? null };
}

export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if (x.parts[i] !== y.parts[i]) return x.parts[i] < y.parts[i] ? -1 : 1;
  if (x.prerelease === y.prerelease) return 0;
  if (x.prerelease === null) return 1; // a release sorts after its prereleases
  if (y.prerelease === null) return -1;
  return x.prerelease < y.prerelease ? -1 : 1;
}

// The comparator sets npm audit prints: space-separated >=, >, <=, <, = terms that must all hold.
export function inAdvisoryRange(version, range) {
  const terms = String(range).trim().split(/\s+/);
  if (!terms[0]) throw new Error("empty advisory range");
  return terms.every((term) => {
    const match = /^(>=|<=|>|<|=)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(term);
    if (!match) throw new Error(`unsupported advisory range term ${term}`);
    const order = compareVersions(version, match[2]);
    return { ">=": order >= 0, "<=": order <= 0, ">": order > 0, "<": order < 0, "=": order === 0 }[match[1]];
  });
}

// Exact pins and caret ranges are the only forms package.json uses.
export function satisfiesRange(version, range) {
  if (/^\d+\.\d+\.\d+$/.test(range)) return compareVersions(version, range) === 0;
  const caret = /^\^(\d+\.\d+\.\d+)$/.exec(range);
  if (!caret) throw new Error(`unsupported range ${range}`);
  const floor = parseVersion(caret[1]).parts;
  const got = parseVersion(version);
  if (got.prerelease || compareVersions(version, caret[1]) < 0) return false;
  if (floor[0] > 0) return got.parts[0] === floor[0];
  if (floor[1] > 0) return got.parts[0] === 0 && got.parts[1] === floor[1];
  return got.parts[0] === 0 && got.parts[1] === 0 && got.parts[2] === floor[2];
}

const nameOf = (location) => location.slice(location.lastIndexOf("node_modules/") + "node_modules/".length);
export const productionNodes = (packages) => Object.entries(packages)
  .filter(([location, node]) => location !== "" && !node.dev && !node.link)
  .map(([location, node]) => ({ location, name: node.name ?? nameOf(location), version: node.version }));

export function affectedNodes(nodes, advisories = ADVISORIES) {
  const found = [];
  for (const node of nodes) {
    for (const [name, id, range] of advisories) {
      if (node.name === name && inAdvisoryRange(node.version, range)) found.push({ location: node.location, version: node.version, id });
    }
  }
  return found;
}

export function documentedResiduals({ piPin, resolvedVersion }) {
  return piPin === "7.8.5" && resolvedVersion === "7.8.5" ?
    ["node_modules/semver@7.8.5 GHSA-rfgr-cjwv-66j6"] : [];
}

const unexpected = (affected) => affected.filter(({ location, id }) => !RESIDUAL.some(([where, which]) => where === location && which === id));
const describe = (affected) => affected.map(({ location, version, id }) => `${location}@${version} ${id}`);

test("67 unit: advisory range matching is exact at boundaries, prereleases and nested copies", () => {
  assert.equal(inAdvisoryRange("2.3.0", ">=2.0.0 <2.4.0"), true);
  assert.equal(inAdvisoryRange("2.4.0", ">=2.0.0 <2.4.0"), false, "the exclusive upper bound is the fix");
  assert.equal(inAdvisoryRange("1.99.0", ">=2.0.0 <2.4.0"), false, "below the inclusive lower bound");
  assert.equal(inAdvisoryRange("4.13.15", ">=4.1.4 <=4.13.15"), true, "inclusive upper bound");
  assert.equal(inAdvisoryRange("4.13.16", ">=4.1.4 <=4.13.15"), false);
  assert.equal(inAdvisoryRange("3.1.6", "=3.1.6"), true);
  assert.equal(inAdvisoryRange("3.1.7", "=3.1.6"), false);
  assert.equal(inAdvisoryRange("1.32.0-beta.1", "<1.32.0"), true, "a prerelease of the fixed version is still affected");
  assert.equal(inAdvisoryRange("10.7.10", "<=10.7.3"), false, "numeric, not lexical, ordering");
  assert.equal(inAdvisoryRange("0.0.1", "<1.32.0"), true, "open lower bound");
  assert.throws(() => inAdvisoryRange("1.0.0", "^1.0.0"), /unsupported advisory range term/);
  assert.throws(() => inAdvisoryRange("1.0.0", " "), /empty advisory range/);
  assert.throws(() => compareVersions("latest", "1.0.0"), /unparseable version/);
  assert.equal(satisfiesRange("1.11.0", "^1.10.0"), true, "a minor update stays inside a caret range");
  assert.equal(satisfiesRange("2.0.0", "^1.30.0"), false, "a major upgrade leaves the range");
  assert.equal(satisfiesRange("0.85.0", "^0.84.3"), false, "a 0.x minor bump is a breaking upgrade");
  assert.equal(satisfiesRange("3.1189.1", "3.1189.0"), false, "exact pins stay exact");
  assert.throws(() => satisfiesRange("1.0.0", "~1.0.0"), /unsupported range/);
  const nodes = productionNodes({
    "": { name: "root" },
    "node_modules/a/node_modules/hono": { version: "4.13.5" },
    "node_modules/hono": { version: "4.13.28" },
    "node_modules/devonly/node_modules/hono": { version: "4.0.0", dev: true },
    "node_modules/linked": { version: "0.0.1", link: true },
    "node_modules/b": { name: "@hono/node-server", version: "2.1.5" },
  });
  assert.deepEqual([...new Set(affectedNodes(nodes).map((node) => node.location))], ["node_modules/a/node_modules/hono", "node_modules/b"],
    "nested and aliased production copies are found; dev-only and linked nodes are not production");
});

test("67 unit: the semver residual disappears when pi-coding-agent releases its exact 7.8.5 pin", () => {
  const residual = ["node_modules/semver@7.8.5 GHSA-rfgr-cjwv-66j6"];
  assert.deepEqual(documentedResiduals({ piPin: "7.8.5", resolvedVersion: "7.8.5" }), residual);
  assert.deepEqual(documentedResiduals({ piPin: "7.8.5", resolvedVersion: "7.8.6" }), []);
  assert.deepEqual(documentedResiduals({ piPin: "7.8.6", resolvedVersion: "7.8.6" }), []);
  assert.deepEqual(documentedResiduals({ piPin: "7.8.5", resolvedVersion: "7.9.0" }), []);
});

test("67 unit AC1/AC2: the locked production graph resolves no version affected by a compatibly fixable advisory", () => {
  assert.equal(lock.lockfileVersion, 3);
  const nodes = productionNodes(lock.packages);
  for (const [name] of ADVISORIES) assert.ok(nodes.some((node) => node.name === name), `${name} is still in the production graph`);
  assert.deepEqual(describe(unexpected(affectedNodes(nodes))), [], "every compatibly fixable advisory is resolved in package-lock.json");
  const residual = describe(affectedNodes(nodes).filter((node) => !unexpected([node]).length));
  const piPin = lock.packages["node_modules/@earendil-works/pi-coding-agent"].dependencies.semver;
  const resolvedVersion = lock.packages["node_modules/semver"]?.version;
  assert.deepEqual(residual, documentedResiduals({ piPin, resolvedVersion }),
    `only the residual represented by pi-coding-agent's exact pin and the installed lockfile version may remain: ${residual}`);
  assert.deepEqual(RESIDUAL.length ? affectedNodes(nodes).filter(({ location, id }) =>
    RESIDUAL.some(([where, which]) => where === location && which === id)).map(({ location, version, id }) =>
    `${location}@${version} ${id}`) : [], residual);
});

test("67 unit AC1: dependency inventory guard allows version bumps but rejects added or removed direct dependencies", () => {
  const baseline = { dependencies: ["app", "fixed"], devDependencies: ["ts"] };
  const bumped = { dependencies: { app: "^2.0.0", fixed: "2.0.0" }, devDependencies: { ts: "^6.0.0" } };
  assert.equal(sameDependencyNames(bumped, baseline), true);
  assert.equal(sameDependencyNames({ ...bumped, dependencies: { app: "^2.0.0" } }, baseline), false);
  assert.equal(sameDependencyNames({ ...bumped, dependencies: { ...bumped.dependencies, extra: "^1.0.0" } }, baseline), false);
});

test("67 integration AC1: package manifest and lockfile stay synchronized across direct dependency updates", () => {
  assert.equal(sameDependencyNames(pkg, EXPECTED_DIRECT_DEPENDENCIES), true, "direct dependency inventory stays controlled while versions may be updated");
  const root = lock.packages[""];
  assert.deepEqual(root.dependencies, pkg.dependencies, "lockfile root is in sync with package.json");
  assert.deepEqual(root.devDependencies, pkg.devDependencies);
  assert.equal(lock.packages["node_modules/zod"].version.split(".")[0], "4", "zod stays on its current major");
  for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    const node = lock.packages[`node_modules/${name}`];
    assert.ok(node, `${name} is locked`);
    assert.ok(satisfiesRange(node.version, range), `${name}@${node.version} satisfies ${range} (no major upgrade)`);
  }
  for (const [location, node] of Object.entries(lock.packages)) {
    if (location === "" || node.link) continue;
    assert.match(node.resolved ?? "", /^https:\/\/registry\.npmjs\.org\//, `${location} resolves from the public registry`);
    assert.match(node.integrity ?? "", /^sha512-/, `${location} carries a sha512 integrity hash`);
  }
});

test("67 end-to-end AC1: installed direct dependency versions satisfy package.json ranges", () => {
  const installed = JSON.parse(execFileSync("npm", ["ls", "--json", "--depth=0"], { cwd: ROOT, encoding: "utf8" }));
  for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    const version = installed.dependencies?.[name]?.version;
    assert.ok(version, `${name} is installed`);
    assert.ok(satisfiesRange(version, range), `${name}@${version} satisfies ${range}`);
  }
});
