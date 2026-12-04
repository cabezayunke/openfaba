import request from 'supertest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// A fake device: <root>/FABA-BOX/MKI01 is the mount, <root>/victim sits outside it.
const root = mkdtempSync(join(tmpdir(), 'openfaba-traversal-'));
const mount = join(root, 'FABA-BOX', 'MKI01');
const victim = join(root, 'victim');
mkdirSync(mount, { recursive: true });
process.env.FABA_MOUNT = mount;

// Imported after FABA_MOUNT is set: server.js reads it at load time.
const { app } = await import('../server.js');

const api = (method, path) => request(app)[method](path).set('Host', 'localhost:3333');

beforeEach(() => {
  mkdirSync(victim, { recursive: true });
  writeFileSync(join(victim, 'precious.txt'), 'keep me');
});

describe('DELETE /api/sync/character/:folder', () => {
  it.each([
    '..%2F..%2Fvictim', // %2F is decoded into "/" in the route param
    '..',
    '.',
    'K0128%2F..%2F..%2F..%2Fvictim',
    'K12', // wrong length
    'k0128', // lowercase
    'K0128x',
  ])('rejects %s without touching the disk', async (folder) => {
    const res = await api('delete', `/api/sync/character/${folder}`);

    expect(res.status).toBe(400);
    expect(readdirSync(victim)).toEqual(['precious.txt']);
  });

  it('deletes the files of a valid device folder', async () => {
    const dir = join(mount, 'K0128');
    mkdirSync(dir);
    writeFileSync(join(dir, 'CP01.MKI'), 'a');
    writeFileSync(join(dir, 'CP02.MKI'), 'b');

    const res = await api('delete', '/api/sync/character/K0128');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, deleted: 2 });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('returns 404 for a valid folder that does not exist', async () => {
    const res = await api('delete', '/api/sync/character/K9999');

    expect(res.status).toBe(404);
  });
});

describe('POST /api/sync/character', () => {
  it.each([['../../victim'], ['../outside'], [''], [null], [123], [['K0128']]])(
    'rejects characterDir %p',
    async (characterDir) => {
      const res = await api('post', '/api/sync/character').send({ characterDir, tracks: [] });

      expect(res.status).toBe(400);
      expect(existsSync(join(root, 'outside'))).toBe(false);
      expect(readdirSync(victim)).toEqual(['precious.txt']);
    },
  );

  it('rejects tracks that are not an array', async () => {
    const res = await api('post', '/api/sync/character').send({ characterDir: 'K0128', tracks: 'x' });

    expect(res.status).toBe(400);
  });

  it('accepts a valid folder and creates it on the device', async () => {
    const res = await api('post', '/api/sync/character').send({ characterDir: 'K0200', tracks: [] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, characterDir: 'K0200', results: [] });
    expect(existsSync(join(mount, 'K0200'))).toBe(true);
  });
});

describe('POST /api/sync/stream', () => {
  const firstEvent = (res) => JSON.parse(res.text.split('\n\n')[0].replace(/^data: /, ''));

  it('sends an error event and creates nothing for a traversal path', async () => {
    const res = await api('post', '/api/sync/stream').send({ characterDir: '../outside', tracks: [] });

    expect(firstEvent(res)).toMatchObject({ step: 'error', message: 'Richiesta non valida' });
    expect(existsSync(join(root, 'outside'))).toBe(false);
  });

  it('sends an error event when tracks is missing', async () => {
    const res = await api('post', '/api/sync/stream').send({ characterDir: 'K0128' });

    expect(firstEvent(res)).toMatchObject({ step: 'error' });
  });

  it('starts preparing the folder for a valid request', async () => {
    const res = await api('post', '/api/sync/stream').send({ characterDir: 'K0300', tracks: [] });

    expect(firstEvent(res)).toMatchObject({ step: 'prepare' });
    expect(existsSync(join(mount, 'K0300'))).toBe(true);
  });
});
