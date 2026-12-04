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

function openPage({ youtube, createFigure = () => json({ id: '5001', name: 'New', folder: 'K5001', nfcText: '02190530500100', trackCount: 0, tracks: [] }) } = {}) {
  const requests = [];
  const alerts = [];
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.alert = (message) => alerts.push(message);
      window.fetch = async (path, options = {}) => {
        const method = options.method ?? 'GET';
        requests.push({ method, path, body: options.body });
        if (path === '/api/youtube') return youtube(JSON.parse(options.body).url);
        if (method === 'POST' && path === '/api/custom') return createFigure(JSON.parse(options.body));
        return json(
          {
            'GET /api/faba/status': { connected: true, contents: [] },
            'GET /api/auth/status': { authenticated: false },
            'GET /api/custom': {
              connected: true,
              figures: [{ id: '5000', name: 'Songs', folder: 'K5000', nfcText: '02190530500000', trackCount: 2, tracks: [] }],
            },
          }[`${method} ${path}`] ?? {},
        );
      };
    },
  });
  const { window } = dom;
  const { document } = window;
  const $ = (id) => document.getElementById(id);
  const names = () => [...document.querySelectorAll('#order-modal .track-order-name')].map((el) => el.textContent);
  const file = (name, type = 'audio/mpeg') => new window.File([name], name, { type });
  const uploads = () => requests.filter((r) => r.method === 'PUT').map((r) => [r.path, r.body.name]);
  const ready = () => waitFor(() => document.querySelector('#custom-grid .content-item') && $('faba-status-text').textContent === 'FABA connected');
  return { dom, window, document, $, names, file, uploads, requests, alerts, ready };
}

it('creates a figure from picked and dropped MP3s, in the order set in the modal', async () => {
  const { dom, window, $, names, file, uploads, ready } = openPage();
  try {
    await ready();
    window.openTracksModal();
    expect($('tracks-modal').classList.contains('hidden')).toBe(false);
    expect($('tracks-title').textContent).toBe('New figure');
    expect($('tracks-save').disabled).toBe(true); // nothing to add yet

    const picker = $('tracks-files');
    Object.defineProperty(picker, 'files', { value: [file('b10.mp3'), file('a.mp3')], configurable: true });
    picker.dispatchEvent(new window.Event('change'));
    const drop = new window.Event('drop', { cancelable: true });
    drop.dataTransfer = { files: [file('c.mp3')] };
    $('drop-zone').dispatchEvent(drop);

    expect(drop.defaultPrevented).toBe(true); // the browser doesn't open the file instead
    expect(names()).toEqual(['a', 'b10', 'c']);
    window.moveTrack('modal', 2, -1);
    window.removeTrack(0);
    expect(names()).toEqual(['c', 'b10']);

    $('tracks-name').value = 'New';
    await window.saveTracksModal(new window.Event('submit'));

    expect($('tracks-modal').classList.contains('hidden')).toBe(true);
    expect(uploads()).toEqual([
      ['/api/custom/5001/tracks/1?title=c', 'c.mp3'],
      ['/api/custom/5001/tracks/2?title=b10', 'b10.mp3'],
    ]);
  } finally {
    dom.window.close();
  }
});

it('leaves out dropped files that are not MP3s, and says so', async () => {
  const { dom, window, $, names, file, alerts, ready } = openPage();
  try {
    await ready();
    window.openTracksModal();
    const drop = new window.Event('drop', { cancelable: true });
    drop.dataTransfer = { files: [file('cover.jpg', 'image/jpeg'), file('a.mp3')] };
    $('drop-zone').dispatchEvent(drop);

    expect(names()).toEqual(['a']);
    expect(alerts).toEqual(['1 file is not MP3 and was left out.']);
  } finally {
    dom.window.close();
  }
});

