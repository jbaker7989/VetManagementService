// #190 SEC-03a unit tests: the one VET_MODE parser (K1), the production startup gate and the local-approval rule.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEVELOPMENT_WARNING, assertOperatingMode, embeddedMode, operatingMode, productionProblems,
} from "../lib/startupChecks.js";
import { localApprovalAllowed } from "../lib/prescriberGate.js";

// Distinctive values: none of them may ever appear in an error message.
const SECRET = "s3cr3t-client-secret-value";
const CLIENT = "client-id-value-7781";
const STAFF = JSON.stringify([{ sub: "oidc|staff-value", id: "vet", role: "veterinarian" }]);
const READY = {
  VET_MODE: "production", VET_CLINIC_ID: "north", VET_OIDC_ISSUER: "https://issuer.example.test",
  VET_OIDC_CLIENT_ID: CLIENT, VET_OIDC_CLIENT_SECRET: SECRET, VET_OIDC_REDIRECT_URI: "https://vet.example.test/auth/callback",
  VET_STAFF_MEMBERS: STAFF,
};
const valueFree = (message) => {
  for (const value of [SECRET, CLIENT, "oidc|staff-value", "issuer.example.test", "vet.example.test", "north", "prod-ish-value"]) {
    assert.ok(!message.includes(value), `message must not contain ${value}`);
  }
};

test("unit AC1: operatingMode returns the two modes and nothing else", () => {
  assert.equal(operatingMode({ VET_MODE: "development" }), "development");
  assert.equal(operatingMode({ VET_MODE: "production" }), "production");
  for (const env of [{}, { VET_MODE: "" }]) {
    assert.throws(() => operatingMode(env), (error) => /VET_MODE/.test(error.message) && error.expose === true);
  }
  for (const value of ["prod-ish-value", "Production", " production", "dev", "test"]) {
    assert.throws(() => operatingMode({ VET_MODE: value }), (error) => {
      valueFree(error.message);
      return /VET_MODE must be development or production/.test(error.message) && error.expose === true;
    });
  }
});

test("unit AC1: a fallback applies only to a missing value, never to an unknown one", () => {
  assert.equal(operatingMode({}, { fallback: "development" }), "development");
  assert.equal(operatingMode({}, { fallback: "production" }), "production");
  assert.equal(operatingMode({ VET_MODE: "production" }, { fallback: "development" }), "production");
  assert.throws(() => operatingMode({ VET_MODE: "prod-ish-value" }, { fallback: "development" }), /VET_MODE must be/);
  assert.throws(() => operatingMode({}, { fallback: "staging" }), /fallback/);
});

test("unit AC2: a fully configured production environment has no problems", () => {
  assert.deepEqual(productionProblems(READY), []);
  // A public PKCE client has no secret (clarify 1).
  const { VET_OIDC_CLIENT_SECRET: _secret, ...publicClient } = READY;
  assert.deepEqual(productionProblems(publicClient), []);
  assert.equal(assertOperatingMode(READY), "production");
  // #208: the MCP server can no longer honour VET_MCP_DIRECT_WRITES, so it is not a production problem at any value.
  for (const value of ["", "false", "true"]) assert.deepEqual(productionProblems({ ...READY, VET_MCP_DIRECT_WRITES: value }), []);
});

test("unit AC2: every production problem is listed at once, by variable name only", () => {
  const problems = productionProblems({ VET_MODE: "production", VET_MCP_DIRECT_WRITES: "true" });
  assert.deepEqual(problems.map((problem) => problem.variable), [
    "VET_CLINIC_ID", "VET_OIDC_ISSUER", "VET_OIDC_CLIENT_ID", "VET_OIDC_REDIRECT_URI", "VET_STAFF_MEMBERS",
  ]);
  assert.throws(() => assertOperatingMode({ VET_MODE: "production", VET_MCP_DIRECT_WRITES: "true" }), (error) => {
    assert.doesNotMatch(error.message, /VET_MCP_DIRECT_WRITES/);
    for (const name of ["VET_CLINIC_ID", "VET_OIDC_ISSUER", "VET_OIDC_CLIENT_ID", "VET_OIDC_REDIRECT_URI", "VET_STAFF_MEMBERS"]) {
      assert.match(error.message, new RegExp(name));
    }
    assert.equal(error.expose, true);
    return /production/i.test(error.message);
  });
});

test("unit AC2: invalid or empty staff maps and blank values are refused without echoing them", () => {
  for (const staff of ["[]", "{}", "not json oidc|staff-value", JSON.stringify([{ sub: "oidc|staff-value", id: "vet", role: "wizard" }])]) {
    const problems = productionProblems({ ...READY, VET_STAFF_MEMBERS: staff });
    assert.deepEqual(problems.map((problem) => problem.variable), ["VET_STAFF_MEMBERS"], staff);
    valueFree(problems.map((problem) => problem.message).join("\n"));
  }
  const blank = productionProblems({ ...READY, VET_OIDC_ISSUER: "   ", VET_CLINIC_ID: "" });
  assert.deepEqual(blank.map((problem) => problem.variable), ["VET_CLINIC_ID", "VET_OIDC_ISSUER"]);
  // An invalid clinic id is a problem with the clinic id, named without its value.
  const badClinic = productionProblems({ ...READY, VET_CLINIC_ID: "north clinic!" });
  assert.deepEqual(badClinic.map((problem) => problem.variable), ["VET_CLINIC_ID"]);
  valueFree(badClinic.map((problem) => problem.message).join("\n"));
  assert.throws(() => assertOperatingMode({ ...READY, VET_OIDC_CLIENT_ID: "" }), (error) => {
    valueFree(error.message);
    return /VET_OIDC_CLIENT_ID/.test(error.message);
  });
});

test("unit AC1/AC6: development mode needs nothing else and has one fixed warning line", () => {
  assert.deepEqual(productionProblems({ VET_MODE: "development" }), []);
  assert.equal(assertOperatingMode({ VET_MODE: "development", VET_MCP_DIRECT_WRITES: "true" }), "development");
  assert.equal(DEVELOPMENT_WARNING, "VetScribe is running in DEVELOPMENT mode: not for real clinic data");
  assert.throws(() => assertOperatingMode({}), /VET_MODE/);
});

test("unit AC5: local approval is a development-only path without a clinic", () => {
  assert.equal(localApprovalAllowed({ VET_MODE: "development" }), true);
  assert.equal(localApprovalAllowed({ VET_MODE: "production" }), false);
  assert.equal(localApprovalAllowed({ VET_MODE: "development", VET_CLINIC_ID: "north" }), false);
  assert.equal(localApprovalAllowed({ VET_MODE: "production", VET_CLINIC_ID: "north" }), false);
  assert.throws(() => localApprovalAllowed({ VET_MODE: "prod-ish-value" }), /VET_MODE must be/);
});

test("unit F4: an embedded app without VET_MODE is development only under the Node test runner", () => {
  assert.equal(embeddedMode({}, { NODE_TEST_CONTEXT: "child-v8" }), "development");
  assert.equal(embeddedMode({}, {}), "production");
  assert.equal(embeddedMode({ VET_MODE: "development" }, {}), "development");
  assert.equal(embeddedMode({ VET_MODE: "production" }, { NODE_TEST_CONTEXT: "child-v8" }), "production");
  assert.throws(() => embeddedMode({ VET_MODE: "prod-ish-value" }, { NODE_TEST_CONTEXT: "child-v8" }), /VET_MODE must be/);
  // Outside the runner a missing mode never allows local approval.
  assert.equal(localApprovalAllowed({}, {}), false);
});
