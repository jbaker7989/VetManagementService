// #69: JSON Schema snapshots of the tools the agent and MCP clients see (test/fixtures/tool-schemas/*.json).
// A difference fails with a line diff; an intentional change is re-recorded with UPDATE_TOOL_SCHEMAS=1.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TOOL_SCHEMA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/tool-schemas");
export const UPDATE_INSTRUCTION =
  "If this change is intentional, re-record with UPDATE_TOOL_SCHEMAS=1 npm test and explain the difference in the PR.";

// Stable text: plain JSON (no TypeBox symbols), object keys sorted, two-space indent, trailing newline.
export function canonicalSchema(value) {
  const sort = (v) => Array.isArray(v) ? v.map(sort)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]))
      : v;
  return `${JSON.stringify(sort(JSON.parse(JSON.stringify(value))), null, 2)}\n`;
}

// Minimal line diff (longest common subsequence): "- " lines are only in the snapshot, "+ " only in the actual schema.
export function lineDiff(expected, actual) {
  const a = expected.split("\n"), b = actual.split("\n");
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) out.push(`+ ${b[j++]}`);
    else out.push(`- ${a[i++]}`);
  }
  return out.join("\n");
}

export function snapshotMismatch(name, expectedText, actualText) {
  return `Tool schema snapshot ${name}.json differs from the schema the tools now produce:\n` +
    `${lineDiff(expectedText, actualText)}\n${UPDATE_INSTRUCTION}`;
}

export function matchToolSchemaSnapshot(name, schema, { dir = TOOL_SCHEMA_DIR, update = process.env.UPDATE_TOOL_SCHEMAS === "1" } = {}) {
  const file = path.join(dir, `${name}.json`);
  const actual = canonicalSchema(schema);
  if (update) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  assert.ok(existsSync(file), `Tool schema snapshot ${path.relative(process.cwd(), file)} is missing. ${UPDATE_INSTRUCTION}`);
  const expected = readFileSync(file, "utf8");
  if (expected !== actual) assert.fail(snapshotMismatch(name, expected, actual));
}
