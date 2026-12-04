import { jest } from '@jest/globals';
import { JSDOM, VirtualConsole } from 'jsdom';
import { readFileSync } from 'fs';
import { TextDecoder, TextEncoder } from 'util';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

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

it('keeps syncing when a single track fails, and shows no alert', async () => {
  await loadPage([
    event('download', 'Downloading', '', 1, 2),
    event('error', 'Track 1 failed', 'HTTP 403', 1, 2),
    event('download', 'Downloading', '', 2, 2),
    event('complete', 'Sync finished with errors', '1 OK, 1 failed', 2, 2),
    event('done', 'done', '{}', 2, 2),
  ]);

  await sync();

  expect(alert).not.toHaveBeenCalled();
});

it('alerts when the whole sync fails', async () => {
  await loadPage([event('error', 'FABA not connected', 'Connect the device and try again')]);

  await sync();

  expect(alert).toHaveBeenCalledWith('FABA not connected: Connect the device and try again');
});
