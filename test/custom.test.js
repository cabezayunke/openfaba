import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import request from 'supertest';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { app } from '../server.js';
import { decrypt, readTitle } from '../helpers/mki.js';

const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x44, 0x00, 0x01, 0x02, 0x03]);
let mount;
let customFile;

const api = (method, path) => request(app)[method](path).set('Host', 'localhost:3333');
const upload = (path, body = MP3) => api('put', path).set('Content-Type', 'audio/mpeg').send(body);
const create = (name = 'Bedtime songs') => api('post', '/api/custom').send({ name });

beforeEach(() => {
  // A fake box: the drive, with the tracks under MKI01/ and the names file next to it.
  mount = join(mkdtempSync(join(tmpdir(), 'openfaba-box-')), 'MKI01');
  mkdirSync(mount);
  process.env.FABA_MOUNT = mount;
  customFile = join(dirname(mount), 'openfaba-custom.json');
});

describe('creating a custom figure', () => {
  it('takes the first free ID from 5000, saves the name on the box and creates the folder', async () => {
    const res = await create();

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: '5000', name: 'Bedtime songs', folder: 'K5000', nfcText: '02190530500000', trackCount: 0, tracks: [] });
    expect(JSON.parse(readFileSync(customFile, 'utf8'))).toEqual({ figures: { 5000: { name: 'Bedtime songs' } } });
    expect(existsSync(join(mount, 'K5000'))).toBe(true);
  });

  it('never reuses an ID whose folder is already on the box', async () => {
    mkdirSync(join(mount, 'K5000'));
    mkdirSync(join(mount, 'K5001'));

    expect((await create()).body.id).toBe('5002');
  });

  it.each([[''], ['   '], ['x'.repeat(61)], [42]])('refuses the name %p', async (name) => {
    const res = await create(name);

    expect(res.status).toBe(400);
    expect(readdirSync(mount)).toEqual([]);
  });

  it('needs the box connected', async () => {
    process.env.FABA_MOUNT = join(mount, 'missing');

    expect((await create()).status).toBe(400);
  });
});

describe('tracks', () => {
  beforeEach(async () => {
    await create();
  });

  it('converts an uploaded MP3 to a track the box plays, titled for its figure and number', async () => {
    const res = await upload('/api/custom/5000/tracks/2');

    expect(res.body).toEqual({ success: true, trackCount: 1 });
    const track = decrypt(readFileSync(join(mount, 'K5000', 'CP02.MKI')));
    expect(readTitle(track)).toBe('K5000CP02');
    expect(track.subarray(-MP3.length)).toEqual(MP3);
  });

  it('shows the new track in the device list straight away', async () => {
    await api('get', '/api/faba/status'); // cached by the page's last status check

    await upload('/api/custom/5000/tracks/1');

    expect((await api('get', '/api/faba/status')).body.contents).toEqual([{ folder: 'K5000', trackCount: 1 }]);
  });

  it('plays a track back as a normal MP3', async () => {
    await upload('/api/custom/5000/tracks/1');

    const res = await api('get', '/api/custom/5000/tracks/1').buffer(true);

    expect(res.headers['content-type']).toMatch(/^audio\/mpeg/);
    expect(readTitle(res.body)).toBe('K5000CP01');
  });

  it('removes every track, keeping the figure', async () => {
    await upload('/api/custom/5000/tracks/1');
    await upload('/api/custom/5000/tracks/2');

    const res = await api('delete', '/api/custom/5000/tracks');

    expect(res.body).toEqual({ success: true, removed: 2 });
    expect(readdirSync(join(mount, 'K5000'))).toEqual([]);
  });

  it('refuses a file that is not an MP3 and writes nothing', async () => {
    const res = await upload('/api/custom/5000/tracks/1', Buffer.from('not audio at all'));

    expect(res).toMatchObject({ status: 400, body: { error: 'Not an MP3 file' } });
    expect(readdirSync(join(mount, 'K5000'))).toEqual([]);
  });

  it('refuses an upload that is not sent as audio/mpeg', async () => {
    const res = await api('put', '/api/custom/5000/tracks/1').send({ any: 'json' });

    expect(res.status).toBe(415);
  });

  it.each(['0', '100', '1.5', 'abc', '-1'])('refuses track number %s', async (number) => {
    const res = await upload(`/api/custom/5000/tracks/${number}`);

    expect(res.status).toBe(400);
    expect(readdirSync(join(mount, 'K5000'))).toEqual([]);
  });
});

