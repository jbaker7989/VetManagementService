import test from "node:test";
import assert from "node:assert/strict";
import * as history from "../public/history.js";

const id = "v-0012";
const scheduledAt = "2099-07-15T13:00:00.000Z";
const checkedInAt = "2026-04-12T00:30:00.000Z";
const createdAt = "2026-04-08T13:00:00.000Z";

test("#93 AC1/AC2 unit: scheduled, checked-in and created timestamps have nullish precedence", () => {
  assert.equal(history.visitHistoryDateLabel({ id, scheduledAt, checkedInAt, createdAt }), new Date(scheduledAt).toLocaleDateString());
  assert.equal(history.visitHistoryDateLabel({ id, scheduledAt: null, checkedInAt, createdAt }), new Date(checkedInAt).toLocaleDateString());
  assert.equal(history.visitHistoryDateLabel({ id, checkedInAt: null, createdAt }), new Date(createdAt).toLocaleDateString());
});

test("#93 AC1 unit: an invalid selected timestamp uses the ID", () => {
  assert.equal(history.visitHistoryDateLabel({ id, scheduledAt: "invalid", checkedInAt, createdAt }), id);
  assert.equal(history.visitHistoryDateLabel({ id, checkedInAt: "", createdAt }), id);
});

test("#93 AC1 unit: omitted and null dates use the ID", () => {
  assert.equal(history.visitHistoryDateLabel({ id }), id);
  assert.equal(history.visitHistoryDateLabel({ id, scheduledAt: null, checkedInAt: null, createdAt: null }), id);
});

// Round 20 validation V3: a date-only value is a calendar date, not UTC midnight, so a clinic west of UTC
// must not see the previous day.
test("#93 AC1 unit: a date-only timestamp shows that calendar day in every time zone", (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  for (const tz of ["America/Los_Angeles", "UTC", "Pacific/Kiritimati"]) {
    process.env.TZ = tz;
    assert.equal(history.visitHistoryDateLabel({ id, scheduledAt: "2026-04-12" }), new Date(2026, 3, 12).toLocaleDateString(), tz);
    assert.equal(history.visitHistoryDateLabel({ id, checkedInAt: "2026-02-30" }), id, `${tz}: an impossible date uses the ID`);
  }
});
