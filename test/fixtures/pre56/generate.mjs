// Regenerates test/fixtures/pre56/authority.sqlite. Run it from a checkout of a pre-#56 commit (82cb302, main before
// MA-14), so the bytes are written by the code that predates the agent_messages hop columns:
//   git worktree add --detach /tmp/pre56 82cb302 && ln -s "$PWD/node_modules" /tmp/pre56/node_modules
//   (cd /tmp/pre56 && node /path/to/this/generate.mjs /path/to/test/fixtures/pre56/authority.sqlite)
// Synthetic data only (the #141 migration fixture: patients, a visit, agent messages, controlled-substance rows, ...).
import { copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import path from "node:path";

const out = process.argv[2];
const { populatedSqlite } = await import(pathToFileURL(path.resolve("test/helpers/migrationFixture.js")).href);
const source = await populatedSqlite({ after() {} }, { patients: 2, messages: 3, controlled: 1 });
const db = new DatabaseSync(source.file);
db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE; VACUUM");
const columns = db.prepare("PRAGMA table_info(agent_messages)").all().map((c) => c.name);
if (columns.includes("depth") || columns.includes("parent_message_id")) throw new Error("not a pre-#56 checkout");
db.close();
copyFileSync(source.file, out);
console.log(`wrote ${out}: agent_messages columns ${columns.join(",")}`);
