import { JSDOM, VirtualConsole } from 'jsdom';
import { pageHtml } from './page.js';

// A fake html5-qrcode that behaves like 2.3.8: stop() *throws* unless the camera is running.
// Each test decides when start() resolves or rejects.
let scanners;
class FakeScanner {
  constructor() {
    this.running = false;
    this.stops = 0;
    this.started = new Promise((resolve, reject) => {
      this.allow = () => {
        this.running = true;
        resolve();
      };
      this.refuse = () => reject(new Error('NotAllowedError: Permission denied'));
    });
    scanners.push(this);
  }
  start() {
    return this.started;
  }
  stop() {
    if (!this.running) throw 'Cannot stop, scanner is not running or paused.';
    this.running = false;
    this.stops++;
    return Promise.resolve();
  }
}

let dom;
let scriptErrors;
const $ = (id) => dom.window.document.getElementById(id);
const isHidden = (id) => $(id).classList.contains('hidden');
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  scanners = [];
  scriptErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => scriptErrors.push(error));
  dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(window) {
      window.Html5Qrcode = FakeScanner;
      window.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
      window.console.error = () => {};
    },
  });
  dom.window.openQrScanner();
});

afterEach(() => dom.window.close());

it('closes with Cancel after the camera permission is refused', async () => {
  scanners[0].refuse();
  await settle();

  expect(isHidden('qr-manual-section')).toBe(false); // switched to manual entry
  dom.window.closeQrScanner();

  expect(isHidden('qr-modal')).toBe(true);
  expect(scriptErrors).toEqual([]);
});

it('can be opened again after a refused camera, and starts a new one', async () => {
  scanners[0].refuse();
  await settle();
  dom.window.closeQrScanner();

  dom.window.openQrScanner();

  expect(isHidden('qr-modal')).toBe(false);
  expect(scanners).toHaveLength(2);
});

it('turns the camera off when closed while it was still starting', async () => {
  dom.window.closeQrScanner();
  expect(isHidden('qr-modal')).toBe(true);

  scanners[0].allow();
  await settle();

  expect(scanners[0].running).toBe(false);
  expect(isHidden('qr-manual-section')).toBe(true); // a late result does not reopen anything
  expect(scriptErrors).toEqual([]);
});

it('stops a running camera on Cancel', async () => {
  scanners[0].allow();
  await settle();

  dom.window.closeQrScanner();

  expect(scanners[0].stops).toBe(1);
  expect(isHidden('qr-modal')).toBe(true);
});
