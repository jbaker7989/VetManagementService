// #243 `npm run test:browser` global setup: one headless Chrome for the whole run. Its DevTools endpoint reaches every
// test file process through VET_CHROME_WS, and test/browser/chrome.js opens each page in its own browser context.
import { launchChrome } from './chrome.js';

let chrome;

export async function globalSetup() {
  if (!process.env.QA_CHROME) return; // each browser test then fails with its usual "Set QA_CHROME" message
  chrome = await launchChrome();
  process.env.VET_CHROME_WS = chrome.wsEndpoint;
}

export async function globalTeardown() {
  delete process.env.VET_CHROME_WS;
  await chrome?.close();
  chrome = undefined;
}
