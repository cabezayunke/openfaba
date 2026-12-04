import { jest } from '@jest/globals';
import { JSDOM, VirtualConsole } from 'jsdom';
import { pageHtml } from './page.js';
import { TextDecoder, TextEncoder } from 'util';

const html = pageHtml();

// Progress events as server.js sends them from POST /api/sync/stream.
const event = (step, message, detail = '', progress = 0, total = 0) =>
  `data: ${JSON.stringify({ step, message, detail, progress, total })}\n\n`;

const API = {
  '/api/faba/status': { connected: true, contents: [] },
  '/api/auth/status': { authenticated: false },
  '/api/content/audio/1': { data: [{ characterDir: 'K0128', chapters: [{ audioUrl: 'https://myfaba.s3.amazonaws.com/a' }] }] },
};

let window;
let alert;

// Loads the page with a fake API; the sync stream answers with `syncEvents`.
async function loadPage(syncEvents) {
  alert = jest.fn();
  const dom = new JSDOM(html, {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(win) {
      win.alert = alert;
      win.TextDecoder = TextDecoder;
      const realSetTimeout = win.setTimeout.bind(win);
      win.setTimeout = (fn) => realSetTimeout(fn, 0); // skip the page's UI delays
      win.fetch = async (path) => {
        if (path === '/api/sync/stream') {
          const chunks = [new TextEncoder().encode(syncEvents.join(''))];
          return { body: { getReader: () => ({ read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true }) }) } };
        }
        return { ok: true, json: async () => structuredClone(API[path] ?? {}) };
      };
    },
  });
  window = dom.window;
  await new Promise((resolve) => setTimeout(resolve, 20)); // let the initial status checks finish
}

const sync = async () => {
  await window.syncCharacter('1', 'K0128', 'Test');
  await new Promise((resolve) => setTimeout(resolve, 20)); // let the page's timeouts run
};

afterEach(() => window.close());

const $ = (id) => window.document.getElementById(id);
const overlayOpen = () => !$('progress-overlay').classList.contains('hidden');
const closeButtonShown = () => !$('progress-close').classList.contains('hidden');
const results = (...list) => JSON.stringify({ success: true, results: list });

it('ends a successful sync with its summary, never the raw results, and closes by itself', async () => {
  await loadPage([
    event('download', 'Downloading', '', 1, 1),
    event('complete', 'Sync complete!', '1 tracks synced to FABA', 1, 1),
    event('done', 'done', results({ filename: 'CP01.MKI', success: true }), 1, 1),
  ]);
  let shown;
  const realHide = window.hideProgress;
  window.hideProgress = () => {}; // look at the overlay before it closes
  try {
    await window.syncCharacter('1', 'K0128', 'Test');
    shown = { title: $('progress-title').textContent, detail: $('progress-detail').textContent, close: closeButtonShown() };
  } finally {
    window.hideProgress = realHide;
  }

  expect(shown).toEqual({ title: 'Sync complete!', detail: '1 tracks synced to FABA', close: true });
  expect(alert).not.toHaveBeenCalled();
});

it('keeps syncing when a single track fails, then lists the failures and waits for Close', async () => {
  await loadPage([
    event('download', 'Downloading', '', 1, 2),
    event('error', 'Track 1 failed', 'HTTP 403', 1, 2),
    event('download', 'Downloading', '', 2, 2),
    event('complete', 'Sync finished with errors', '1 OK, 1 failed', 2, 2),
    event('done', 'done', results({ filename: 'CP01.MKI', success: false, error: 'HTTP 403' }, { filename: 'CP02.MKI', success: true }), 2, 2),
  ]);

  await sync();

  expect(alert).not.toHaveBeenCalled();
  expect(overlayOpen()).toBe(true);
  expect($('progress-title').textContent).toBe('1 of 2 tracks failed');
  expect($('progress-detail').textContent).toBe('CP01.MKI: HTTP 403\nPress Sync again to retry them.');
  expect($('progress-detail').textContent).not.toContain('{');
  expect(window.document.activeElement).toBe($('progress-close'));

  $('progress-close').click();

  expect(overlayOpen()).toBe(false);
});

it('shows why the whole sync failed in the overlay, closed with Close or Escape', async () => {
  await loadPage([event('error', 'FABA not connected', 'Connect the device and try again')]);

  await sync();

  expect(alert).not.toHaveBeenCalled();
  expect([$('progress-title').textContent, $('progress-detail').textContent]).toEqual(['FABA not connected', 'Connect the device and try again']);
  expect(closeButtonShown()).toBe(true);

  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));

  expect(overlayOpen()).toBe(false);
});

it('says so when the stream ends before the sync finished, instead of hanging', async () => {
  await loadPage([event('download', 'Downloading', '', 1, 2)]);

  await sync();

  expect($('progress-title').textContent).toBe('Sync stopped');
  expect(closeButtonShown()).toBe(true);
});

it("never closes the next task's overlay when a finished sync closes itself", async () => {
  await loadPage([
    event('complete', 'Sync complete!', '1 tracks synced to FABA', 1, 1),
    event('done', 'done', results({ filename: 'CP01.MKI', success: true }), 1, 1),
  ]);
  const timers = [];
  window.setTimeout = (fn) => timers.push(fn) && timers.length; // hold the page's timers
  window.clearTimeout = (id) => {
    if (id) timers[id - 1] = () => {};
  };
  await window.syncCharacter('1', 'K0128', 'Test');

  window.showProgress('download', 'Syncing another one', '', ''); // started within 1.5 s
  for (const fn of timers) fn();

  expect(overlayOpen()).toBe(true);
});

it('cannot be closed with Escape while the sync is still running', async () => {
  await loadPage([]);
  window.showProgress('download', 'Syncing', '', '');

  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));

  expect(overlayOpen()).toBe(true);
});
