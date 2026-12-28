#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import {
  APP_VERSION, LEGACY_LAST_MIGRATION, compareAppVersions, loadMigrations, matchingPrefix, migrationHeaders, versionNumber,
} from "../lib/storage/migrationCompatibility.js";

// Tokenize only what the policy needs. Nested comments and literal bodies are opaque.
function statements(sql) {
  const scan = /\s+|--[^\n]*|\/\*|\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$|'(?:''|[^'])*'|"(?:""|[^"])*"|[A-Za-z_][A-Za-z0-9_$]*|./gys;
  const output = [];
  let tokens = [];
  for (let match; (match = scan.exec(sql));) {
    const value = match[0];
    if (/^\s|^--/.test(value)) continue;
    if (value === "/*") {
      const blocks = /\/\*|\*\//g;
      blocks.lastIndex = scan.lastIndex;
      let depth = 1;
      for (let block; depth && (block = blocks.exec(sql));) depth += block[0] === "/*" ? 1 : -1;
      if (depth) throw new Error("Unterminated SQL comment");
      scan.lastIndex = blocks.lastIndex;
      continue;
    }
    if (/^\$.*\$$/.test(value) && value.length >= 2) {
      const end = sql.indexOf(value, scan.lastIndex);
      if (end < 0) throw new Error("Unterminated dollar-quoted SQL literal");
      scan.lastIndex = end + value.length;
      tokens.push("literal");
    } else if (value === ";") {
      if (tokens.length) output.push(tokens.join(" "));
      tokens = [];
    } else if (/^["']/.test(value)) {
      if (value.length < 2) throw new Error("Unterminated SQL literal");
      tokens.push(value[0] === '"' ? value : "literal");
    } else {
      tokens.push(value.toUpperCase());
    }
  }
  if (tokens.length) output.push(tokens.join(" "));
  return output.map((statement) => statement.replace(/"(?:""|[^"])*"/g, (id) => `$quoted$${Buffer.from(id).toString("hex")}`));
}

function alterActions(statement) {
  const tokens = statement.replace(/^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?\S+(?: \. \S+)? /, "").split(" ");
  const actions = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token === "(" || token === "[") depth++;
    if (token === ")" || token === "]") depth--;
    if (token === "," && depth === 0) actions.push([]);
    else actions.at(-1).push(token);
  }
  return actions.map((action) => action.join(" "));
}

function alterIssues(statement) {
  const actions = alterActions(statement);
  const defaults = new Set(actions.flatMap((action) => [
    ...action.matchAll(/^ALTER (?:COLUMN )?([\w$]+) SET DEFAULT (?!NULL\b)/g),
  ].map((match) => match[1])));
  return actions.flatMap((action) => {
    const notNull = /^ALTER (?:COLUMN )?([\w$]+) SET NOT NULL$/.exec(action);
    if (notNull) return defaults.has(notNull[1]) ? [] : ["SET NOT NULL requires a default on the same column or a reviewed contract header"];
    if (/^ALTER (?:COLUMN )?[\w$]+ SET DEFAULT (?!NULL\b)/.test(action)) return [];
    if (/^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(?!CHECK\b|CONSTRAINT\b|EXCLUDE\b|FOREIGN\b|PRIMARY\b|UNIQUE\b)[\w$]+ /.test(action) &&
        !/\b(?:CHECK|REFERENCES|UNIQUE|PRIMARY)\b/.test(action) &&
        (!/\bNOT NULL\b/.test(action) || /\bDEFAULT (?!NULL\b)/.test(action))) return [];
    return ["ALTER TABLE outside the expand policy requires a reviewed contract header"];
  });
}

export function checkMigration(migration, {
  lastReleased = LEGACY_LAST_MIGRATION, previousAppVersion, appVersion = APP_VERSION, requireHeader = false,
} = {}) {
  if (versionNumber(migration.version) <= lastReleased) return [];
  const errors = [];
  try {
    const { minAppVersion, contract } = migrationHeaders(migration.sql);
    if ((minAppVersion || requireHeader) && compareAppVersions(appVersion, minAppVersion) < 0) {
      errors.push("min-app-version is newer than the applying release");
    }
    if (contract !== undefined) {
      const review = /^(\S+)\s+(\S.*)$/.exec(contract);
      if (!review || !previousAppVersion || review[1] !== minAppVersion ||
          compareAppVersions(previousAppVersion, review[1]) < 0 || compareAppVersions(appVersion, review[1]) <= 0) {
        errors.push("contract header must name an already released min-app-version and explain the deferred change");
      }
      return errors;
    }
    for (const statement of statements(migration.sql)) {
      const destructive = /\b(?:DROP|RENAME|TRUNCATE)\b|^CREATE OR REPLACE\b|\bALTER (?:COLUMN )?[\w$]+ (?:SET DATA )?TYPE\b/.exec(statement);
      if (destructive) errors.push(`destructive statement (${destructive[0]}) requires a reviewed contract header`);
      else if (!/^(?:CREATE (?:TABLE|(?:UNIQUE )?INDEX|(?:MATERIALIZED )?VIEW)\b|ALTER TABLE\b)/.test(statement)) {
        errors.push("statement outside the expand policy requires a reviewed contract header");
      } else if (/\bCONCURRENTLY\b/.test(statement)) {
        errors.push("CREATE INDEX CONCURRENTLY requires the separate nontransactional index procedure");
      } else if (/^ALTER TABLE\b/.test(statement)) errors.push(...alterIssues(statement));
    }
  } catch (error) {
    errors.push(error.message);
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [directory, previousDirectory, previousAppVersion, applyingVersion = APP_VERSION] = process.argv.slice(2);
    const expected = await loadMigrations(directory);
    const previous = previousDirectory ? await loadMigrations(previousDirectory) : null;
    if (previous && !matchingPrefix(previous, expected)) throw new Error("Previously released migration files changed");
    const lastReleased = previous ? versionNumber(previous.at(-1).version) : LEGACY_LAST_MIGRATION;
    const issues = expected.flatMap((migration) => checkMigration(migration, {
      lastReleased, previousAppVersion, appVersion: applyingVersion, requireHeader: true,
    }).map((error) => `${migration.version}: ${error}`));
    if (issues.length) throw new Error(issues.join("\n"));
    console.log(`Migration policy passed (${expected.filter(({ version }) => versionNumber(version) > lastReleased).length} new migrations)`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
