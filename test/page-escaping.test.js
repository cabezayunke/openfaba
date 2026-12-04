import { JSDOM, VirtualConsole } from 'jsdom';
import { pageHtml } from './page.js';

const html = pageHtml();

// Data a hostile or broken myFaba API (or a crafted device folder) could return.
// Each one tries to break out of HTML text, an attribute, or a quoted onclick argument.
const EVIL_TITLE = `<img src=x onerror="window.pwned='title'">"'); window.pwned='title-js';//`;
const EVIL_IMAGE = `x" onerror="window.pwned='image`;
const EVIL_ID = `1'); window.pwned='id'; ('`;
const EVIL_FOLDER = `K9999'); window.pwned='folder'; ('<b>`;

const API = {
  '/api/faba/status': { connected: true, contents: [{ folder: EVIL_FOLDER, trackCount: 1 }] },
  '/api/auth/status': { authenticated: true },
  '/api/content/characters': { data: [{ id: EVIL_ID, characterDir: 'K0128', title: EVIL_TITLE, characterImage: EVIL_IMAGE }] },
  '/api/content/audio/0': { data: [{ characterDir: 'K0128', chapters: [{ audioUrl: 'https://myfaba.s3.amazonaws.com/a', title: 't' }] }] },
  '/api/custom': { connected: true, figures: [{ id: '5000', name: EVIL_TITLE, folder: 'K5000', nfcText: '02190530500000', trackCount: 1 }] },
};

let dom;
let scriptErrors;

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page to render');
}

beforeEach(async () => {
  scriptErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => scriptErrors.push(error));

  // Runs the page's own inline script. External scripts (the QR library) are not loaded.
  dom = new JSDOM(html, {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(window) {
      window.fetch = async (path) => ({ ok: true, json: async () => structuredClone(API[path] ?? {}) });
    },
  });

  const { document } = dom.window;
  await waitFor(
    () => document.querySelector('#content-grid .content-item') && document.querySelector('.faba-folder') && document.querySelector('#custom-grid .content-item'),
  );
});

afterEach(() => dom.window.close()); // also stops the page's 5-second status poll

describe('content grid', () => {
  it('shows the title as text and creates no element from it', () => {
    const { document } = dom.window;

    expect(document.querySelector('.content-item h3').textContent).toBe(EVIL_TITLE);
    expect(document.querySelectorAll('[onerror]')).toHaveLength(0);
  });

  it('keeps the image URL inside the src attribute', () => {
    const img = dom.window.document.querySelector('.content-item img');

    expect(img.getAttribute('src')).toBe(EVIL_IMAGE);
    expect(img.getAttribute('alt')).toBe(EVIL_TITLE);
  });

  it('passes id, folder and title unchanged to the sync handler and runs nothing else', () => {
    const { window } = dom;
    const calls = [];
    window.syncCharacter = (...args) => calls.push(args);

    window.document.querySelector('.content-item .actions button').click();

    expect(calls).toEqual([[EVIL_ID, 'K0128', EVIL_TITLE]]);
    expect(window.pwned).toBeUndefined();
  });
});

describe('device folder list', () => {
  it('shows the folder name as text', () => {
    const name = dom.window.document.querySelector('.faba-folder-name');

    expect(name.textContent).toBe(EVIL_FOLDER);
    expect(name.querySelector('b')).toBeNull();
  });

  it('passes the folder name unchanged to the delete handler and runs nothing else', () => {
    const { window } = dom;
    const calls = [];
    window.deleteCharacter = (...args) => calls.push(args);

    window.document.querySelector('.faba-folder-delete').click();

    expect(calls).toEqual([[EVIL_FOLDER]]);
    expect(window.pwned).toBeUndefined();
  });

  it('passes the folder name unchanged to the player and runs nothing else', () => {
    const { window } = dom;
    const calls = [];
    window.togglePlay = (...args) => calls.push(args);

    window.document.querySelector('.faba-folder .btn-play').click();

    expect(calls).toEqual([[`device-${EVIL_FOLDER}`]]);
    expect(window.pwned).toBeUndefined();
  });
});

describe('custom figures', () => {
  it('shows the name as text and creates no element from it', () => {
    const { document } = dom.window;

    expect(document.querySelector('#custom-grid h3').textContent).toBe(EVIL_TITLE);
    expect(document.querySelectorAll('[onerror]')).toHaveLength(0);
  });

  it('passes the figure ID unchanged to the handlers and runs nothing else', () => {
    const { window } = dom;
    const calls = [];
    for (const name of ['pickCustomTracks', 'renameCustomFigure', 'deleteCustomFigure', 'togglePlay']) {
      window[name] = (...args) => calls.push([name, ...args]);
    }

    for (const button of window.document.querySelectorAll('#custom-grid .actions button, #custom-grid .btn-play')) button.click();

    expect(calls).toEqual([
      ['togglePlay', 'K5000'],
      ['pickCustomTracks', '5000'],
      ['renameCustomFigure', '5000'],
      ['deleteCustomFigure', '5000'],
    ]);
    expect(window.pwned).toBeUndefined();
  });
});

it('runs the page script without errors', () => {
  expect(scriptErrors).toEqual([]);
  expect(dom.window.pwned).toBeUndefined();
});

describe('third-party script', () => {
  it('loads html5-qrcode with a Subresource Integrity hash', () => {
    const script = new JSDOM(html).window.document.querySelector('script[src*="html5-qrcode"]');

    expect(script.getAttribute('integrity')).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
    expect(script.getAttribute('crossorigin')).toBe('anonymous');
  });
});
