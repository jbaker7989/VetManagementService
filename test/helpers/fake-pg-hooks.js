// #136 e2e only: loaded with `node --import`, it swaps the `pg` driver and the K2 PostgreSQL adapter for
// fakes, so real server.js and scripts/db-migrate.js processes run their PostgreSQL paths without a database.
import { registerHooks } from "node:module";

const fakePg = new URL("./fake-pg.js", import.meta.url).href;
const fakeAdapter = new URL("./fake-postgres-adapter.js", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "pg") return { url: fakePg, shortCircuit: true };
    if (/(?:^|\/)postgresAuthority\.js$/.test(specifier) && /\/(?:lib\/storage|scripts)\/[^/]+$/.test(context.parentURL ?? "")) return { url: fakeAdapter, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
