// #37 browser end-to-end: the real History UI over the real protected API and SQLite (behind a test-only
// same-origin relay carrying the cookie from the real OIDC code flow). Synthetic fixtures only.
// The fixture lives in test/helpers/conversationViewerFixture.js (#264).
import test from "node:test";
import assert from "node:assert/strict";
import { conversationViewerFixture as fixture } from "../helpers/conversationViewerFixture.js";

test('Chromium admin History conversation tab renders messages as text with hashes and chain status', { timeout: 45000 }, async (t) => {
  const { dom } = await fixture(t, { harness: `
    let step = 0;
    const timer = setInterval(() => {
      const history = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && history) { history.click(); step++; }
      const tab = document.getElementById('conversationTab');
      if (step === 1 && tab && !tab.hidden) { tab.click(); step++; }
      const open = document.querySelector('[data-conversation-id]');
      if (step === 2 && open) { open.click(); step++; }
      const detail = document.getElementById('conversationMessages');
      if (step === 3 && detail?.textContent.includes('<script>')) {
        document.body.dataset.conversationQa = !window.xssExecuted && !detail.querySelector('script') && detail.textContent.includes('Hash:') && detail.textContent.includes('validation') && detail.children.length === 4 && document.getElementById('conversationChain').textContent.includes('intact') ? 'passed' : 'failed';
        clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
});

test('Chromium shows first broken chain row and repeated conversation reads create one alert', { timeout: 45000 }, async (t) => {
  const { dom, temp } = await fixture(t, { broken: true, harness: `
    let step = 0;
    const timer = setInterval(() => {
      const history = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && history) { history.click(); step++; }
      const tab = document.getElementById('conversationTab');
      if (step === 1 && tab && !tab.hidden) { tab.click(); step++; }
      const open = document.querySelector('[data-conversation-id]');
      if (step === 2 && open) { open.click(); step++; }
      if (step === 3 && document.getElementById('conversationMessages')?.children.length === 4) {
        const banner = document.getElementById('conversationChain');
        document.body.dataset.conversationQa = banner.textContent.includes('broken at row 2') && banner.getAttribute('role') === 'alert' ? 'passed' : 'failed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
  assert.equal((await temp.store.listAuditEvents({ action: 'agent_messages.chain_broken' })).length, 1);
});

test('Chromium veterinarian cannot open the admin conversation tab', { timeout: 45000 }, async (t) => {
  const { dom } = await fixture(t, { subject: 'oidc|vet-1', harness: `
    const timer = setInterval(() => {
      if (document.querySelector('.patient-row')) {
        const tab = document.getElementById('conversationTab');
        document.body.dataset.conversationQa = tab?.hidden && !document.querySelector('[aria-label="History for patient Order Cat"]') ? 'passed' : 'failed'; clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
});

test('Chromium conversation view shows the #56 hop tree by depth and parent, with legacy rows at the top level', { timeout: 45000 }, async (t) => {
  const { dom } = await fixture(t, { hops: true, harness: `
    let step = 0;
    const timer = setInterval(() => {
      const history = document.querySelector('[aria-label="History for patient Order Cat"]');
      if (step === 0 && history) { history.click(); step++; }
      const tab = document.getElementById('conversationTab');
      if (step === 1 && tab && !tab.hidden) { tab.click(); step++; }
      const open = document.querySelector('[data-conversation-id]');
      if (step === 2 && open) { open.click(); step++; }
      const detail = document.getElementById('conversationMessages');
      if (step === 3 && detail?.children.length === 4) {
        const [legacy, root, child, reply] = [...detail.children];
        const depths = [legacy, root, child, reply].map((row) => row.dataset.depth ?? 'none').join(',');
        const rootId = root.dataset.messageId;
        const ok = depths === 'none,1,2,2' && !legacy.textContent.includes('Hop depth') && root.textContent.includes('Hop depth 1')
          && child.textContent.includes('Hop depth 2') && child.textContent.includes('Parent message: ' + rootId)
          && reply.textContent.includes('Parent message: ' + child.dataset.messageId) && child.classList.contains('hop-depth-2');
        document.body.dataset.conversationQa = ok ? 'passed' : 'failed:' + depths;
        clearInterval(timer);
      }
    }, 80);
  ` });
  assert.equal((dom.match(/data-conversation-qa="([^"]*)"/) ?? [null, 'no result'])[1], 'passed');
});
