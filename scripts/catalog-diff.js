#!/usr/bin/env node
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { diffCatalogs, renderCatalogDiff } from "../lib/rx/catalogDiff.js";

export async function catalogDiffCli(args = process.argv.slice(2)) {
  const [oldPath, newPath, ...flags] = args;
  if (!oldPath || !newPath || (flags.length && (flags.length !== 2 || flags[0] !== "--out"))) throw Error("Usage: catalog-diff.js <old> <new> [--out dir]");
  const [old, next] = await Promise.all([oldPath, newPath].map(async (file) => JSON.parse(await fs.readFile(file, "utf8"))));
  const diff = diffCatalogs(old, next);
  const outputDir = flags[1] ?? process.cwd();
  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(path.join(outputDir, "catalog-diff.json"), JSON.stringify(diff, null, 2) + "\n");
  await fs.writeFile(path.join(outputDir, "catalog-diff.md"), renderCatalogDiff(diff));
  return diff;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  catalogDiffCli().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
