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
