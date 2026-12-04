import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { decrypt, readTitle, stripTags } from '../helpers/mki.js';
import { unzip } from '../helpers/zip.js';
import { app } from '../server.js';

const mp3 = (n) => Buffer.from([0xff, 0xfb, 0x90, 0x44, n, n, n]);
const api = (method, path) => request(app)[method](path).set('Host', 'localhost:3333');
const upload = (n, title) =>
  api('put', `/api/custom/5000/tracks/${n}${title ? `?title=${encodeURIComponent(title)}` : ''}`)
    .set('Content-Type', 'audio/mpeg')
    .send(mp3(n));
const figure = async () => (await api('get', '/api/custom')).body.figures[0];
const reorder = (order) => api('put', '/api/custom/5000/order').send({ order });
let mount;

// What each track on the box holds now: the n of mp3(n) it was made from.
const trackContents = () =>
  readdirSync(join(mount, 'K5000'))
    .filter((file) => /^CP\d{2}\.MKI$/.test(file))
    .sort()
    .map((file) => {
      const track = decrypt(readFileSync(join(mount, 'K5000', file)));
      expect(readTitle(track)).toBe(`K5000${file.replace('.MKI', '')}`); // the box plays it
      return stripTags(track)[4];
    });

beforeEach(async () => {
  mount = join(mkdtempSync(join(tmpdir(), 'openfaba-box-')), 'MKI01');
  mkdirSync(mount);
  process.env.FABA_MOUNT = mount;
  await api('post', '/api/custom').send({ name: 'Songs' });
  await upload(1, 'Intro');
  await upload(2, 'Lullaby');
  await upload(3); // uploaded without a title
});

it("keeps each track's title", async () => {
  expect((await figure()).tracks).toEqual(['Intro', 'Lullaby', null]);
});

it('puts the tracks in a new order, retitled so the box plays them', async () => {
  const res = await reorder([3, 1, 2]);

  expect(res.status).toBe(200);
  expect(res.body.tracks).toEqual([null, 'Intro', 'Lullaby']);
  expect(trackContents()).toEqual([3, 1, 2]);
  expect(readdirSync(join(mount, 'K5000')).sort()).toEqual(['CP01.MKI', 'CP02.MKI', 'CP03.MKI']); // nothing left over
  expect((await figure()).tracks).toEqual([null, 'Intro', 'Lullaby']);
});

it.each([
  ['missing', undefined],
  ['too short', [2, 1]],
  ['a track twice', [1, 1, 2]],
  ['a track that does not exist', [1, 2, 4]],
  ['not numbers', ['1', '2', '3']],
])('refuses an order that is %s, and changes nothing', async (_, order) => {
  const res = await reorder(order);

  expect(res.status).toBe(400);
  expect(res.body).toEqual({ error: 'Order must list tracks 1-3, each once' });
  expect(trackContents()).toEqual([1, 2, 3]);
});

it('loses no track if writing fails half way: the old tracks stay until every new one is written', async () => {
  mkdirSync(join(mount, 'K5000', 'CP02.MKI.new')); // makes writing the second moved track fail

  const res = await reorder([3, 1, 2]);

  expect(res.status).toBe(500);
  expect(trackContents()).toEqual([1, 2, 3]);
  expect(readdirSync(join(mount, 'K5000')).sort()).toEqual(['CP01.MKI', 'CP02.MKI', 'CP02.MKI.new', 'CP03.MKI']); // only the planted one
  expect((await figure()).tracks).toEqual(['Intro', 'Lullaby', null]);
});

it('forgets the titles when the tracks are removed', async () => {
  await api('delete', '/api/custom/5000/tracks');

  await upload(1);

  expect((await figure()).tracks).toEqual([null]);
});

it('keeps the titles in a backup and restores them', async () => {
  await reorder([2, 1, 3]);
  const backup = (
    await api('get', '/api/custom/backup')
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
  ).body;
  expect(JSON.parse(unzip(backup)[0].data)).toEqual({ figures: { 5000: { name: 'Songs', tracks: ['Lullaby', 'Intro', null] } } });

  mount = join(mkdtempSync(join(tmpdir(), 'openfaba-box-')), 'MKI01');
  mkdirSync(mount);
  process.env.FABA_MOUNT = mount;
  await api('post', '/api/custom/restore').set('Content-Type', 'application/zip').send(backup);

  expect((await figure()).tracks).toEqual(['Lullaby', 'Intro', null]);
  expect(trackContents()).toEqual([2, 1, 3]);
});
