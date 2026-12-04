import request from 'supertest';
import { chmodSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';

// test/setup.js points this at a fresh temporary folder for this file.
const credentialsFile = process.env.FABA_CREDENTIALS_FILE;
const mode = () => statSync(credentialsFile).mode & 0o777;

// A file saved by an earlier version: world-readable.
writeFileSync(credentialsFile, JSON.stringify({ email: 'old@example.com', tokens: { idToken: 'x' } }));
chmodSync(credentialsFile, 0o644);

// Imported after the file exists: server.js loads credentials at startup.
const { app } = await import('../server.js');
const { saveCredentials } = await import('../helpers/auth.js');

// Captured before any test runs: later tests save and delete the file and log out.
const modeAfterStartup = mode();
const statusAfterStartup = (await request(app).get('/api/auth/status').set('Host', 'localhost:3333')).body;

describe('on startup', () => {
  it('uses a temporary file, never the real one in the home folder', () => {
    expect(credentialsFile.startsWith(homedir())).toBe(false);
  });

  it('tightens a credentials file left by an earlier version to owner-only', () => {
    expect(modeAfterStartup).toBe(0o600);
  });

  it('still loads the saved login', () => {
    expect(statusAfterStartup).toEqual({ authenticated: true });
  });
});

describe('saveCredentials', () => {
  const tokens = { idToken: 'id', accessToken: 'access', refreshToken: 'refresh' };

  it('creates the file readable by its owner only', () => {
    if (existsSync(credentialsFile)) unlinkSync(credentialsFile);

    saveCredentials('new@example.com', tokens);

    expect(mode()).toBe(0o600);
  });

  it('makes an existing world-readable file owner-only when overwriting it', () => {
    writeFileSync(credentialsFile, '{}');
    chmodSync(credentialsFile, 0o644);

    saveCredentials('new@example.com', tokens);

    expect(mode()).toBe(0o600);
  });

  it('writes the email and tokens', () => {
    saveCredentials('new@example.com', tokens);

    expect(JSON.parse(readFileSync(credentialsFile, 'utf8'))).toEqual({ email: 'new@example.com', tokens });
  });
});

describe('logout', () => {
  it('deletes the credentials file', async () => {
    saveCredentials('new@example.com', { idToken: 'id' });

    await request(app).post('/api/auth/logout').set('Host', 'localhost:3333');

    expect(existsSync(credentialsFile)).toBe(false);
  });
});
