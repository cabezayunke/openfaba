import { JSDOM, VirtualConsole } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

it('plays tracks from the box and keeps showing them while the list is redrawn', async () => {
  const played = [];
  const scriptErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => scriptErrors.push(error));
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(window) {
      window.Audio = class {
        constructor(src) {
          this.src = src;
          this.paused = true;
          played.push(src);
        }
        play() {
          this.paused = false;
        }
        pause() {
          this.paused = true;
        }
        addEventListener() {}
      };
      window.fetch = async (path) => {
        const body = {
          '/api/faba/status': { connected: true, contents: [{ folder: 'K0128', trackCount: 3 }] },
          '/api/auth/status': { authenticated: false },
          '/api/custom': { connected: true, figures: [] },
        }[path] ?? {};
        return { ok: true, status: 200, json: async () => structuredClone(body) };
      };
    },
  });
  const { window } = dom;
  const { document } = window;

  try {
    await waitFor(() => document.querySelector('.faba-folder .btn-play'));
    document.querySelector('.faba-folder .btn-play').click();
    document.querySelector('.faba-folder .btn-player-nav:last-child').click();

    expect(played).toEqual(['/api/faba/tracks/K0128/1', '/api/faba/tracks/K0128/2']);

    window.renderFabaFolders(); // what every status check does

    expect(document.getElementById('player-track-device-K0128').textContent).toBe('Track 2 (2/3)');
    expect(document.querySelector('.faba-folder .btn-play').classList.contains('playing')).toBe(true);
    expect(scriptErrors).toEqual([]);
  } finally {
    window.close();
  }
});
