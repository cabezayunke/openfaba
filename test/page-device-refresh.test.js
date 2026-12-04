import { JSDOM } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

it('says the box is being read instead of showing an empty list, and Refresh reads it again', async () => {
  const requests = [];
  let answerStatus;
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.fetch = (path) => {
        requests.push(path);
        if (path.startsWith('/api/faba/status')) {
          // The box answers only when the test says so, like a slow box.
          return new Promise((resolve) => {
            answerStatus = (contents) => resolve({ ok: true, status: 200, json: async () => ({ connected: true, contents }) });
          });
        }
        const body = { '/api/auth/status': { authenticated: false }, '/api/custom': { connected: true, figures: [] } }[path] ?? {};
        return Promise.resolve({ ok: true, status: 200, json: async () => body });
      };
    },
  });
  const { document } = dom.window;
  const folders = () => document.getElementById('faba-folders').textContent.trim();
  const button = document.getElementById('faba-refresh');

  try {
    expect(folders()).toBe('Reading the device…');
    answerStatus([{ folder: 'K0128', trackCount: 3 }]);
    await waitFor(() => folders().includes('K0128'));

    button.click();

    expect(requests.at(-1)).toBe('/api/faba/status?refresh=1');
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Reading…');
    expect(folders()).toContain('K0128'); // the last list stays while the box is read
    answerStatus([{ folder: 'K0128', trackCount: 3 }, { folder: 'K0200', trackCount: 1 }]);
    await waitFor(() => !button.disabled);
    expect(button.textContent).toBe('Refresh');
    expect(folders()).toContain('K0200');
  } finally {
    dom.window.close();
  }
});
