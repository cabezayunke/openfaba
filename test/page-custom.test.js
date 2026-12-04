import { JSDOM, VirtualConsole } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

it('adds tracks after the existing ones, in natural file name order', async () => {
  const requests = [];
  const scriptErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => scriptErrors.push(error));
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(window) {
      window.fetch = async (path, options = {}) => {
        requests.push({ method: options.method || 'GET', path, body: options.body?.name });
        const body = {
          '/api/faba/status': { connected: true, contents: [] },
          '/api/auth/status': { authenticated: false },
          '/api/custom': { connected: true, figures: [{ id: '5000', name: 'Songs', folder: 'K5000', nfcText: '02190530500000', trackCount: 2 }] },
        }[path] ?? { success: true };
        return { ok: true, status: 200, json: async () => structuredClone(body) };
      };
    },
  });
  const { window } = dom;

  try {
    await waitFor(() => window.document.querySelector('#custom-grid .content-item'));
    window.pickCustomTracks('5000');
    const files = ['b10.mp3', 'a.mp3', 'b2.mp3'].map((name) => new window.File(['x'], name, { type: 'audio/mpeg' }));
    await window.addCustomTracks({ target: { files, value: 'picked' } });

    expect(requests.filter((r) => r.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/api/custom/5000/tracks/3?title=a', body: 'a.mp3' },
      { method: 'PUT', path: '/api/custom/5000/tracks/4?title=b2', body: 'b2.mp3' },
      { method: 'PUT', path: '/api/custom/5000/tracks/5?title=b10', body: 'b10.mp3' },
    ]);
    expect(scriptErrors).toEqual([]);
  } finally {
    window.close();
  }
});

it('asks for the box when it is not connected, since the names are saved on it', async () => {
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.fetch = async (path) => {
        const body = {
          '/api/faba/status': { connected: false, contents: [] },
          '/api/auth/status': { authenticated: false },
          '/api/custom': { connected: false, figures: [] },
        }[path] ?? {};
        return { ok: true, status: 200, json: async () => structuredClone(body) };
      };
    },
  });

  try {
    await waitFor(() => dom.window.document.getElementById('custom-grid').textContent.includes('Connect the FABA'));
  } finally {
    dom.window.close();
  }
});
