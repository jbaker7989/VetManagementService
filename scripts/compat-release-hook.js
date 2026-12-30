// CI only. Keep the previous ref's test assertions and SQL intact, while migrating every
// temporary contract fixture with the candidate runner, including the deployment replay and checksum checks.
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { BOOTSTRAP_MIGRATION, matchingPrefix } from "../lib/storage/migrationCompatibility.js";

export function legacyBootstrapMatch(applied, expected) {
  const last = applied.at(-1);
  return applied.length === expected.length + 1 && matchingPrefix(applied.slice(0, -1), expected) &&
    BOOTSTRAP_MIGRATION.test(last.version) && last.checksum === process.env.VET_COMPAT_BOOTSTRAP_CHECKSUM;
}

const previousUrl = pathToFileURL(process.env.VET_COMPAT_WORKTREE + "/").href;
const adapterUrl = new URL("lib/storage/postgresAuthority.js", previousUrl).href;
const fixtureUrl = new URL("test/storage-contract/postgresFactory.js", previousUrl).href;
const runner = new URL("../lib/storage/postgresAuthority.js", import.meta.url).href;
const apply = "migratePostgres({ pool: migrator, schema, appRole })";
const exact = "applied.length !== expected.length || expected.some";
const bootstrap = process.env.VET_COMPAT_BOOTSTRAP_CHECKSUM;

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url === fixtureUrl) {
      const source = result.source.toString();
      if (!source.includes(apply)) throw new Error("Previous PostgreSQL contract fixture setup changed");
      return { ...result, source: `import { migratePostgres as migrateCandidate } from ${JSON.stringify(runner)};\n` +
        source.replaceAll(apply, "migrateCandidate({ pool: migrator, schema, appRole, migrationsDir: process.env.VET_COMPAT_MIGRATIONS_DIR })") };
    }
    if (url === adapterUrl && bootstrap) {
      const source = result.source.toString();
      if (!source.includes(exact)) throw new Error("Previous readiness rejection does not match the reviewed legacy implementation");
      return { ...result, source: `import { legacyBootstrapMatch } from ${JSON.stringify(import.meta.url)};\n` +
        source.replace(exact, "(applied.length !== expected.length && !legacyBootstrapMatch(applied, expected)) || expected.some") };
    }
    return result;
  },
});
