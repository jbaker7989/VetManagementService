import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("#221 integration AC1–AC6: ADR contract agrees with sample env and production deployment", async () => {
  const [adr, envExample, compose, runbook] = await Promise.all([
    read("../docs/devops/adr-patient-photo-storage.md"),
    read("../.env.example"),
    read("../docker-compose.deploy.yml"),
    read("../docs/devops/production-runbook.md"),
  ]);
  const { checkPhotoPolicy } = await import("../scripts/check-photo-policy.js");
  const policy = checkPhotoPolicy({ adr, envExample, compose });
  assert.equal(policy.storage.production, "postgres-bytea");
  assert.equal(policy.upload.maxBytes, 16_777_216);
  assert.equal(policy.upload.maxDecodedPixels, 50_000_000);
  assert.equal(policy.stored.maxEdge, 2_560);
  assert.equal(policy.thumbnail.maxEdge, 320);
  assert.equal(policy.processing.retainMetadata, false);
  assert.equal(policy.retention.clinical, "same-as-visits");
  assert.deepEqual(policy.ai, { allowedField: "hasPhoto", sendContent: false, separateDecisionRequired: true });
  assert.equal(policy.deployment.status, "blocked-pending-owner-approval");
  assert.ok(runbook.includes("](adr-patient-photo-storage.md)"));
  for (const [label, scenario] of [["Typical", policy.growth.typical], ["Busy", policy.growth.busy]]) {
    const { photosPerYear, meanPhotoKiB, meanThumbnailKiB } = scenario;
    const yearlyGiB = photosPerYear * (meanPhotoKiB + meanThumbnailKiB) / 1024 ** 2;
    const count = photosPerYear.toLocaleString("en-US");
    assert.ok(adr.includes(`| ${label} | ${count} | ${(meanPhotoKiB).toLocaleString("en-US")} + ${meanThumbnailKiB} KiB | ` +
      `${yearlyGiB.toFixed(2)} GiB | ${(yearlyGiB * 5).toFixed(2)} GiB |`), label);
  }

  for (const [from, to] of [
    ["# VET_STORAGE=postgres", "# VET_STORAGE=sqlite"],
    ['"production":"postgres-bytea"', '"production":"sqlite-blob"'],
    ['"maxBytes":16777216', '"maxBytes":16777215'],
    ['"clinical":"same-as-visits"', '"clinical":"snapshot-ttl"'],
    ['"sendContent":false', '"sendContent":true'],
  ]) {
    assert.ok(envExample.includes(from), from);
    assert.throws(() => checkPhotoPolicy({ adr, envExample: envExample.replace(from, to), compose }), /ENV_POLICY_MISMATCH/);
  }
  assert.throws(
    () => checkPhotoPolicy({ adr, envExample, compose: compose.replace('${VET_STORAGE:-sqlite}', "sqlite") }),
    /DEPLOYMENT_POLICY_MISMATCH/,
  );
  assert.throws(
    () => checkPhotoPolicy({ adr: adr.replace(/"meanPhotoKiB": 600/, '"meanPhotoKiB": 60000'), envExample, compose }),
    /INVALID_GROWTH_ASSUMPTIONS/,
  );
});
