import { JSDOM } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

function page(routes) {
  return new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.fetch = async (path) => {
        const body = await (routes[path] ?? {});
        return { ok: true, status: 200, json: async () => structuredClone(body) };
      };
    },
  });
}

it('says why the box could not be read instead of showing an empty list', async () => {
  const dom = page({
    '/api/faba/status': { connected: true, contents: null, error: 'EIO: i/o error, scandir' },
    '/api/auth/status': { authenticated: false },
    '/api/custom': { connected: true, figures: [] },
  });
  const folders = () => dom.window.document.getElementById('faba-folders').textContent.trim();

  try {
    await waitFor(() => folders().startsWith("Couldn't"));
    expect(folders()).toBe("Couldn't read the device (EIO: i/o error, scandir). Press Refresh to try again.");
  } finally {
    dom.window.close();
  }
});

it('marks your content as on the box once a slow box has been read', async () => {
  let answerStatus;
  const dom = page({
    '/api/faba/status': new Promise((resolve) => {
      answerStatus = resolve;
    }),
    '/api/auth/status': { authenticated: true },
    '/api/content/characters': { data: [{ id: 1, characterDir: 'K0128', title: 'Tea' }] },
    '/api/content/audio/0': { data: [{ characterDir: 'K0128', chapters: [{ audioUrl: 'a' }] }] },
    '/api/custom': { connected: true, figures: [] },
  });
  const { document } = dom.window;
  const deleteButton = () => document.querySelector('#content-grid .btn-danger');

  try {
    await waitFor(() => document.querySelector('#content-grid .btn-sync'));
    expect(deleteButton()).toBeNull(); // not known to be on the box yet

    answerStatus({ connected: true, contents: [{ folder: 'K0128', trackCount: 1 }] });

    await waitFor(() => deleteButton());
  } finally {
    dom.window.close();
  }
});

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
