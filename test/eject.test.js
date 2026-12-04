import { jest } from '@jest/globals';
import request from 'supertest';

// Replace execFile so the test never unmounts a real disk.
const execFile = jest.fn();
jest.unstable_mockModule('child_process', () => ({ execFile }));

const { app } = await import('../server.js');

const eject = () => request(app).post('/api/faba/eject').set('Host', 'localhost:3333');

beforeEach(() => execFile.mockReset());

it('unmounts the FABA volume with diskutil, without a shell', async () => {
  execFile.mockImplementation((_cmd, _args, callback) => callback(null, 'Volume FABA-BOX unmounted'));

  const res = await eject();

  expect(execFile).toHaveBeenCalledWith('diskutil', ['unmount', '/Volumes/FABA-BOX'], expect.any(Function));
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ success: true, message: 'Volume FABA-BOX unmounted' });
});

it('returns 500 with the error when the unmount fails', async () => {
  execFile.mockImplementation((_cmd, _args, callback) => callback(new Error('Unmount failed for /Volumes/FABA-BOX')));

  const res = await eject();

  expect(res.status).toBe(500);
  expect(res.body).toEqual({ error: 'Unmount failed for /Volumes/FABA-BOX' });
});