describe('only custom figures can be reached', () => {
  beforeEach(async () => {
    // An official figure on the box, and a folder in the custom range nobody created here.
    for (const folder of ['K0010', 'K5001']) {
      mkdirSync(join(mount, folder));
      writeFileSync(join(mount, folder, 'CP01.MKI'), 'official');
    }
    await create(); // 5000
  });

  it.each([
    ['an official figure', '0010', 400],
    ['an ID below 5000', '4999', 400],
    ['9999 (an official figure)', '9999', 400],
    ['a path', '..%2F..', 400],
    ['a custom-range folder not created here', '5001', 404],
  ])('refuses %s', async (_, id, status) => {
    for (const res of [
      await upload(`/api/custom/${id}/tracks/1`),
      await api('delete', `/api/custom/${id}/tracks`),
      await api('delete', `/api/custom/${id}`),
      await api('get', `/api/custom/${id}/tracks/1`),
      await api('patch', `/api/custom/${id}`).send({ name: 'x' }),
    ]) {
      expect(res.status).toBe(status);
    }
    expect(readFileSync(join(mount, 'K0010', 'CP01.MKI'), 'utf8')).toBe('official');
    expect(readFileSync(join(mount, 'K5001', 'CP01.MKI'), 'utf8')).toBe('official');
  });
});

describe('listing, renaming and deleting', () => {
  it('lists the figures with their track counts', async () => {
    await create('Songs');
    await create('Stories');
    await upload('/api/custom/5001/tracks/1');

    const res = await api('get', '/api/custom');

    expect(res.body).toEqual({
      connected: true,
      figures: [
        { id: '5000', name: 'Songs', folder: 'K5000', nfcText: '02190530500000', trackCount: 0, tracks: [] },
        { id: '5001', name: 'Stories', folder: 'K5001', nfcText: '02190530500100', trackCount: 1, tracks: [null] },
      ],
    });
  });

  it('lists nothing, and changes nothing, when the box is not connected', async () => {
    await create('Songs');
    process.env.FABA_MOUNT = join(mount, 'missing');

    expect((await api('get', '/api/custom')).body).toEqual({ connected: false, figures: [] });
    expect(await api('patch', '/api/custom/5000').send({ name: 'x' })).toMatchObject({ status: 400, body: { error: 'FABA not connected' } });
  });

  it('renames a figure', async () => {
    await create('Songs');

    const res = await api('patch', '/api/custom/5000').send({ name: '  Lullabies ' });

    expect(res.body.name).toBe('Lullabies');
    expect(JSON.parse(readFileSync(customFile, 'utf8')).figures['5000'].name).toBe('Lullabies');
  });

  it('deletes the figure, its folder on the box, and its name', async () => {
    await create('Songs');
    await upload('/api/custom/5000/tracks/1');

    const res = await api('delete', '/api/custom/5000');

    expect(res.body).toEqual({ success: true });
    expect(existsSync(join(mount, 'K5000'))).toBe(false);
    expect(JSON.parse(readFileSync(customFile, 'utf8')).figures).toEqual({});
    expect((await create('Next')).body.id).toBe('5000'); // the ID is free again
  });
});

describe('the names file', () => {
  it('treats a file without figures as empty', async () => {
    writeFileSync(customFile, '{}');

    expect((await api('get', '/api/custom')).body.figures).toEqual([]);
    expect((await create()).body.id).toBe('5000');
  });

  it('answers an error and leaves a file it cannot read untouched', async () => {
    writeFileSync(customFile, '{"figures": {"5000": ');

    const res = await create();

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/Can't read .*openfaba-custom\.json/);
    expect(readFileSync(customFile, 'utf8')).toBe('{"figures": {"5000": ');
  });
});

describe('disk errors', () => {
  it('answer JSON, and the server keeps working', async () => {
    await create();
    // The folder is replaced by a file, as if the box changed under us: writing fails.
    rmSync(join(mount, 'K5000'), { recursive: true });
    writeFileSync(join(mount, 'K5000'), 'not a folder');

    const res = await upload('/api/custom/5000/tracks/1');

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/EEXIST|ENOTDIR/);
    expect((await api('get', '/api/auth/status')).status).toBe(200);
  });

  it('refuses a file over 100 MB with JSON', async () => {
    await create();

    const res = await upload('/api/custom/5000/tracks/1', Buffer.alloc(101 * 1024 * 1024, 0xff));

    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/too large/i);
  });
});

describe('the names file on the box', () => {
  it('sits next to MKI01, outside the folder the box reads tracks from', async () => {
    await create('Songs');

    expect(readdirSync(dirname(mount)).sort()).toEqual(['MKI01', 'openfaba-custom.json']);
    expect(readdirSync(mount)).toEqual(['K5000']);
  });

  it('travels with the box: another box has its own names', async () => {
    await create('Songs');
    const firstBox = mount;
    process.env.FABA_MOUNT = join(mkdtempSync(join(tmpdir(), 'openfaba-box-')), 'MKI01');
    mkdirSync(process.env.FABA_MOUNT);

    expect((await api('get', '/api/custom')).body.figures).toEqual([]);

    process.env.FABA_MOUNT = firstBox;
    expect((await api('get', '/api/custom')).body.figures.map((f) => f.name)).toEqual(['Songs']);
  });

  it('gives figures created at the same time different IDs', async () => {
    const results = await Promise.all(['A', 'B', 'C'].map((name) => create(name)));

    expect(results.map((r) => r.body.id).sort()).toEqual(['5000', '5001', '5002']);
    expect(Object.keys(JSON.parse(readFileSync(customFile, 'utf8')).figures)).toEqual(['5000', '5001', '5002']);
  });
});
