import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import pg from "pg";
import { withCompatPool } from "../scripts/compat-release-pool.js";

class FakePool extends EventEmitter {
  ending = false;
  constructor(options) { super(); this.options = options; }
  end() { this.ending = true; }
}

const create = (options = {}) => withCompatPool({ Pool: FakePool }, options);

test("compatibility pool ignores PostgreSQL 57P01 after pool shutdown begins", () => {
  const pool = create();
  pool.end();
  assert.doesNotThrow(() => pool.emit("error", Object.assign(new Error("admin shutdown"), { code: "57P01" })));
});

test("compatibility pool still surfaces PostgreSQL 57P01 while the pool is active", () => {
  const pool = create();
  assert.throws(() => pool.emit("error", Object.assign(new Error("admin shutdown"), { code: "57P01" })), /admin shutdown/);
});

test("compatibility pool does not suppress unrelated errors during shutdown", () => {
  const pool = create();
  pool.end();
  assert.throws(() => pool.emit("error", Object.assign(new Error("connection reset"), { code: "ECONNRESET" })), /connection reset/);
});

test("compatibility pool tolerates 57P01 from a force-dropped database after end", {
  skip: !process.env.VET_PG_TEST_URL,
  timeout: 15_000,
}, async () => {
  const database = `compat_pool_${randomUUID().replaceAll("-", "")}`;
  const admin = withCompatPool(pg, { connectionString: process.env.VET_PG_TEST_URL, max: 1 });
  const targetUrl = new URL(process.env.VET_PG_TEST_URL);
  targetUrl.pathname = `/${database}`;
  let target;
  try {
    await admin.query(`CREATE DATABASE ${database}`);
    target = withCompatPool(pg, { connectionString: targetUrl.href, max: 1 });
    await target.query("SELECT 1"); // keep one established idle backend for teardown
    await target.end();
    await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
    await delay(50); // deliver any late error from the backend that end() has just closed
  } finally {
    if (target && !target.ending) await target.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`).catch(() => {});
    await admin.end();
  }
});
