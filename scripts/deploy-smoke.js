import { request } from "node:https";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

function probe(origin, ca, cookie, route, body) {
  return new Promise((resolve, reject) => {
    const payload = body && JSON.stringify(body);
    const req = request(new URL(route, origin), {
      ca, agent: false, signal: AbortSignal.timeout(5000),
      method: payload ? "POST" : "GET",
      headers: {
        Cookie: cookie, Origin: origin.origin, "X-Requested-With": "vet-agent",
        ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
      },
    }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) if (payload) chunks.push(chunk);
        const replayed = payload && res.statusCode === 200 ? JSON.parse(Buffer.concat(chunks)).replayed : undefined;
        resolve({ status: res.statusCode, replayed });
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    req.end(payload || undefined);
  });
}

async function main([address, caFile, cookieFile, writeFile, ...extra]) {
  if (!address || !caFile || !cookieFile || !writeFile || extra.length) {
    throw new Error("Usage: node scripts/deploy-smoke.js HTTPS_ORIGIN CA_FILE COOKIE_FILE SYNTHETIC_WRITE_JSON");
  }
  const origin = new URL(address);
  if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw new Error("Supply an HTTPS origin");
  const [ca, cookie, fixture] = await Promise.all([
    readFile(caFile), readFile(cookieFile, "utf8"), readFile(writeFile, "utf8"),
  ]);
  const write = JSON.parse(fixture);
  if (!/^\/api\/visits\/[A-Za-z0-9_-]+\/prescriptions\/\d+\/correction$/.test(write.path) ||
    typeof write.body?.idempotencyKey !== "string" || !write.body.idempotencyKey.trim()) {
    throw new Error("Supply a synthetic prescription correction with an idempotency key");
  }
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });

  const operations = [["readiness", "/readyz"], ["patients", "/api/patients"], ["write", write.path, write.body]];
  while (!stopping) {
    for (const [operation, route, body] of operations) {
      if (stopping) break;
      const at = new Date().toISOString();
      const result = await probe(origin, ca, cookie.trim(), route, body).catch(() => ({ status: 0 }));
      const ok = result.status === 200 && (operation !== "write" || typeof result.replayed === "boolean");
      if (!ok) process.exitCode = 1;
      console.log(JSON.stringify({ at, operation, ...result, ok }));
    }
    if (!stopping) await delay(150);
  }
}

await main(process.argv.slice(2)).catch(() => {
  // Read errors and parsed input can contain credentials or clinical data.
  console.error("Smoke setup failed. Usage: node scripts/deploy-smoke.js HTTPS_ORIGIN CA_FILE COOKIE_FILE SYNTHETIC_WRITE_JSON");
  process.exitCode = 1;
});
