import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { tmpdir } from 'os';
import { join } from 'path';
import { pageHtml } from './page.js';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

it('names the figures on the box from the known list, with their language, after your own and before the rest', async () => {
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.fetch = async (path) => {
        const body = {
          '/api/faba/status': {
            connected: true,
            contents: [
              { folder: 'K0412', trackCount: 2 },
              { folder: 'K0010', trackCount: 8 },
              { folder: 'K5000', trackCount: 1 },
            ],
          },
          '/known-figures.json': { K0010: { name: 'Il mondo secondo <Tea>!', language: 'Italian' } },
          '/api/auth/status': { authenticated: false },
          '/api/custom': {
            connected: true,
            figures: [{ id: '5000', name: 'Grandma reads', folder: 'K5000', nfcText: '02190530500000', trackCount: 1 }],
          },
        }[path] ?? {};
        return { ok: true, status: 200, json: async () => structuredClone(body) };
      };
    },
  });
  const { document } = dom.window;
  const names = () => [...document.querySelectorAll('.faba-folder-name')].map((el) => el.textContent);

  try {
    await waitFor(() => names().includes('Grandma reads') && names().some((n) => n.startsWith('Il mondo')));
    expect(names()).toEqual(['Grandma reads', 'Il mondo secondo <Tea>!Italian', 'K0412']);
    expect(document.querySelector('.faba-folder-language').textContent).toBe('Italian');
  } finally {
    dom.window.close();
  }
});

it('builds the known list from TAGS.md, joining the languages of a shared ID', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openfaba-tags-'));
  const tags = join(dir, 'TAGS.md');
  writeFileSync(
    tags,
    [
      '|  ID  | Language | Figure Name | SKU | NFC Tag Data |',
      '| ---- | -------- | ----------- | --- | ------------ |',
      '| 0010 | Italian  | Il mondo secondo Tea! | FFR13903 | 02190530001000 |',
      '| 0191 | Italian  | FABA•ME Banana |  | 02190530019100 |',
      '| 0191 | Spanish  | FABA•ME Plátano |  | 02190530019100 |',
    ].join('\n'),
  );
  const output = join(dir, 'known-figures.json');

  execFileSync('node', ['scripts/known-figures.mjs', tags, output]);

  expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({
    K0010: { name: 'Il mondo secondo Tea!', language: 'Italian' },
    K0191: { name: 'FABA•ME Banana / FABA•ME Plátano', language: 'Italian, Spanish' },
  });
});
