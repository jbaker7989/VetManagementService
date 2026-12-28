import util from "node:util";
const legacy = await import(process.cwd() + "/lib/storage/legacyImport.js");
const C = "Zq7x";
const check = (label, fn) => {
  const t0 = Date.now();
  try { const r = fn(); console.log(label, "PARSED", Array.isArray(r) ? `len=${r.length}` : r); return r; }
  catch (e) {
    const v = util.inspect(e, { depth: Infinity, showHidden: true }) + JSON.stringify(e) + String(e.stack);
    console.log(label, e.code, JSON.stringify(e.message), "pos=" + JSON.stringify(e.position), "cause=" + (e.cause === undefined ? "none" : "PRESENT"), "canary=" + v.includes(C), "parserText=" + /Unexpected|not valid JSON|SyntaxError/.test(v), `${Date.now() - t0}ms`);
  }
};
const B = (s) => Buffer.from(s, "utf8");
check("no-position (token form)", () => legacy.parseCollection("patients", B(`[{"id":"r-1","name":${C}}]`)));
check("empty file", () => legacy.parseCollection("patients", B(``)));
check("only whitespace", () => legacy.parseCollection("patients", B(`   \n`)));
check("unterminated string", () => legacy.parseCollection("patients", B(`[{"id":"r-1","name":"${C}`)));
const big = `[{"id":"r-1","name":"${"x".repeat(10 * 1024 * 1024)}${C}" "y"}]`;
check("10MB line, positioned error near end", () => legacy.parseCollection("patients", B(big)));
const big2 = `[{"id":"r-1","name":"${"x".repeat(10 * 1024 * 1024)}", "n": ${C}}]`;
check("10MB line, token error near end", () => legacy.parseCollection("patients", B(big2)));
const bigLog = `{"id":"c-1","note":"${"y".repeat(10 * 1024 * 1024)}"} ${C}\n`;
check("10MB changes line bad", () => legacy.parseChanges(B(bigLog), "changes.jsonl"));
check("10MB changes line ok", () => legacy.parseChanges(B(`{"id":"c-1","note":"${"y".repeat(10*1024*1024)}"}\n`), "changes.jsonl"));
// non-UTF-8: Latin-1 é (0xE9) inside a string value
const latin1 = Buffer.concat([B(`[{"id":"r-1","name":"Ren`), Buffer.from([0xe9]), B(`e ${C}"}]`)]);
const r = check("latin1 byte inside string", () => legacy.parseCollection("patients", latin1));
if (r) console.log("  decoded name:", JSON.stringify(r[0].name), "has U+FFFD:", r[0].name.includes("�"));
const bad = Buffer.concat([B(`[{"id":"r-1","name":`), Buffer.from([0xff, 0xfe]), B(`${C}}]`)]);
check("invalid bytes outside string", () => legacy.parseCollection("patients", bad));
check("BOM prefixed", () => legacy.parseCollection("patients", Buffer.concat([Buffer.from([0xef,0xbb,0xbf]), B(`[]`)])));
check("valid JSON, wrong shape (validator)", () => legacy.parseCollection("patients", B(`[{"id":"r-1","name":42,"secret":"${C}"}]`)));
check("valid JSON, object not array", () => legacy.parseCollection("visits", B(`{"${C}":1}`)));
check("duplicate ids", () => legacy.parseCollection("visits", B(`[{"id":"v-1"},{"id":"v-1","n":"${C}"}]`)));
check("changes CRLF", () => legacy.parseChanges(B(`{"id":"c-1"}\r\n{"id":"c-2"}\r\n`), "changes.jsonl"));
