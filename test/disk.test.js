import { jest } from '@jest/globals';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';

// Replace execFile so the tests never unmount a real disk.
const execFile = jest.fn();
jest.unstable_mockModule('child_process', () => ({ execFile }));

const { deviceMountPoint, ejectDevice, isDeviceConnected } = await import('../helpers/disk.js');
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
