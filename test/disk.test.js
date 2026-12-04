import { jest } from '@jest/globals';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';

// Replace execFile so the tests never unmount a real disk.
const execFile = jest.fn();
jest.unstable_mockModule('child_process', () => ({ execFile }));

const {
  clearCharacterFolder,
  deviceMountPoint,
  ejectDevice,
  isCharacterDir,
  isDeviceConnected,
  listCharacterFolders,
  prepareCharacterFolder,
  refreshFolderScan,
  trackFileName,
} = await import('../helpers/disk.js');
const { app } = await import('../server.js');

const realPlatform = process.platform;
const setPlatform = (value) => Object.defineProperty(process, 'platform', { value });

beforeEach(() => {
  execFile.mockReset();
  delete process.env.FABA_MOUNT;
});

afterEach(() => setPlatform(realPlatform));

describe('deviceMountPoint', () => {
  it('is the FABA-BOX volume on macOS', () => {
    setPlatform('darwin');

    expect(deviceMountPoint()).toBe('/Volumes/FABA-BOX/MKI01');
  });

  it.each(['linux', 'win32'])('is null on %s, which has no implementation yet', (platform) => {
    setPlatform(platform);

    expect(deviceMountPoint()).toBeNull();
  });

  it('can be overridden with FABA_MOUNT on any OS', () => {
    setPlatform('linux');
    process.env.FABA_MOUNT = '/media/me/FABA-BOX/MKI01';

    expect(deviceMountPoint()).toBe('/media/me/FABA-BOX/MKI01');
  });
});

describe('isDeviceConnected', () => {
  it('is true when the mount folder exists', () => {
    process.env.FABA_MOUNT = mkdtempSync(join(tmpdir(), 'openfaba-mount-'));

    expect(isDeviceConnected()).toBe(true);
  });

  it('is false when the mount folder does not exist', () => {
    process.env.FABA_MOUNT = join(tmpdir(), 'openfaba-no-such-mount');

    expect(isDeviceConnected()).toBe(false);
  });

  it('is false on an OS with no known mount location', () => {
    setPlatform('linux');

    expect(isDeviceConnected()).toBe(false);
  });
});

