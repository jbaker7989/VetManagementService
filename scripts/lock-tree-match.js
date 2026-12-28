// Round 25 validation V2: may the previous release's worktree reuse the candidate's node_modules
// (scripts/compat-previous-release.sh, VET_COMPAT_REUSE_NODE_MODULES=1)? Only when both lockfiles install the same
// package tree. The root entry ("") is the project's own manifest, not an installed package, so a direct dependency
// added for a package already installed at the same version changes nothing that reuse depends on.
// Usage: node scripts/lock-tree-match.js <previous package-lock.json> <candidate package-lock.json>
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

// The first lockfile location whose installed package differs, "lockfileVersion", or null when the trees are the same.
export function installedTreeDifference(previous, candidate) {
  if (previous.lockfileVersion !== candidate.lockfileVersion) return "lockfileVersion";
  const installed = (lock) => Object.entries(lock.packages ?? {}).filter(([location]) => location !== "");
  const a = new Map(installed(previous));
  const b = new Map(installed(candidate));
  for (const location of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    if (!isDeepStrictEqual(a.get(location), b.get(location))) return location;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [previous, candidate] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8")));
  const difference = installedTreeDifference(previous, candidate);
  if (difference) {
    console.error(`installed package trees differ at ${difference}; node_modules cannot be reused`);
    process.exitCode = 1;
  }
}
