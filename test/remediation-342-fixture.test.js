import assert from "node:assert/strict";
import test from "node:test";
import { rolloutOwnerPool } from "./helpers/hopRollout.js";

test("#342 fixture: tolerate only late PostgreSQL connection errors after the owner pool ends", async () => {
  const terminated = () => Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" });
  const ending = rolloutOwnerPool("postgres://synthetic:synthetic@127.0.0.1:9/synthetic");
  await ending.end();
  assert.doesNotThrow(() => ending.emit("error", terminated()), "the forced drop may end a backend already closing with the pool");

  const live = rolloutOwnerPool("postgres://synthetic:synthetic@127.0.0.1:9/synthetic");
  assert.throws(() => live.emit("error", terminated()), /administrator command/, "a lost connection while the pool is active must still fail");
  await live.end();
});
