import { jest } from '@jest/globals';
import { existsSync, readFileSync, writeFileSync } from 'fs';

// A JWT whose `exp` claim is `secondsFromNow` ahead (negative: already expired).
// One "now" for the whole file: a test that builds the same token twice must get the
// same text even if the clock ticks over a second in between.
const NOW = Math.floor(Date.now() / 1000);
const jwt = (name, secondsFromNow) => {
  const payload = Buffer.from(JSON.stringify({ exp: NOW + secondsFromNow })).toString('base64url');
  return `header.${payload}.${name}`;
};

const cognitoSession = ({ idToken, accessToken = 'access', refreshToken }) => ({
  getIdToken: () => ({ getJwtToken: () => idToken }),
  getAccessToken: () => ({ getJwtToken: () => accessToken }),
  getRefreshToken: () => (refreshToken ? { getToken: () => refreshToken } : undefined),
});

// Fake Cognito: each test decides what login and refresh answer.
const cognito = { login: null, refresh: null, refreshCalls: [] };
jest.unstable_mockModule('amazon-cognito-identity-js', () => ({
  CognitoUserPool: class {},
  AuthenticationDetails: class {
    constructor(data) {
      Object.assign(this, data);
    }
  },
  CognitoRefreshToken: class {
    constructor({ RefreshToken }) {
      this.token = RefreshToken;
    }
  },
  CognitoUser: class {
    constructor({ Username }) {
      this.username = Username;
    }
    authenticateUser(details, callbacks) {
      cognito.login(details, callbacks);
    }
    refreshSession(refreshToken, callback) {
      cognito.refreshCalls.push({ username: this.username, refreshToken: refreshToken.token });
      cognito.refresh(callback);
    }
  },
}));

const credentialsFile = process.env.FABA_CREDENTIALS_FILE;
const { isLoggedIn, login, logout, myFabaApi } = await import('../helpers/auth.js');

let apiCalls;
beforeEach(() => {
  logout();
  cognito.refreshCalls = [];
  apiCalls = [];
  global.fetch = jest.fn(async (url, options) => {
    apiCalls.push({ url, authorization: options.headers.Authorization });
    return { ok: true, json: async () => ({ data: 'ok' }) };
  });
});

const loginWith = async (tokens) => {
  cognito.login = (_details, { onSuccess }) => onSuccess(cognitoSession(tokens));
  await login('me@example.com', 'secret');
};

describe('login', () => {
  it('starts a session and saves the tokens', async () => {
    await loginWith({ idToken: jwt('id1', 3600), refreshToken: 'refresh1' });

    expect(isLoggedIn()).toBe(true);
    expect(JSON.parse(readFileSync(credentialsFile, 'utf8'))).toEqual({
      email: 'me@example.com',
      tokens: { idToken: jwt('id1', 3600), accessToken: 'access', refreshToken: 'refresh1' },
    });
  });

  it('rejects with Cognito’s error and stays logged out', async () => {
    cognito.login = (_details, { onFailure }) => onFailure(new Error('Incorrect username or password.'));

    await expect(login('me@example.com', 'wrong')).rejects.toThrow('Incorrect username or password.');
    expect(isLoggedIn()).toBe(false);
  });
});

describe('myFabaApi', () => {
  it('refuses to call the API when logged out', async () => {
    await expect(myFabaApi('/user/characters')).rejects.toThrow('Not authenticated');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the current ID token while it is valid, without refreshing', async () => {
    await loginWith({ idToken: jwt('id1', 3600), refreshToken: 'refresh1' });

    await expect(myFabaApi('/user/characters')).resolves.toEqual({ data: 'ok' });
    expect(apiCalls).toEqual([
      { url: 'https://cms.myfaba.com/api/v1/user/characters', authorization: `Bearer ${jwt('id1', 3600)}` },
    ]);
    expect(cognito.refreshCalls).toEqual([]);
  });

  it.each([
    ['expired', -10],
    ['about to expire', 30],
  ])('refreshes an %s ID token first, then calls the API with the new one', async (_, seconds) => {
    await loginWith({ idToken: jwt('old', seconds), refreshToken: 'refresh1' });
    cognito.refresh = (callback) => callback(null, cognitoSession({ idToken: jwt('new', 3600) }));

    await myFabaApi('/user/characters');

    expect(cognito.refreshCalls).toEqual([{ username: 'me@example.com', refreshToken: 'refresh1' }]);
    expect(apiCalls[0].authorization).toBe(`Bearer ${jwt('new', 3600)}`);
  });

  it('saves the refreshed tokens, keeping the refresh token Cognito did not replace', async () => {
    await loginWith({ idToken: jwt('old', -10), refreshToken: 'refresh1' });
    cognito.refresh = (callback) => callback(null, cognitoSession({ idToken: jwt('new', 3600), accessToken: 'access2' }));

    await myFabaApi('/user/characters');

    expect(JSON.parse(readFileSync(credentialsFile, 'utf8')).tokens).toEqual({
      idToken: jwt('new', 3600),
      accessToken: 'access2',
      refreshToken: 'refresh1',
    });
  });

  it('ends the session when Cognito rejects the refresh token', async () => {
    await loginWith({ idToken: jwt('old', -10), refreshToken: 'revoked' });
    cognito.refresh = (callback) => callback(Object.assign(new Error('Refresh Token has been revoked'), { code: 'NotAuthorizedException' }));

    await expect(myFabaApi('/user/characters')).rejects.toThrow('Session expired, please log in again');
    expect(isLoggedIn()).toBe(false);
    expect(existsSync(credentialsFile)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refreshes once for requests that arrive together', async () => {
    await loginWith({ idToken: jwt('old', -10), refreshToken: 'refresh1' });
    cognito.refresh = (callback) => setImmediate(() => callback(null, cognitoSession({ idToken: jwt('new', 3600) })));

    await Promise.all([myFabaApi('/user/characters'), myFabaApi('/user/audio?characterId=0')]);

    expect(cognito.refreshCalls).toHaveLength(1);
    expect(apiCalls.map((c) => c.authorization)).toEqual([`Bearer ${jwt('new', 3600)}`, `Bearer ${jwt('new', 3600)}`]);
  });

  it('treats an unreadable ID token as expired and refreshes it', async () => {
    await loginWith({ idToken: 'not-a-jwt', refreshToken: 'refresh1' });
    cognito.refresh = (callback) => callback(null, cognitoSession({ idToken: jwt('new', 3600) }));

    await myFabaApi('/user/characters');

    expect(apiCalls[0].authorization).toBe(`Bearer ${jwt('new', 3600)}`);
  });

  it('throws on an API error status', async () => {
    await loginWith({ idToken: jwt('id1', 3600), refreshToken: 'refresh1' });
    fetch.mockResolvedValueOnce({ ok: false, status: 403 });

    await expect(myFabaApi('/user/characters')).rejects.toThrow('API error: 403');
  });
});

describe('logout', () => {
  it('ends the session and deletes the saved file', async () => {
    await loginWith({ idToken: jwt('id1', 3600), refreshToken: 'refresh1' });
    writeFileSync(credentialsFile, '{}');

    logout();

    expect(isLoggedIn()).toBe(false);
    expect(existsSync(credentialsFile)).toBe(false);
  });
});
