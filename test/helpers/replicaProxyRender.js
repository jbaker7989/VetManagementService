// #286: drives the managed replica proxy's config render (deploy/replicas-proxy-start.sh render) in a temp directory,
// resolves its includes the way nginx does, reformats a base config's whitespace, and reads effective directives.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const START_SCRIPT = path.join(ROOT, "deploy/replicas-proxy-start.sh");
export const RETRY_INCLUDE = "/etc/nginx/vet/replicas-retry.conf";
export const POOL_INCLUDE = "/var/lib/vet-routing/active.conf";
export const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8");

// Runs the start script's render mode on synthetic files. Returns its exit status, stderr and the rendered config
// (null when no output file was written).
export function renderManaged({ base = read("deploy/replicas-proxy.conf"), retry = read("deploy/replicas-retry-managed.conf") } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vet-286-render-"));
  try {
    const files = { base: path.join(dir, "base.conf"), out: path.join(dir, "default.conf"), retry: path.join(dir, "retry.conf") };
    writeFileSync(files.base, base);
    if (retry !== null) writeFileSync(files.retry, retry);
    const run = spawnSync("sh", [START_SCRIPT, "render", files.base, files.out, files.retry], { encoding: "utf8", timeout: 20_000 });
    return {
      status: run.status,
      stderr: run.stderr ?? "",
      conf: existsSync(files.out) ? readFileSync(files.out, "utf8") : null,
      leftovers: spawnSync("ls", ["-A", dir], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).sort(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// nginx's own include semantics for the files we know: an `include <path>;` line is replaced by that file's contents.
export function inlineIncludes(conf, files) {
  return conf.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*include\s+(\S+)\s*;\s*$/.exec(stripComment(line));
    return match && Object.hasOwn(files, match[1]) ? files[match[1]].split(/\r?\n/) : [line];
  }).join("\n");
}

const stripComment = (line) => line.replace(/\r$/, "").replace(/#.*/, "");

// The values of every active (uncommented) occurrence of a directive.
export function directiveValues(conf, name) {
  const values = [];
  for (const line of conf.split("\n").map(stripComment)) {
    for (const statement of line.split(/[;{}]/)) {
      const [directive, ...args] = statement.trim().split(/\s+/);
      if (directive === name) values.push(args.join(" "));
    }
  }
  return values;
}

export const activeText = (conf) => conf.split("\n").map(stripComment).join("\n");

// Whitespace-only reformatting of a whole config: the nginx meaning is unchanged.
export function reformat(conf, style) {
  const lines = conf.split("\n");
  switch (style) {
    case "tabs": return lines.map((line) => line.replace(/^( {4})+/, (lead) => "\t".repeat(lead.length / 4))).join("\n");
    case "two-spaces": return lines.map((line) => line.replace(/^( {4})+/, (lead) => "  ".repeat(lead.length / 4))).join("\n");
    case "deep-indent": return lines.map((line) => (line.trim() && !line.startsWith("#") ? `   ${line}` : line)).join("\n");
    case "blank-lines": return lines.flatMap((line) => (line.trim() ? [line, ""] : ["", "", line])).join("\n");
    case "crlf": return lines.join("\r\n");
    case "trailing-blanks": return lines.map((line) => (line.trim() && !line.startsWith("#") ? `${line} \t` : line)).join("\n");
    case "tabs-crlf": return reformat(reformat(conf, "tabs"), "crlf");
    default: throw new Error(`unknown style ${style}`);
  }
}
