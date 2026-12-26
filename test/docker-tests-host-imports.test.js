// The CI docker job builds and runs the image without installing host node_modules, so files under
// test/docker/ must import only Node built-ins and dependency-free test helpers, never app modules.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const importsOf = (file) => [...readFileSync(file, "utf8").matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
const allowed = (spec) => spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../helpers/");

test("docker tests import no app modules or npm packages, because CI runs them without host node_modules", () => {
  const dir = path.join(root, "test/docker");
  const seen = new Set();
  const check = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of importsOf(file)) {
      assert.ok(allowed(spec) || file.includes(`${path.sep}helpers${path.sep}`) && spec.startsWith("node:"),
        `${path.relative(root, file)} imports ${spec}`);
      if (spec.startsWith(".")) check(path.resolve(path.dirname(file), spec));
    }
  };
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js"))) check(path.join(dir, name));
  assert.ok(seen.size > 1);
});
