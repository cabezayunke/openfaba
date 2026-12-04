import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { app } from '../server.js';
import { readTitle, toFabaTrack } from '../helpers/mki.js';

const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x44, 0x00, 0x01, 0x02, 0x03]);
const api = (path) => request(app).get(path).set('Host', 'localhost:3333').buffer(true);
let mount;

beforeEach(() => {
  mount = mkdtempSync(join(tmpdir(), 'openfaba-mount-'));
  process.env.FABA_MOUNT = mount;
  mkdirSync(join(mount, 'K0128'));
  writeFileSync(join(mount, 'K0128', 'CP02.MKI'), toFabaTrack(MP3, '0128', 2));
});

describe('GET /api/faba/tracks/:folder/:number', () => {
  it('plays a track from the box as a normal MP3', async () => {
    const res = await api('/api/faba/tracks/K0128/2');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^audio\/mpeg/);
    expect(readTitle(res.body)).toBe('K0128CP02');
  });

  it('answers 404 for a track that is not there', async () => {
    expect((await api('/api/faba/tracks/K0128/1')).status).toBe(404);
  });

  it.each([
    ['a path', '..%2F..', '1'],
    ['a non-device folder', 'other', '1'],
    ['track 0', 'K0128', '0'],
    ['track 100', 'K0128', '100'],
    ['a non-number', 'K0128', 'x'],
  ])('refuses %s', async (_, folder, number) => {
    expect((await api(`/api/faba/tracks/${folder}/${number}`)).status).toBe(400);
  });

  it('answers JSON when the box can\'t be read', async () => {
    mkdirSync(join(mount, 'K0128', 'CP01.MKI')); // a folder where the track should be

    const res = await api('/api/faba/tracks/K0128/1');

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/EISDIR/);
  });

  it('needs the box connected', async () => {
    process.env.FABA_MOUNT = join(mount, 'missing');

    expect((await api('/api/faba/tracks/K0128/2')).status).toBe(400);
  });
});