it("adds a YouTube video's audio, shown as downloading until it arrives, then after the figure's tracks", async () => {
  let answer;
  const { dom, window, $, names, uploads, requests, ready } = openPage({
    youtube: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  try {
    await ready();
    window.document.querySelector('#custom-grid button[aria-label="Add tracks"]').click();
    expect($('tracks-title').textContent).toBe('Add tracks to "Songs"');
    expect($('tracks-name').hidden).toBe(true);

    $('tracks-youtube').value = 'https://youtu.be/abc';
    const adding = window.addYouTubeTrack();

    expect(JSON.parse(requests.find((r) => r.path === '/api/youtube').body)).toEqual({ url: 'https://youtu.be/abc' });
    expect(names()).toEqual(['Downloading https://youtu.be/abc…']);
    expect([$('tracks-save').disabled, $('tracks-save').textContent]).toEqual([true, 'Downloading…']);

    answer({
      ok: true,
      status: 200,
      headers: { get: (name) => (name === 'X-Track-Title' ? encodeURIComponent('Canción de cuna') : null) },
      blob: async () => new window.Blob(['mp3']),
    });
    await adding;

    expect(names()).toEqual(['Canción de cuna']);
    expect([$('tracks-save').disabled, $('tracks-save').textContent]).toEqual([false, 'Add 1 track']);
    await window.saveTracksModal(new window.Event('submit'));
    expect(uploads()).toEqual([[`/api/custom/5000/tracks/3?title=${encodeURIComponent('Canción de cuna')}`, 'Canción de cuna.mp3']]);
  } finally {
    dom.window.close();
  }
});

it("drops a YouTube link that couldn't be downloaded and says why", async () => {
  const { dom, window, $, names, alerts, ready } = openPage({
    youtube: async () => json({ error: 'YouTube downloads need yt-dlp and ffmpeg on this computer: brew install yt-dlp ffmpeg' }, 501),
  });
  try {
    await ready();
    window.openTracksModal();
    $('tracks-youtube').value = 'https://youtu.be/abc';

    await window.addYouTubeTrack();

    expect(names()).toEqual([]);
    expect(alerts).toEqual([
      "Couldn't add https://youtu.be/abc: YouTube downloads need yt-dlp and ffmpeg on this computer: brew install yt-dlp ffmpeg",
    ]);
  } finally {
    dom.window.close();
  }
});

it('closes with Cancel or Escape without adding anything', async () => {
  const { dom, window, $, file, uploads, ready } = openPage();
  try {
    await ready();
    window.openTracksModal();
    window.addTrackFiles([file('a.mp3')]);

    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));

    expect($('tracks-modal').classList.contains('hidden')).toBe(true);
    expect(uploads()).toEqual([]);
    window.openTracksModal();
    expect(window.document.querySelectorAll('#order-modal li')).toHaveLength(0); // starts empty again
  } finally {
    dom.window.close();
  }
});

it('keeps the modal and its tracks when the figure cannot be created', async () => {
  const { dom, window, $, names, file, alerts, uploads, ready } = openPage({
    createFigure: () => json({ error: 'FABA not connected' }, 400),
  });
  try {
    await ready();
    window.openTracksModal();
    window.addTrackFiles([file('a.mp3')]);
    $('tracks-name').value = 'New';

    await window.saveTracksModal(new window.Event('submit'));

    expect(alerts).toEqual(['Error: FABA not connected']);
    expect($('tracks-modal').classList.contains('hidden')).toBe(false);
    expect(names()).toEqual(['a']);
    expect($('tracks-save').disabled).toBe(false); // can try again
    expect(uploads()).toEqual([]);
  } finally {
    dom.window.close();
  }
});

it('creates the figure once when Save is pressed twice, and asks for a name first', async () => {
  let created = 0;
  let finishCreating;
  const { dom, window, $, file, alerts, ready } = openPage({
    createFigure: () =>
      new Promise((resolve) => {
        created++;
        finishCreating = () => resolve(json({ id: '5001', name: 'New', folder: 'K5001', nfcText: '02190530500100', trackCount: 0, tracks: [] }));
      }),
  });
  try {
    await ready();
    window.openTracksModal();
    window.addTrackFiles([file('a.mp3')]);
    $('tracks-name').value = '   ';
    await window.saveTracksModal(new window.Event('submit'));
    expect(alerts).toEqual(['Give the figure a name.']);

    $('tracks-name').value = 'New';
    const first = window.saveTracksModal(new window.Event('submit'));
    const second = window.saveTracksModal(new window.Event('submit'));
    finishCreating();
    await Promise.all([first, second]);

    expect(created).toBe(1);
  } finally {
    dom.window.close();
  }
});

it('stops a file dropped outside the drop zone from opening in the browser while the modal is open', async () => {
  const { dom, window, ready } = openPage();
  try {
    await ready();
    const dropOnPage = () => {
      const drop = new window.Event('drop', { cancelable: true, bubbles: true });
      window.document.body.dispatchEvent(drop);
      return drop.defaultPrevented;
    };
    expect(dropOnPage()).toBe(false); // the page is left alone otherwise

    window.openTracksModal();

    expect(dropOnPage()).toBe(true);
  } finally {
    dom.window.close();
  }
});

it('drops a download quietly when the modal was closed while it ran', async () => {
  let answer;
  const { dom, window, $, names, alerts, ready } = openPage({
    youtube: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  try {
    await ready();
    window.openTracksModal();
    $('tracks-youtube').value = 'https://youtu.be/abc';
    const adding = window.addYouTubeTrack();
    window.closeTracksModal();
    window.openTracksModal(); // a fresh, empty modal

    answer(json({ error: 'Video unavailable' }, 502));
    await adding;

    expect(alerts).toEqual([]);
    expect(names()).toEqual([]);
  } finally {
    dom.window.close();
  }
});
