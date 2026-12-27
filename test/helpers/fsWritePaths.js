import { readlinkSync, realpathSync } from "node:fs";
import path from "node:path";

// Resolve the closest existing ancestor too, so destinations need not exist yet.
// Keep ".." intact until after resolving links in the parent.
export function canonicalPath(value, { followLeaf = true, links = 0 } = {}) {
  if (links >= 40) return path.resolve(value);
  if (followLeaf) {
    try {
      return realpathSync.native(value);
    } catch {
      // A dangling symlink can be the target of a write that creates its referent.
      try {
        const link = readlinkSync(value);
        const target = path.isAbsolute(link) ? link : `${path.dirname(value)}${path.sep}${link}`;
        return canonicalPath(target, { links: links + 1 });
      } catch {
        // Try the parent below.
      }
    }
  }
  const parent = path.dirname(value);
  return parent === value ? parent : path.resolve(canonicalPath(parent, { links }), path.basename(value));
}

export function isWithin(directory, target) {
  const relative = path.relative(directory, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}
