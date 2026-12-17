import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const [html, app] = await Promise.all(['index.html', 'app.js'].map((f) => readFile(new URL(`../public/${f}`, import.meta.url), 'utf8')));
test("History panel starts hidden, exposes all filters and capability-gated record buttons", () => {
  assert.match(html, /id="historyPanel"[^>]*hidden/);
  for (const name of ['from', 'to', 'actorId', 'action', 'outcome', 'recordId']) assert.match(html, new RegExp(`name="${name}"`));
  assert.match(app, /if \(!capabilities.auditRead\) return/);
  assert.match(app, /addHistoryButton\(.*p.id/);
  assert.match(app, /addHistoryButton\(.*v.id/);
  assert.match(app, /hidden = !capabilities.auditExport/);
  assert.match(app, /historyRows\(.*escapeHtml\)/);
  assert.match(app, /URL.createObjectURL/);
  assert.match(app, /\/api\/audit\/export/);
});
