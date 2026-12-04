import { JSDOM } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

function openPage() {
  const requests = [];
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.alert = (message) => requests.push({ alert: message });
      window.fetch = async (path, options = {}) => {
        const method = options.method ?? 'GET';
        requests.push({ method, path, body: options.body });
        const body =
          {
            'GET /api/faba/status': { connected: true, contents: [] },
            'GET /api/auth/status': { authenticated: false },
            'GET /api/custom': {
              connected: true,
              figures: [
                { id: '5000', name: 'Songs', folder: 'K5000', nfcText: '02190530500000', trackCount: 3, tracks: ['Intro', null, 'Outro'] },
              ],
            },
            'POST /api/custom': { id: '5001', name: 'New', folder: 'K5001', nfcText: '02190530500100', trackCount: 0, tracks: [] },
          }[`${method} ${path}`] ?? {};
        return { ok: true, status: 200, json: async () => structuredClone(body) };
      };
    },
  });
  const { window } = dom;
  const { document } = window;
  const names = (listId) => [...document.querySelectorAll(`#${listId} .track-order-name`)].map((el) => el.textContent);
  const move = (listId, index, direction) =>
    document.querySelectorAll(`#${listId} li`)[index].querySelectorAll('button')[direction === 'up' ? 0 : 1].click();
  return { dom, window, document, requests, names, move };
}

it("reorders an existing figure's tracks, shown by their titles", async () => {
  const { dom, window, document, requests, names, move } = openPage();
  try {
    await waitFor(() => document.querySelector('#custom-grid .content-item'));
    document.querySelector('#custom-grid button[aria-label="Order tracks"]').click();

    expect(names('order-5000')).toEqual(['Intro', 'Track 2', 'Outro']);
    expect(document.querySelector('#order-5000 li button').disabled).toBe(true); // the first can't go up
    move('order-5000', 2, 'up');
    move('order-5000', 1, 'up');
    expect(names('order-5000')).toEqual(['Outro', 'Intro', 'Track 2']);

    await window.saveTrackOrder('5000');

    const save = requests.find((r) => r.method === 'PUT');
    expect([save.path, JSON.parse(save.body)]).toEqual(['/api/custom/5000/order', { order: [3, 1, 2] }]);
    expect(document.getElementById('order-5000')).toBeNull(); // the editor closes
  } finally {
    dom.window.close();
  }
});
