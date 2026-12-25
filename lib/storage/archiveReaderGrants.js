// #142 DB-09 archive-reader grants, applied by migratePostgres (lib/storage/postgresAuthority.js) inside its migration
// transaction after every run, like the app-role grants. Roles and passwords are created by the operator, never here.
//
// Every run first revokes everything the reader holds in the schema, then grants USAGE on the schema and SELECT on
// exactly ARCHIVE_READER_TABLES, so a replay corrects any drift (an extra grant, a revoked grant). The reader never
// gets INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, CREATE or sequence access.
import { ARCHIVE_READER_ROLE, ARCHIVE_READER_TABLES } from "./retainedTables.js";

// Same rule as the adapter: only plain lower-case identifiers are interpolated.
const ident = (value) => {
  if (typeof value !== "string" || !/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error("Invalid PostgreSQL identifier");
  return `"${value}"`;
};

export function archiveReaderGrantStatements({ schema, role }) {
  const [s, r] = [ident(schema), ident(role)];
  return [
    `REVOKE ALL ON ALL TABLES IN SCHEMA ${s} FROM ${r}`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${s} FROM ${r}`,
    `REVOKE ALL ON SCHEMA ${s} FROM ${r}`,
    `GRANT USAGE ON SCHEMA ${s} TO ${r}`,
    ...ARCHIVE_READER_TABLES.map(({ table }) => `GRANT SELECT ON ${s}.${ident(table)} TO ${r}`),
  ];
}

const refuse = () => new Error("PostgreSQL archive reader role is invalid: it must exist and differ from the app and migrator roles");

// role: undefined means the default ARCHIVE_READER_ROLE, skipped when that role does not exist in the cluster (a
// deployment that has not created it yet keeps migrating; the reader then fails closed). null disables reader grants.
// An explicitly named role must exist. The reader may never be the app role or the role running the migration.
export async function applyArchiveReaderGrants(client, { schema, role, appRole }) {
  if (role === null) return { applied: false };
  const explicit = role !== undefined;
  const name = explicit ? role : ARCHIVE_READER_ROLE;
  const statements = archiveReaderGrantStatements({ schema, role: name });
  const { rows: [found] } = await client.query(
    "SELECT r.rolname = current_user AS is_self, r.rolsuper AS is_super FROM pg_roles r WHERE r.rolname = $1", [name]);
  if (!found) {
    if (explicit) throw refuse();
    return { applied: false };
  }
  if (name === appRole || found.is_self || found.is_super) throw refuse();
  for (const sql of statements) await client.query(sql);
  return { applied: true, role: name };
}
