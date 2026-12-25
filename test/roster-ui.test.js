// #138 DB-05 UI contract: the admin roster page (public/roster.html + public/roster.js). The page's pure helpers are
// imported in Node; the HTML is checked for the controls the admin flow needs. The live API flow is the e2e test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { editPayload, rosterRowHtml, createPayload } from "../public/roster.js";

test("UI AC2: the roster page offers add, edit, deactivate and reactivate, and never a delete", async () => {
  const html = await readFile(new URL("../public/roster.html", import.meta.url), "utf8");
  for (const id of ["roster-form", "roster-table", "roster-status", "vet-name", "vet-specialty", "vet-staff-id", "vet-dea", "vet-dea-expires"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /<script type="module" src="\/roster\.js"><\/script>/);
  assert.doesNotMatch(html, /delete/i);
  const index = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(index, /href="\/roster\.html"/, "the main page links admins to the roster page");
});

test("UI AC2/AC3: rows show the masked DEA only, escape text, and offer the right toggle with the row revision", () => {
  const row = rosterRowHtml({ id: "vet-0011", name: "Dr. <b>A</b>", specialty: "Dentistry", staffId: null, deaRegistrationMasked: "*******63",
    deaExpiresAt: "2030-06-30", active: true, revision: 3 });
  assert.match(row, /Dr\. &lt;b&gt;A&lt;\/b&gt;/);
  assert.match(row, /\*\*\*\*\*\*\*63/);
  assert.match(row, /data-action="deactivate"/);
  assert.match(row, /data-revision="3"/);
  assert.doesNotMatch(rosterRowHtml({ id: "v", name: "B", active: false, revision: 1 }), /data-action="deactivate"/);
  assert.match(rosterRowHtml({ id: "v", name: "B", active: false, revision: 1 }), /data-action="reactivate"/);
});

test("UI AC2: payloads send only roster fields, blank optional fields clear, and edits carry expectedRevision", () => {
  assert.deepEqual(createPayload({ name: " Dr. A ", specialty: "", staffId: "", deaRegistration: "", deaExpiresAt: "" }), { name: " Dr. A " });
  assert.deepEqual(createPayload({ name: "Dr. A", deaRegistration: "AN1234563", deaExpiresAt: "2030-01-01", extra: "x" }),
    { name: "Dr. A", deaRegistration: "AN1234563", deaExpiresAt: "2030-01-01" });
  assert.deepEqual(editPayload({ active: false }, 4), { active: false, expectedRevision: 4 });
  assert.deepEqual(editPayload({ specialty: "" }, 2), { specialty: null, expectedRevision: 2 });
});
