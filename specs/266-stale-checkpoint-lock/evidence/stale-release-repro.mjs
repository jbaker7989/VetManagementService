// #266 evidence only (not part of the suite): a stale checkpoint handle's second release() removes a NEWER owner's
// lock, after which a third opener acquires while the newer owner still holds. Public API only, real filesystem.
// Usage: node specs/266-stale-checkpoint-lock/evidence/stale-release-repro.mjs
import os from "node:os"; import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
const { openCheckpoint } = await import(new URL("../../../lib/archive/checkpoint.js", import.meta.url));
const dir = await mkdtemp(path.join(os.tmpdir(), "vet-266-repro-"));
const lock = path.join(dir, "north.lock");
const show = async (step) => console.log(step.padEnd(52), existsSync(lock) ? `lock=${await readFile(lock, "utf8")}` : "lock=<absent>");
const open = async () => { try { return await openCheckpoint(dir, { clinicId: "north" }); } catch (e) { return e.code; } };
const a = await open();                    await show("1. A = openCheckpoint()        -> acquired");
await a.release();                         await show("2. A.release()                 -> lock removed");
const b = await open();                    await show("3. B = openCheckpoint()        -> acquired (B owns)");
await a.release();                         await show("4. A.release() again (stale)   -> B's lock removed");
const c = await open();
console.log("5. C = openCheckpoint()        ->", typeof c === "string" ? c : "ACQUIRED while B still holds (two owners)");
await show("   state");
if (typeof c !== "string") await c.release();
await b.release();
await rm(dir, { recursive: true, force: true });
