import { JSDOM } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => structuredClone(body) });

function openPage(extraRoutes = {}) {
  const requests = [];
  const downloads = [];
  const alerts = [];
  const routes = {
    'GET /api/faba/status': json({ connected: true, contents: [] }),
    'GET /api/auth/status': json({ authenticated: true }),
    'GET /api/content/characters': json({ data: [{ id: 1, characterDir: 'K478', title: 'Tea' }] }),
    'GET /api/content/audio/0': json({ data: [{ characterDir: 'K478', chapters: [{ audioUrl: 'a' }] }] }),
    'GET /api/custom': json({
      connected: true,
      figures: [{ id: '5000', name: 'Grandma reads', folder: 'K5000', nfcText: '02190530500000', trackCount: 1 }],
    }),
    ...extraRoutes,
  };
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.alert = (message) => alerts.push(message);
      window.URL.createObjectURL = () => 'blob:zip';
      window.URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = function () {
        downloads.push({ href: this.href, name: this.download });
      };
      window.fetch = async (path, options = {}) => {
        const key = `${options.method ?? 'GET'} ${path}`;
        requests.push({ key, body: options.body });
        return routes[key] ?? json({});
      };
    },
  });
  const { document } = dom.window;
  const button = (scope, text) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent.trim() === text);
  return { dom, document, button, requests, downloads, alerts };
}

const zipResponse = (fileName) => ({
  ok: true,
  status: 200,
  headers: { get: (name) => (name === 'Content-Disposition' ? `attachment; filename="x.zip"; filename*=UTF-8''${encodeURIComponent(fileName)}` : null) },
  blob: async () => new Blob(['zip']),
});

it('downloads your content and custom figures as zips, under their own names', async () => {
  const { dom, button, downloads } = openPage({
    'GET /api/content/K0478/download': zipResponse('Tea.zip'),
    'GET /api/custom/5000/download': zipResponse('Grandma réads.zip'),
  });
  try {
    await waitFor(() => button('#content-grid', 'Download MP3') && button('#custom-grid', 'Download MP3'));

    await dom.window.eval(button('#content-grid', 'Download MP3').getAttribute('onclick'));
    await dom.window.eval(button('#custom-grid', 'Download MP3').getAttribute('onclick'));

    expect(downloads).toEqual([
      { href: 'blob:zip', name: 'Tea.zip' },
      { href: 'blob:zip', name: 'Grandma réads.zip' },
    ]);
  } finally {
    dom.window.close();
  }
});

it("shows the server's error instead of downloading it", async () => {
  const { dom, button, downloads, alerts } = openPage({
    'GET /api/content/K0478/download': json({ error: 'Not on your account' }, 404),
  });
  try {
    await waitFor(() => button('#content-grid', 'Download MP3'));

    await dom.window.eval(button('#content-grid', 'Download MP3').getAttribute('onclick'));

    expect(downloads).toEqual([]);
    expect(alerts).toEqual(['Download failed: Not on your account']);
  } finally {
    dom.window.close();
  }
});

it('restores a backup and says what was restored and skipped', async () => {
  const { dom, document, requests, alerts } = openPage({
    'POST /api/custom/restore': json({
      restored: [{ id: '5000', name: 'Grandma reads', trackCount: 3 }],
      skipped: [{ id: '5001', name: 'Songs', reason: 'This ID is already used on the box' }],
    }),
  });
  try {
    await waitFor(() => document.getElementById('faba-status-text').textContent === 'FABA connected');
    const input = document.getElementById('custom-restore-file');
    const file = new dom.window.File(['zip'], 'backup.zip', { type: 'application/zip' });
    Object.defineProperty(input, 'files', { value: [file] });

    await dom.window.restoreCustomFigures({ target: input });

    expect(requests.find((r) => r.key === 'POST /api/custom/restore').body).toBe(file);
    expect(alerts).toEqual(['Restored Grandma reads (K5000, 3 tracks)\nSkipped Songs: This ID is already used on the box']);
  } finally {
    dom.window.close();
  }
});
