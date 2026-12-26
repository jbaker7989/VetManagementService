// #211 DEP-06 unit tests: production refuses SQLite (explicit or the implicit default) through the existing mode and
// storage parsers; development keeps the SQLite default. Messages are stable and never carry a value or URL.
import test from "node:test";
import assert from "node:assert/strict";
import {
  PRODUCTION_SQLITE_REFUSED, assertStoragePolicy, productionStorageProblems, readStorageConfig,
} from "../lib/storage/config.js";
import { assertOperatingMode, productionProblems } from "../lib/startupChecks.js";

const PASSWORD = "dep06-unit-pw-4471";
const PG_URL = `postgres://vetscribe_app:${PASSWORD}@db.internal:5432/vetscribe`;
const IDENTITY = {
  VET_MODE: "production", VET_CLINIC_ID: "north", VET_OIDC_ISSUER: "https://issuer.example.test",
  VET_OIDC_CLIENT_ID: "client", VET_OIDC_REDIRECT_URI: "https://vet.example.test/auth/callback",
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff", id: "vet", role: "veterinarian" }]),
};
const VALID_PG = { VET_STORAGE: "postgres", DATABASE_URL: PG_URL, VET_PG_SSL: "require" };
const valueFree = (text) => {
  for (const value of [PASSWORD, "db.internal", "mysql-ish-value", "mysql://", "vetscribe_app"]) assert.ok(!text.includes(value), `must not contain ${value}`);
};

// Every setting that does not select PostgreSQL: the implicit default (unset, blank) and explicit or malformed values.
const NOT_POSTGRES = [
  ["unset", {}],
  ["blank", { VET_STORAGE: "" }],
  ["whitespace", { VET_STORAGE: "   " }],
  ["explicit sqlite", { VET_STORAGE: "sqlite" }],
  ["explicit sqlite with a stray DATABASE_URL", { VET_STORAGE: "sqlite", DATABASE_URL: PG_URL }],
  ["malformed", { VET_STORAGE: "mysql-ish-value" }],
  ["wrong case", { VET_STORAGE: "SQLite" }],
];

test("unit AC1: the refusal text is stable, names the migration tool and carries no value", () => {
  assert.match(PRODUCTION_SQLITE_REFUSED, /^VET_STORAGE must be postgres in production/);
  assert.match(PRODUCTION_SQLITE_REFUSED, /npm run migrate:sqlite-to-pg/);
  assert.match(PRODUCTION_SQLITE_REFUSED, /DATABASE_URL/);
  valueFree(PRODUCTION_SQLITE_REFUSED);
});

for (const [label, storage] of NOT_POSTGRES) {
  test(`unit AC1: production refuses VET_STORAGE ${label} with the migration pointer`, () => {
    const env = { ...IDENTITY, ...storage };
    assert.deepEqual(productionStorageProblems(env), [{ variable: "VET_STORAGE", message: PRODUCTION_SQLITE_REFUSED }]);
    assert.throws(() => assertStoragePolicy(env, "production"), (error) => {
      valueFree(error.message);
      return error.expose === true && error.code === "PRODUCTION_STORAGE_REFUSED" &&
        error.message.includes(PRODUCTION_SQLITE_REFUSED) && error.variables.join() === "VET_STORAGE";
    });
    // The startup gate (guard and start()) lists it with the staff-identity problems, in one exposed error.
    assert.throws(() => assertOperatingMode(env, { storage: true }), (error) => {
      valueFree(error.message);
      return error.code === "PRODUCTION_NOT_CONFIGURED" && error.variables.includes("VET_STORAGE") &&
        /npm run migrate:sqlite-to-pg/.test(error.message);
    });
  });
}

test("unit AC1: storage and identity problems are reported together, values never printed", () => {
  const env = { VET_MODE: "production", VET_STORAGE: "sqlite", DATABASE_URL: PG_URL };
  assert.throws(() => assertOperatingMode(env, { storage: true }), (error) => {
    valueFree(error.message);
    return ["VET_CLINIC_ID", "VET_OIDC_ISSUER", "VET_STAFF_MEMBERS", "VET_STORAGE"].every((name) => error.variables.includes(name)) &&
      error.message.split("\n").length === 1;
  });
});

test("unit AC1: production postgres with invalid settings reports the existing value-free storage message", () => {
  const cases = [
    [{ VET_STORAGE: "postgres", VET_PG_SSL: "require" }, "DATABASE_URL", /DATABASE_URL is required/],
    [{ VET_STORAGE: "postgres", DATABASE_URL: `mysql://u:${PASSWORD}@db.internal/x`, VET_PG_SSL: "require" }, "DATABASE_URL", /DATABASE_URL must be a postgres/],
    [{ VET_STORAGE: "postgres", DATABASE_URL: PG_URL }, "VET_PG_SSL", /VET_PG_SSL must be require or verify-full/],
    [{ ...VALID_PG, VET_PG_POOL_MAX: "lots" }, "VET_PG_POOL_MAX", /VET_PG_POOL_MAX must be an integer/],
  ];
  for (const [storage, variable, pattern] of cases) {
    const problems = productionStorageProblems({ ...IDENTITY, ...storage });
    assert.equal(problems.length, 1);
    assert.equal(problems[0].variable, variable);
    assert.match(problems[0].message, pattern);
    valueFree(problems[0].message);
  }
});

test("unit AC2: valid production PostgreSQL has no problems and starts the gate", () => {
  const env = { ...IDENTITY, ...VALID_PG };
  assert.deepEqual(productionStorageProblems(env), []);
  assert.doesNotThrow(() => assertStoragePolicy(env, "production"));
  assert.equal(assertOperatingMode(env, { storage: true }), "production");
  assert.equal(readStorageConfig(env).storage, "postgres");
  // " postgres " is the same value readStorageConfig already accepts.
  assert.deepEqual(productionStorageProblems({ ...env, VET_STORAGE: " postgres " }), []);
});

test("unit AC2: development keeps the SQLite default and every explicit choice", () => {
  for (const [, storage] of NOT_POSTGRES.slice(0, 5)) {
    assert.doesNotThrow(() => assertStoragePolicy({ VET_MODE: "development", ...storage }, "development"));
    assert.equal(readStorageConfig({ VET_MODE: "development", ...storage }).storage, "sqlite");
    assert.equal(assertOperatingMode({ VET_MODE: "development", ...storage }, { storage: true }), "development");
  }
  assert.doesNotThrow(() => assertStoragePolicy({ VET_MODE: "development", ...VALID_PG }, "development"));
  // A malformed value is still refused in development, by the existing parser, not the production policy.
  assert.throws(() => readStorageConfig({ VET_STORAGE: "mysql-ish-value" }), /VET_STORAGE must be sqlite or postgres/);
});

test("unit AC2: #190's contract is unchanged without the storage option", () => {
  const env = { ...IDENTITY, VET_STORAGE: "sqlite" };
  assert.deepEqual(productionProblems(env), [], "productionProblems stays the staff-identity check");
  assert.equal(assertOperatingMode(env), "production", "createApp's in-process check owns no storage");
});
