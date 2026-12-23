#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseGreenBook } from "../../lib/rx/greenBook.js";

export async function importGreenBook({ from, url, asOf, previousCount = 0, fetchImpl = fetch, now = () => new Date() } = {}) {
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf) || new Date(`${asOf}T00:00:00Z`).toISOString().slice(0, 10) !== asOf) throw Error("Green Book needs an explicit source as-of date YYYY-MM-DD");
  if (!Number.isInteger(previousCount) || previousCount < 0) throw Error("Invalid previous Green Book record count");
  if ((!from && !url) || (from && url)) throw Error("Give exactly one Green Book CSV file or FDA URL");
  let raw;
  if (from) raw = await readFile(from);
  else {
    const target = new URL(url);
    if (target.protocol !== "https:" || !(target.hostname === "fda.gov" || target.hostname.endsWith(".fda.gov")) || target.username || target.password) throw Error("Green Book URL must be public HTTPS on FDA.gov");
    const response = await fetchImpl(target.href, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw Error(`Green Book download failed: HTTP ${response.status}`);
    raw = response.arrayBuffer ? Buffer.from(await response.arrayBuffer()) : Buffer.from(await response.text());
  }
  const parsed = parseGreenBook(raw.toString("utf8"));
  const floor = Math.ceil(previousCount * 0.8);
  if (parsed.records.length < floor) throw Error(`Green Book parsed ${parsed.records.length} records below 80% floor ${floor} (previous ${previousCount})`);
  return { ...parsed, provenance: { asOf, fetchedAt: from ? null : now().toISOString(), url: url ?? null,
    note: "Provisional CSV header map; FDA edition schema and terms await verification (#97)",
    inputs: [{ name: from ? path.basename(from) : new URL(url).pathname.split("/").pop(), sha256: createHash("sha256").update(raw).digest("hex") }], recordCount: parsed.records.length } };
}

export async function greenBookCli(args = process.argv.slice(2)) {
  const options = {}, flags = { "--from": "from", "--url": "url", "--as-of": "asOf", "--previous-count": "previousCount" };
  for (let i = 0; i < args.length; i += 2) {
    if (!flags[args[i]] || !args[i + 1] || args[i + 1].startsWith("--")) throw Error("Usage: green-book.js (--from file.csv | --url https://FDA.gov/...) --as-of YYYY-MM-DD [--previous-count N]");
    options[flags[args[i]]] = args[i + 1];
  }
  if (options.previousCount !== undefined) options.previousCount = Number(options.previousCount);
  const result = await importGreenBook(options);
  console.log(JSON.stringify(result, null, 2));
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  greenBookCli().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
