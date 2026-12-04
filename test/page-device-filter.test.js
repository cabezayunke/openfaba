import { JSDOM } from 'jsdom';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

const ROUTES = {
  '/api/faba/status': {
    connected: true,
    contents: [
      { folder: 'K0010', trackCount: 8 },
      { folder: 'K0191', trackCount: 2 },
      { folder: 'K0200', trackCount: 3 },
      { folder: 'K0412', trackCount: 1 },
      { folder: 'K5000', trackCount: 1 },
    ],
  },
  '/known-figures.json': {
    K0010: { name: 'Il mondo secondo Tea!', language: 'Italian' },
    K0191: { name: 'FABA•ME Banana / FABA•ME Plátano', language: 'Italian, Spanish' },
    K0200: { name: 'La licorne fantastique', language: 'French' },
  },
  '/api/auth/status': { authenticated: false },
  '/api/custom': {
    connected: true,
    figures: [{ id: '5000', name: 'Grandma reads', folder: 'K5000', nfcText: '02190530500000', trackCount: 1 }],
  },
};

async function openPage(routes = ROUTES) {
  const played = [];
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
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
      window.fetch = async (path) => ({ ok: true, status: 200, json: async () => structuredClone(routes[path] ?? {}) });
    },
  });
  const { window } = dom;
  const { document } = window;
  const folders = () => [...document.querySelectorAll('.faba-folder-name')].map((el) => el.firstChild.textContent);
  await waitFor(() => folders().length === 5 && document.querySelectorAll('#faba-language option').length > 1);
  const search = (text) => {
    document.getElementById('faba-search').value = text;
    document.getElementById('faba-search').dispatchEvent(new window.Event('input'));
  };
  const pickLanguage = (language) => {
    document.getElementById('faba-language').value = language;
    document.getElementById('faba-language').dispatchEvent(new window.Event('change'));
  };
  return { dom, document, folders, search, pickLanguage, played };
}

it('offers each language once, sorted', async () => {
  const { dom, document } = await openPage();
  try {
    expect([...document.querySelectorAll('#faba-language option')].map((o) => o.textContent)).toEqual([
      'All languages',
      'French',
      'Italian',
      'Spanish',
    ]);
  } finally {
    dom.window.close();
  }
});

it('searches by name, folder or language, ignoring case', async () => {
  const { dom, folders, search } = await openPage();
  try {
    search('platano');
    expect(folders()).toEqual(['FABA•ME Banana / FABA•ME Plátano']);
    search('BANANA');
    expect(folders()).toEqual(['FABA•ME Banana / FABA•ME Plátano']);
    search('K0412');
    expect(folders()).toEqual(['K0412']);
    search('french');
    expect(folders()).toEqual(['La licorne fantastique']);
    search('nothing like this');
    expect(dom.window.document.getElementById('faba-folders').textContent.trim()).toBe('Nothing on the device matches');
    search('grandma');
    expect(folders()).toEqual(['Grandma reads']);
    search('');
    expect(folders()).toHaveLength(5);
  } finally {
    dom.window.close();
  }
});

it('filters by language, including figures sold in several, and combines with the search', async () => {
  const { dom, folders, search, pickLanguage } = await openPage();
  try {
    pickLanguage('Spanish');
    expect(folders()).toEqual(['FABA•ME Banana / FABA•ME Plátano']);
    pickLanguage('Italian');
    expect(folders()).toEqual(['Il mondo secondo Tea!', 'FABA•ME Banana / FABA•ME Plátano']);
    search('tea');
    expect(folders()).toEqual(['Il mondo secondo Tea!']);
  } finally {
    dom.window.close();
  }
});

it('shows the language of your own figures too, as the filter uses it', async () => {
  const { dom, document, pickLanguage } = await openPage({
    ...ROUTES,
    '/api/auth/status': { authenticated: true },
    '/api/content/characters': { data: [{ id: 1, characterDir: 'K0010', title: 'Tea (on my account)' }] },
    '/api/content/audio/0': { data: [] },
  });
  try {
    await waitFor(() => document.querySelector('#content-grid .content-card, #content-grid button'));
    pickLanguage('Italian');
    const tea = document.querySelector('#player-device-K0010').closest('.faba-folder');
    expect(tea.querySelector('.faba-folder-name').textContent).toBe('Tea (on my account)Italian');
  } finally {
    dom.window.close();
  }
});

it('keeps playing a figure that the filter hides, and shows it playing when it comes back', async () => {
  const { dom, document, search, played } = await openPage();
  try {
    document.querySelector('#player-device-K0200 .btn-play').click();

    search('tea');
    dom.window.nextTrack('device-K0200');
    search('');

    expect(played).toEqual(['/api/faba/tracks/K0200/1', '/api/faba/tracks/K0200/2']);
    expect(document.getElementById('player-track-device-K0200').textContent).toBe('Track 2 (2/3)');
    expect(document.querySelector('#player-device-K0200 .btn-play').classList.contains('playing')).toBe(true);
  } finally {
    dom.window.close();
  }
});
