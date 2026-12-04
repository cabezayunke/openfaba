// The myFaba account: Cognito login, the saved login file, and authenticated calls
// to the myFaba API. One local user at a time, so the session is module state.
import { AuthenticationDetails, CognitoRefreshToken, CognitoUser, CognitoUserPool } from 'amazon-cognito-identity-js';
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

// Public identifiers of the myFaba app's Cognito user pool (not secrets).
const userPool = new CognitoUserPool({
  UserPoolId: 'eu-west-3_55n00IVB6',
  ClientId: '578g34gv9hski7agkj66ecrcup',
});

const API_BASE = 'https://cms.myfaba.com/api/v1';

// Overridable so tests never touch the real file (see test/setup.js).
const CREDENTIALS_FILE = process.env.FABA_CREDENTIALS_FILE || join(homedir(), '.faba-credentials.json');

// Refresh this long before the ID token expires, so a request never goes out with a stale token.
const REFRESH_MARGIN_MS = 60 * 1000;

let session = null; // { email, tokens: { idToken, accessToken, refreshToken } }
let refreshing = null; // the token refresh in progress, if any

export function saveCredentials(email, tokens) {
  try {
    // The file holds a refresh token: owner-only. `mode` only applies when the file is created.
    writeFileSync(CREDENTIALS_FILE, JSON.stringify({ email, tokens }, null, 2), { mode: 0o600 });
    chmodSync(CREDENTIALS_FILE, 0o600);
    console.log('Credentials saved for:', email);
  } catch (e) {
    console.error('Error saving credentials:', e.message);
  }
}

function loadSavedCredentials() {
  try {
    if (!existsSync(CREDENTIALS_FILE)) return;
    // Files saved by earlier versions were world-readable; tighten them on startup.
    chmodSync(CREDENTIALS_FILE, 0o600);
    const data = JSON.parse(readFileSync(CREDENTIALS_FILE, 'utf8'));
    if (data.tokens) {
      session = { email: data.email, tokens: data.tokens };
      console.log('Loaded saved credentials for:', data.email);
    }
  } catch (e) {
    console.error('Error loading credentials:', e.message);
  }
}

function clearCredentials() {
  try {
    if (existsSync(CREDENTIALS_FILE)) unlinkSync(CREDENTIALS_FILE);
  } catch (e) {
    console.error('Error clearing credentials:', e.message);
  }
}

loadSavedCredentials();

const tokensFrom = (cognitoSession, previous = {}) => ({
  idToken: cognitoSession.getIdToken().getJwtToken(),
  accessToken: cognitoSession.getAccessToken().getJwtToken(),
  // Cognito may not return a new refresh token on refresh; keep the old one then.
  refreshToken: cognitoSession.getRefreshToken()?.getToken() || previous.refreshToken,
});

function startSession(email, tokens) {
  session = { email, tokens };
  saveCredentials(email, tokens);
}

export const isLoggedIn = () => session !== null;

export function login(email, password) {
  const user = new CognitoUser({ Username: email, Pool: userPool });
  return new Promise((resolve, reject) => {
    user.authenticateUser(new AuthenticationDetails({ Username: email, Password: password }), {
      onSuccess: (result) => {
        startSession(email, tokensFrom(result));
        resolve();
      },
      onFailure: reject,
    });
  });
}

export function logout() {
  session = null;
  clearCredentials();
}

// Milliseconds since the epoch at which a JWT expires, from its `exp` claim.
function expiresAt(jwt) {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
    return payload.exp * 1000;
  } catch {
    return 0; // unreadable token: treat as expired, so it gets refreshed
  }
}

function refreshTokens() {
  const { email, tokens } = session;
  const user = new CognitoUser({ Username: email, Pool: userPool });
  return new Promise((resolve, reject) => {
    user.refreshSession(new CognitoRefreshToken({ RefreshToken: tokens.refreshToken }), (err, result) => {
      if (err) return reject(err);
      startSession(email, tokensFrom(result, tokens));
      resolve();
    });
  });
}

// The ID token, refreshed first when it is about to expire. A refresh token that
// Cognito no longer accepts ends the session: the user has to log in again.
async function currentIdToken() {
  if (!session) throw new Error('Not authenticated');
  if (expiresAt(session.tokens.idToken) - REFRESH_MARGIN_MS <= Date.now()) {
    // Requests that arrive during a refresh wait for it rather than starting their own:
    // the page loads characters and audio at once, and a second refresh could be refused.
    refreshing ??= refreshTokens().finally(() => {
      refreshing = null;
    });
    try {
      await refreshing;
    } catch (e) {
      console.error('Token refresh failed:', e.message);
      logout();
      throw new Error('Session expired, please log in again');
    }
  }
  return session.tokens.idToken;
}

// An authenticated call to the myFaba API.
export async function myFabaApi(endpoint, method = 'GET', body = null) {
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${await currentIdToken()}`,
      'Content-Type': 'application/json',
    },
  };
  if (body) options.body = JSON.stringify(body);

  const response = await fetch(`${API_BASE}${endpoint}`, options);
  if (!response.ok) throw new Error(`API error: ${response.status}`);
  return response.json();
}
