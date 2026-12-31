// #232: a real database failure for the workflow terminal append. A fixture-owned trigger on audit_events rejects
// every workflow.proposal_terminal insert, so the adapter raises its ordinary driver error (SQLite RAISE(ABORT),
// PostgreSQL RAISE EXCEPTION) inside the real write transaction. Other audit events still commit. Only fixed
// identifiers reach this SQL. The trigger is installed and removed on a separate privileged connection.
import { DatabaseSync } from "node:sqlite";

const TERMINAL = "workflow.proposal_terminal";

// remove() is a no-op unless install() ran and was not yet undone (safe in t.after after the fixture is gone).
export function sqliteTerminalFault(file) {
  const exec = (sql) => {
    const db = new DatabaseSync(file);
    try {
      // The server can still be finishing the expiry transaction when the fixture installs or removes its trigger.
      // Wait for that short writer lock instead of making the full suite depend on SQLite scheduling.
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec(sql);
    } finally { db.close(); }
  };
  let installed = false;
  return {
    async install() {
      installed = true;
      exec(`CREATE TRIGGER fault_232_terminal BEFORE INSERT ON audit_events WHEN NEW.action = '${TERMINAL}'
        BEGIN SELECT RAISE(ABORT, 'injected terminal fault'); END`);
    },
    async remove() {
      if (!installed) return;
      installed = false;
      exec("DROP TRIGGER IF EXISTS fault_232_terminal");
    },
  };
}

export function postgresTerminalFault(owner) {
  let installed = false;
  return {
    async install() {
      installed = true;
      await owner.query(`CREATE OR REPLACE FUNCTION fault_232_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.action = '${TERMINAL}' THEN RAISE EXCEPTION 'injected terminal fault'; END IF; RETURN NEW; END $$`);
      await owner.query("CREATE TRIGGER fault_232_terminal BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fault_232_terminal()");
    },
    async remove() {
      if (!installed) return;
      installed = false;
      await owner.query("DROP TRIGGER IF EXISTS fault_232_terminal ON audit_events");
      await owner.query("DROP FUNCTION IF EXISTS fault_232_terminal()");
    },
  };
}

// The fault for an ADAPTERS fixture (test/helpers/durableAdapters.js).
export const terminalFaultFor = (fixture) => (fixture.owner ? postgresTerminalFault(fixture.owner) : sqliteTerminalFault(fixture.authority.file));
