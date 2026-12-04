import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import { existsSync, mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';

// Replace https.get with a fake, so no test touches the network.
// Each test sets `nextResponse` to what the fake server should answer.
let nextResponse;
const get = jest.fn((_url, _options, onResponse) => {
  const request = new EventEmitter();
  request.destroy = (err) => request.emit('error', err);
  process.nextTick(async () => {
    await nextResponse.before?.();
    if (nextResponse.error) return request.emit('error', nextResponse.error);
    if (nextResponse.stall) return request.emit('timeout');
    const { body = '', dropAfterBody } = nextResponse;
    const response = Readable.from(
      (function* () {
        yield Buffer.from(body);
        if (dropAfterBody) throw dropAfterBody;
      })(),
    );
    response.statusCode = nextResponse.status;
    response.headers = {};
    onResponse(response);
  });
  return request;
});
jest.unstable_mockModule('https', () => ({ default: { get } }));

const { checkDownloadUrl, downloadFile } = await import('../helpers/s3.js');

const S3 = 'https://myfaba.s3.eu-west-3.amazonaws.com/tracks/CP01.MKI?X-Amz-Signature=abc';
let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openfaba-download-'));
  get.mockClear();
});

describe('checkDownloadUrl', () => {
  it.each([
    'https://myfaba.s3.amazonaws.com/a.MKI',
    'https://myfaba.s3.eu-west-3.amazonaws.com/a.MKI?x=1',
    'https://myfaba.s3-eu-west-3.amazonaws.com/a.MKI',
    'https://35pxktpdzecy4ctqdoroxknmsm0nvenh.lambda-url.eu-west-3.on.aws/?token=abc',
  ])('allows %s', (url) => {
    expect(() => checkDownloadUrl(url)).not.toThrow();
  });

  it.each([
    ['plain http', 'http://myfaba.s3.amazonaws.com/a.MKI'],
    ['another host', 'https://evil.example/a.MKI'],
    ['a lookalike suffix', 'https://myfaba.s3.amazonaws.com.evil.example/a.MKI'],
    ['a lookalike prefix', 'https://evilmyfaba.s3.amazonaws.com/a.MKI'],
    ['another bucket', 'https://other.s3.amazonaws.com/a.MKI'],
    ['cloud metadata', 'http://169.254.169.254/latest/meta-data/'],
    ['localhost', 'https://localhost:3333/api/auth/status'],
    ['a file URL', 'file:///etc/passwd'],
    ['another Lambda URL', 'https://someoneelse.lambda-url.eu-west-3.on.aws/?token=abc'],
    ['the Lambda host over http', 'http://35pxktpdzecy4ctqdoroxknmsm0nvenh.lambda-url.eu-west-3.on.aws/'],
    ['userinfo trick', 'https://myfaba.s3.amazonaws.com@evil.example/a.MKI'],
  ])('rejects %s', (_, url) => {
    expect(() => checkDownloadUrl(url)).toThrow(/not allowed/);
  });

  it.each([['not a url'], [''], [undefined], [null]])('rejects unparseable input %p', (url) => {
    expect(() => checkDownloadUrl(url)).toThrow('Invalid audio URL');
  });
});

describe('downloadFile', () => {
  it('saves the body of a 200 response', async () => {
    nextResponse = { status: 200, body: 'mki-bytes' };
    const dest = join(dir, 'CP01.MKI');

    await expect(downloadFile(S3, dest)).resolves.toEqual({ size: 9 });
    expect(readFileSync(dest, 'utf8')).toBe('mki-bytes');
  });

  it('never requests a URL that is not allowed', async () => {
    const dest = join(dir, 'CP01.MKI');

    await expect(downloadFile('https://evil.example/a.MKI', dest)).rejects.toThrow(/not allowed/);
    expect(get).not.toHaveBeenCalled();
    expect(existsSync(dest)).toBe(false);
  });

  it.each([403, 404, 500, 302])('rejects HTTP %i and writes no file', async (status) => {
    nextResponse = { status, body: '<Error>AccessDenied</Error>' };
    const dest = join(dir, 'CP01.MKI');

    await expect(downloadFile(S3, dest)).rejects.toThrow(`HTTP ${status}`);
    expect(existsSync(dest)).toBe(false);
  });

  it('rejects on a network error and writes no file', async () => {
    nextResponse = { error: new Error('ECONNRESET') };
    const dest = join(dir, 'CP01.MKI');

    await expect(downloadFile(S3, dest)).rejects.toThrow('ECONNRESET');
    expect(existsSync(dest)).toBe(false);
  });

  it('rejects when the connection drops mid-file and removes the partial file', async () => {
    nextResponse = { status: 200, body: 'half-a-tr', dropAfterBody: new Error('aborted') };
    const dest = join(dir, 'CP01.MKI');

    await expect(downloadFile(S3, dest)).rejects.toThrow('aborted');
    expect(existsSync(dest)).toBe(false);
  });

  it('gives up on a stalled download instead of hanging', async () => {
    nextResponse = { stall: true };
    const dest = join(dir, 'CP01.MKI');

    await expect(downloadFile(S3, dest)).rejects.toThrow('Download timed out');
    expect(get.mock.calls[0][1]).toEqual({ timeout: 30000 });
  });
});

describe('the sync endpoint', () => {
  it('downloads through the checked helper: a disallowed URL fails and writes nothing', async () => {
    process.env.FABA_MOUNT = mkdtempSync(join(tmpdir(), 'openfaba-mount-'));
    const { default: request } = await import('supertest');
    const { app } = await import('../server.js');

    const res = await request(app)
      .post('/api/sync/stream')
      .set('Host', 'localhost:3333')
      .send({ characterDir: 'K0128', tracks: [{ audioUrl: 'https://evil.example/a.MKI' }] });

    const events = res.text.trim().split('\n\n').map((e) => JSON.parse(e.replace(/^data: /, '')));
    const done = events.find((e) => e.step === 'done');
    expect(JSON.parse(done.detail).results).toEqual([
      { filename: 'CP01.MKI', success: false, error: 'Audio URL host not allowed: evil.example' },
    ]);
    expect(get).not.toHaveBeenCalled();
    expect(existsSync(join(process.env.FABA_MOUNT, 'K0128', 'CP01.MKI'))).toBe(false);
  });

  it('lists the synced tracks right after a sync, even if the device was listed during it', async () => {
    process.env.FABA_MOUNT = mkdtempSync(join(tmpdir(), 'openfaba-mount-'));
    const { default: request } = await import('supertest');
    const { app } = await import('../server.js');
    const status = async () => (await request(app).get('/api/faba/status').set('Host', 'localhost:3333')).body.contents;
    // The page's status check arrives while the track is downloading.
    nextResponse = { status: 200, body: 'mki-bytes', before: status };

    await request(app)
      .post('/api/sync/stream')
      .set('Host', 'localhost:3333')
      .send({ characterDir: 'K0128', tracks: [{ audioUrl: S3 }] });

    expect(await status()).toEqual([{ folder: 'K0128', trackCount: 1 }]);
  });
});