describe('ejectDevice', () => {
  it('unmounts the volume with diskutil on macOS, without a shell', async () => {
    setPlatform('darwin');
    execFile.mockImplementation((_cmd, _args, callback) => callback(null, 'Volume FABA-BOX unmounted'));

    await expect(ejectDevice()).resolves.toBe('Volume FABA-BOX unmounted');
    expect(execFile).toHaveBeenCalledWith('diskutil', ['unmount', '/Volumes/FABA-BOX'], expect.any(Function));
  });

  it.each(['linux', 'win32'])('says eject is not supported on %s, and runs nothing', async (platform) => {
    setPlatform(platform);

    await expect(ejectDevice()).rejects.toThrow(`Eject is not supported on ${platform} yet`);
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('POST /api/faba/eject', () => {
  const eject = () => request(app).post('/api/faba/eject').set('Host', 'localhost:3333');

  it('returns the unmount output on success', async () => {
    setPlatform('darwin');
    execFile.mockImplementation((_cmd, _args, callback) => callback(null, 'Volume FABA-BOX unmounted'));

    const res = await eject();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, message: 'Volume FABA-BOX unmounted' });
  });

  it('returns 500 with the error when the unmount fails', async () => {
    setPlatform('darwin');
    execFile.mockImplementation((_cmd, _args, callback) => callback(new Error('Unmount failed for /Volumes/FABA-BOX')));

    const res = await eject();

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Unmount failed for /Volumes/FABA-BOX' });
  });

  it('returns 500 with a clear message on an unsupported OS', async () => {
    setPlatform('linux');

    const res = await eject();

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Eject is not supported on linux yet' });
  });
});

describe('device folders', () => {
  // A fake device with: K0001 (2 tracks + a stray file), K0002 (no tracks),
  // a K-named file, a non-K folder, and a file outside the mount that must survive.
  let mount;
  let outside;
  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), 'openfaba-device-'));
    mount = join(root, 'MKI01');
    outside = join(root, 'outside.txt');
    mkdirSync(join(mount, 'K0001'), { recursive: true });
    mkdirSync(join(mount, 'K0002'));
    mkdirSync(join(mount, 'other'));
    for (const f of ['CP01.MKI', 'CP02.MKI', 'notes.txt']) writeFileSync(join(mount, 'K0001', f), 'x');
    writeFileSync(join(mount, 'K0002', 'notes.txt'), 'x');
    writeFileSync(join(mount, 'K9999'), 'not a folder');
    writeFileSync(outside, 'keep');
    process.env.FABA_MOUNT = mount;
  });

  it.each(['K0001', 'K9999'])('isCharacterDir accepts %s', (dir) => {
    expect(isCharacterDir(dir)).toBe(true);
  });

  it.each(['K12', 'k0001', 'K0001x', '../K0001', '..', '', null, 123])('isCharacterDir rejects %p', (dir) => {
    expect(isCharacterDir(dir)).toBe(false);
  });

  it('names tracks CP01.MKI, CP02.MKI… from their position', () => {
    expect([0, 1, 9, 10].map(trackFileName)).toEqual(['CP01.MKI', 'CP02.MKI', 'CP10.MKI', 'CP11.MKI']);
  });

  it('lists only character folders that hold tracks, with their track counts', async () => {
    await expect(listCharacterFolders()).resolves.toEqual([{ folder: 'K0001', trackCount: 2 }]);
  });

  it('does not count the hidden ._ files macOS writes next to tracks', async () => {
    writeFileSync(join(mount, 'K0001', '._CP01.MKI'), 'mac metadata');
    writeFileSync(join(mount, 'K0002', '._CP01.MKI'), 'mac metadata');

    await expect(listCharacterFolders()).resolves.toEqual([{ folder: 'K0001', trackCount: 2 }]);
  });

  it('scans the box once for requests that arrive together, and reuses the result', async () => {
    const first = listCharacterFolders();
    expect(listCharacterFolders()).toBe(first);
    await first;
    writeFileSync(join(mount, 'K0002', 'CP01.MKI'), 'x'); // changed outside this app

    await expect(listCharacterFolders()).resolves.toEqual([{ folder: 'K0001', trackCount: 2 }]);
  });

  it('scans again after this app changes a folder', async () => {
    await listCharacterFolders();

    prepareCharacterFolder('K0001');

    await expect(listCharacterFolders()).resolves.toEqual([]);
  });

  it('keeps the result however old it is: a slow box would never stop being read', async () => {
    await listCharacterFolders();
    writeFileSync(join(mount, 'K0002', 'CP01.MKI'), 'x');
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 60 * 60 * 1000);

    try {
      await expect(listCharacterFolders()).resolves.toEqual([{ folder: 'K0001', trackCount: 2 }]);
    } finally {
      Date.now.mockRestore();
    }
  });

  describe('GET /api/faba/status', () => {
    const status = (query = '') => request(app).get(`/api/faba/status${query}`).set('Host', 'localhost:3333');

    it('reads the box again on Refresh', async () => {
      await status();
      writeFileSync(join(mount, 'K0002', 'CP01.MKI'), 'x'); // changed outside this app

      expect((await status()).body.contents).toEqual([{ folder: 'K0001', trackCount: 2 }]);
      expect((await status('?refresh=1')).body.contents).toContainEqual({ folder: 'K0002', trackCount: 1 });
    });

    it('lets Refresh share a read that is already running instead of starting another', async () => {
      const running = listCharacterFolders();

      refreshFolderScan();

      expect(listCharacterFolders()).toBe(running);
      await running;
      refreshFolderScan();
      expect(listCharacterFolders()).not.toBe(running);
    });

    it('reports a read error and keeps it until Refresh, instead of an empty list', async () => {
      const root = mkdtempSync(join(tmpdir(), 'openfaba-broken-'));
      process.env.FABA_MOUNT = join(root, 'MKI01');
      writeFileSync(process.env.FABA_MOUNT, 'not a folder'); // there, but unreadable as a folder
      jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        const failed = (await status()).body;
        expect(failed).toMatchObject({ connected: true, contents: null, error: expect.stringContaining('ENOTDIR') });

        rmSync(process.env.FABA_MOUNT);
        mkdirSync(join(process.env.FABA_MOUNT, 'K0005'), { recursive: true });
        writeFileSync(join(process.env.FABA_MOUNT, 'K0005', 'CP01.MKI'), 'x');
        expect((await status()).body.contents).toBeNull(); // no retry on every status check
        expect((await status('?refresh=1')).body.contents).toEqual([{ folder: 'K0005', trackCount: 1 }]);
        expect(console.error).toHaveBeenCalledTimes(1);
      } finally {
        console.error.mockRestore();
      }
    });

    it('reads the box again when it is plugged back in', async () => {
      await status();
      process.env.FABA_MOUNT = join(tmpdir(), 'openfaba-no-such-mount'); // unplugged
      expect((await status()).body.connected).toBe(false);
      writeFileSync(join(mount, 'K0002', 'CP01.MKI'), 'x'); // changed in another computer
      process.env.FABA_MOUNT = mount; // plugged back in

      expect((await status()).body.contents).toContainEqual({ folder: 'K0002', trackCount: 1 });
    });
  });

  it('prepareCharacterFolder removes old tracks and keeps other files', () => {
    expect(prepareCharacterFolder('K0001')).toEqual({ dir: join(mount, 'K0001'), removed: 2 });
    expect(readdirSync(join(mount, 'K0001'))).toEqual(['notes.txt']);
  });

  it('prepareCharacterFolder creates a missing folder', () => {
    expect(prepareCharacterFolder('K0003')).toEqual({ dir: join(mount, 'K0003'), removed: 0 });
    expect(existsSync(join(mount, 'K0003'))).toBe(true);
  });

  it('clearCharacterFolder deletes every file and returns the count', () => {
    expect(clearCharacterFolder('K0001')).toBe(3);
    expect(readdirSync(join(mount, 'K0001'))).toEqual([]);
  });

  it('clearCharacterFolder returns null for a folder that does not exist', () => {
    expect(clearCharacterFolder('K0003')).toBeNull();
  });

  it.each([['prepareCharacterFolder', prepareCharacterFolder], ['clearCharacterFolder', clearCharacterFolder]])(
    '%s refuses a path outside the device',
    (_, fn) => {
      expect(() => fn('..')).toThrow('Invalid device folder');
      expect(readdirSync(join(mount, '..'))).toContain('outside.txt');
      expect(existsSync(outside)).toBe(true);
    },
  );
});
