import { jest } from '@jest/globals';

// Fake myFaba account: each test decides whether the user is logged in and what the API answers.
const account = { loggedIn: true, answer: async () => ({ data: [] }) };
const myFabaApi = jest.fn((...args) => account.answer(...args));
jest.unstable_mockModule('../helpers/auth.js', () => ({
  isLoggedIn: () => account.loggedIn,
  login: jest.fn(),
  logout: jest.fn(),
  myFabaApi,
}));

const { default: request } = await import('supertest');
const { app } = await import('../server.js');
const api = (method, path) => request(app)[method](path).set('Host', 'localhost:3333');

beforeEach(() => {
  account.loggedIn = true;
  account.answer = async () => ({ data: [] });
  myFabaApi.mockClear();
});

describe('/api/content', () => {
  it('passes the character ID to myFaba as one query value', async () => {
    await api('get', `/api/content/audio/${encodeURIComponent('1&userId=2')}`);

    expect(myFabaApi).toHaveBeenCalledWith('/user/audio?characterId=1%26userId%3D2');
  });

  it.each([
    ['get', '/api/content/characters'],
    ['get', '/api/content/audio/0'],
    ['post', '/api/content/register'],
  ])('answers 401 on %s %s once the session has ended', async (method, path) => {
    account.answer = async () => {
      account.loggedIn = false; // as when Cognito refuses the refresh
      throw new Error('Session expired, please log in again');
    };

    const res = await api(method, path).send({ code: 'abc' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Session expired, please log in again');
  });

  it('answers 500 when myFaba fails for a logged-in user', async () => {
    account.answer = async () => {
      throw new Error('API error: 502');
    };

    const res = await api('get', '/api/content/characters');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'API error: 502' });
  });
});

const { encrypt } = await import('../helpers/mki.js');
const { unzip } = await import('../helpers/zip.js');

describe('GET /api/content/:folder/download', () => {
  const TRACK_HOST = 'https://35pxktpdzecy4ctqdoroxknmsm0nvenh.lambda-url.eu-west-3.on.aws/';
  const audio = (n) => Buffer.from([0xff, 0xfb, 0x90, 0x44, n]);
  const download = (folder) =>
    api('get', `/api/content/${folder}/download`)
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  let fetchSpy;

  beforeEach(() => {
    account.answer = async (path) =>
      path === '/user/characters'
        ? { data: [{ characterDir: 'K478', title: 'Tea / friends' }] }
        : {
            data: [
              {
                characterDir: 'K478',
                chapters: [
                  { order: 2, audioUrl: `${TRACK_HOST}?token=two` },
                  { order: 1, audioUrl: `${TRACK_HOST}?token=one` },
                ],
              },
            ],
          };
    // The track host serves .MKI files: scrambled MP3s with the box's title tag.
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const n = url.endsWith('one') ? 1 : 2;
      return new Response(encrypt(Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), audio(n)])));
    });
  });
  afterEach(() => fetchSpy.mockRestore());

  it('zips the tracks on your account as MP3s, in order, named after the content', async () => {
    const res = await download('K0478');

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="Tea - friends.zip"');
    const files = unzip(res.body);
    expect(files.map((f) => f.name)).toEqual(['Tea - friends - 01.mp3', 'Tea - friends - 02.mp3']);
    expect(files.map((f) => f.data)).toEqual([audio(1), audio(2)]); // no box title left
    expect(fetchSpy.mock.calls.map(([url, options]) => [url, options.redirect])).toEqual([
      [`${TRACK_HOST}?token=one`, 'error'],
      [`${TRACK_HOST}?token=two`, 'error'],
    ]);
  });

  it('only downloads content on your account', async () => {
    const res = await download('K0010');

    expect(res.status).toBe(404);
    expect(JSON.parse(res.body)).toEqual({ error: 'Not on your account' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('never fetches a track from a host that is not myFaba', async () => {
    const answer = account.answer;
    account.answer = async (path) => {
      const data = await answer(path);
      if (path !== '/user/characters') data.data[0].chapters[0].audioUrl = 'https://evil.example/a.MKI';
      return data;
    };

    const res = await download('K0478');

    expect(res.status).toBe(500);
    expect(JSON.parse(res.body).error).toBe('Audio URL host not allowed: evil.example');
  });

  it('refuses a folder name that is not one', async () => {
    expect((await download('..')).status).toBe(400);
  });

  it('answers 401 once the session has ended', async () => {
    account.answer = async () => {
      account.loggedIn = false;
      throw new Error('Session expired, please log in again');
    };

    expect((await download('K0478')).status).toBe(401);
  });
});
