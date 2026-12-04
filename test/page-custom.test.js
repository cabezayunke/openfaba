import { JSDOM } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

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
