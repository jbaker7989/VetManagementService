// #234 e2e only: loaded with `node --import` into a real server.js on a disposable PostgreSQL database. While the file
// named by PG_PAUSE_FILE exists, every transaction pauses for PG_PAUSE_MS right after its BEGIN, so the checked-out
// connection sits idle in a transaction between statements. The server's idle_in_transaction_session_timeout (25P03)
// or the test's pg_terminate_backend (57P01) then ends it. The backend pid of each paused client is appended to
// `${PG_PAUSE_FILE}.paused`, so the test can terminate exactly that backend. Nothing else about pg changes.
import pg from "pg";
import { appendFileSync, existsSync } from "node:fs";

const file = process.env.PG_PAUSE_FILE;
const ms = Number(process.env.PG_PAUSE_MS ?? 1500);
if (file) {
  const query = pg.Client.prototype.query;
  pg.Client.prototype.query = function (config, ...rest) {
    const result = query.call(this, config, ...rest);
    const text = typeof config === "string" ? config : config?.text;
    if (!/^BEGIN ISOLATION LEVEL/.test(text ?? "") || !existsSync(file) || typeof result?.then !== "function") return result;
    return result.then(async (value) => {
      appendFileSync(`${file}.paused`, `${this.processID}\n`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return value;
    });
  };
}
