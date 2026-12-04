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
