import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import request from 'supertest';
import { decrypt, readTitle, stripTags } from '../helpers/mki.js';
import { unzip, zip } from '../helpers/zip.js';
import { app } from '../server.js';

const mp3 = (n) => Buffer.from([0xff, 0xfb, 0x90, 0x44, n, n, n]);
const api = (method, path) => request(app)[method](path).set('Host', 'localhost:3333');
const binary = (req) =>
  req.buffer(true).parse((res, done) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });

function plugInBox() {
  const mount = join(mkdtempSync(join(tmpdir(), 'openfaba-box-')), 'MKI01');
  mkdirSync(mount);
  process.env.FABA_MOUNT = mount;
  return mount;
}

async function createFigure(name, tracks) {
  const { body } = await api('post', '/api/custom').send({ name });
  for (const [i, track] of tracks.entries()) {
    await api('put', `/api/custom/${body.id}/tracks/${i + 1}`).set('Content-Type', 'audio/mpeg').send(track);
  }
  return body;
}

const restore = (zipFile) => api('post', '/api/custom/restore').set('Content-Type', 'application/zip').send(zipFile);

beforeEach(plugInBox);

it("downloads one figure's tracks as MP3s, named after the figure and in order", async () => {
  await createFigure('Grandma: reads', [mp3(1), mp3(2)]);

  const res = await binary(api('get', '/api/custom/5000/download'));

  expect(res.status).toBe(200);
  expect(res.headers['content-disposition']).toBe('attachment; filename="Grandma- reads.zip"');
  const files = unzip(res.body);
  expect(files.map((f) => f.name)).toEqual(['Grandma- reads - 01.mp3', 'Grandma- reads - 02.mp3']);
  expect(files[1].data).toEqual(mp3(2)); // no K5000CP02 title left
});

it('backs up every figure and restores them on a new box under the same IDs', async () => {
  await createFigure('Bedtime songs', [mp3(1), mp3(2)]);
  await createFigure('Grandma reads', [mp3(3)]);
  const backup = (await binary(api('get', '/api/custom/backup'))).body;

  const newBox = plugInBox();
  const res = await restore(backup);

  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    restored: [
      { id: '5000', name: 'Bedtime songs', trackCount: 2 },
      { id: '5001', name: 'Grandma reads', trackCount: 1 },
    ],
    skipped: [],
  });
  expect(JSON.parse(readFileSync(join(dirname(newBox), 'openfaba-custom.json'), 'utf8'))).toEqual({
    figures: { 5000: { name: 'Bedtime songs' }, 5001: { name: 'Grandma reads' } },
  });
  expect(readdirSync(join(newBox, 'K5000'))).toEqual(['CP01.MKI', 'CP02.MKI']);
  const track = decrypt(readFileSync(join(newBox, 'K5000', 'CP02.MKI')));
  expect(readTitle(track)).toBe('K5000CP02'); // the box plays it
  expect(stripTags(track)).toEqual(mp3(2));
});

it('never overwrites a figure whose ID is already used on the box', async () => {
  await createFigure('Bedtime songs', [mp3(1)]);
  const backup = (await binary(api('get', '/api/custom/backup'))).body;
  await api('put', '/api/custom/5000/tracks/2').set('Content-Type', 'audio/mpeg').send(mp3(9));

  const res = await restore(backup);

  expect(res.body).toEqual({
    restored: [],
    skipped: [{ id: '5000', name: 'Bedtime songs', reason: 'This ID is already used on the box' }],
  });
  expect(readdirSync(join(process.env.FABA_MOUNT, 'K5000'))).toEqual(['CP01.MKI', 'CP02.MKI']);
});

it('skips figures that are not custom ones or whose tracks are not MP3s, and restores the rest', async () => {
  const backup = zip([
    {
      name: 'openfaba-custom.json',
      data: Buffer.from(
        JSON.stringify({ figures: { '0010': { name: 'Official' }, '(': { name: 'Bad ID' }, 5000: { name: 'Broken' }, 5001: { name: 'Fine' } } }),
      ),
    },
    { name: 'K0010/01.mp3', data: mp3(1) },
    { name: 'K5000/01.mp3', data: Buffer.from('not audio') },
    { name: 'K5001/02.mp3', data: mp3(2) },
    { name: 'K5001/10.mp3', data: mp3(10) },
  ]);

  const res = await restore(backup);

  expect(res.body).toEqual({
    restored: [{ id: '5001', name: 'Fine', trackCount: 2 }],
    skipped: expect.arrayContaining([
      { id: '0010', name: 'Official', reason: 'Not a valid custom figure' },
      { id: '(', name: 'Bad ID', reason: 'Not a valid custom figure' },
      { id: '5000', name: 'Broken', reason: 'Not an MP3 file' },
    ]),
  });
  expect(res.body.skipped).toHaveLength(3);
  expect(readdirSync(process.env.FABA_MOUNT).sort()).toEqual(['K5001']);
  expect(stripTags(decrypt(readFileSync(join(process.env.FABA_MOUNT, 'K5001', 'CP02.MKI'))))).toEqual(mp3(10));
});

it.each([
  ['not a zip', Buffer.from('hello'), 'Not a zip file'],
  ['a zip without the names file', zip([{ name: 'a.mp3', data: mp3(1) }]), 'No openfaba-custom.json in it: not an OpenFaba backup'],
])('refuses %s', async (_, body, error) => {
  const res = await restore(body);

  expect(res.status).toBe(400);
  expect(res.body).toEqual({ error });
});

it('needs the box for backup and restore', async () => {
  process.env.FABA_MOUNT = join(tmpdir(), 'openfaba-no-such-box');

  expect((await api('get', '/api/custom/backup')).status).toBe(400);
  expect((await restore(zip([]))).status).toBe(400);
});
