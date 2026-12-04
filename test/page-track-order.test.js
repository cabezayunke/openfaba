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

it('lets the tracks of a new figure be put in order before it is created', async () => {
  const { dom, window, document, requests, names, move } = openPage();
  try {
    await waitFor(() => document.querySelector('#custom-grid .content-item'));
    const files = ['b10.mp3', 'a.mp3', 'b2.mp3'].map((name) => new window.File([name], name, { type: 'audio/mpeg' }));
    const input = document.getElementById('custom-files');
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new window.Event('change'));

    expect(document.getElementById('order-new').hidden).toBe(false);
    expect(names('order-new')).toEqual(['a', 'b2', 'b10']); // natural file name order to start
    move('order-new', 2, 'up');
    expect(names('order-new')).toEqual(['a', 'b10', 'b2']);
    expect(document.activeElement.getAttribute('aria-label')).toBe('Move b10 up'); // keyboard stays on it

    document.getElementById('custom-name').value = 'New';
    await window.createCustomFigure(new window.Event('submit'));

    expect(requests.filter((r) => r.method === 'PUT').map((r) => [r.path, r.body.name])).toEqual([
      ['/api/custom/5001/tracks/1?title=a', 'a.mp3'],
      ['/api/custom/5001/tracks/2?title=b10', 'b10.mp3'],
      ['/api/custom/5001/tracks/3?title=b2', 'b2.mp3'],
    ]);
  } finally {
    dom.window.close();
  }
});

it('creates a figure in file name order when the files were picked before the page loaded', async () => {
  const { dom, window, document, requests } = openPage();
  try {
    await waitFor(() => document.querySelector('#custom-grid .content-item'));
    const files = ['b.mp3', 'a.mp3'].map((name) => new window.File([name], name, { type: 'audio/mpeg' }));
    Object.defineProperty(document.getElementById('custom-files'), 'files', { value: files }); // no change event
    document.getElementById('custom-name').value = 'New';

    await window.createCustomFigure(new window.Event('submit'));

    expect(requests.filter((r) => r.method === 'PUT').map((r) => r.body.name)).toEqual(['a.mp3', 'b.mp3']);
  } finally {
    dom.window.close();
  }
});

it("reorders an existing figure's tracks, shown by their titles", async () => {
  const { dom, window, document, requests, names, move } = openPage();
  try {
    await waitFor(() => document.querySelector('#custom-grid .content-item'));
    [...document.querySelectorAll('#custom-grid button')].find((b) => b.textContent === 'Order tracks').click();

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
