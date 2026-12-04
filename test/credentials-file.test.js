import request from 'supertest';
import { chmodSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

// test/setup.js points HOME at a fresh temporary folder for this file.
const credentialsFile = join(homedir(), '.faba-credentials.json');
const mode = () => statSync(credentialsFile).mode & 0o777;

// A file saved by an earlier version: world-readable.
writeFileSync(credentialsFile, JSON.stringify({ email: 'old@example.com', tokens: { idToken: 'x' } }));
chmodSync(credentialsFile, 0o644);

// Imported after the file exists: server.js loads credentials at startup.
const { app, saveCredentials } = await import('../server.js');

describe('on startup', () => {
  it('tightens a credentials file left by an earlier version to owner-only', () => {
    expect(mode()).toBe(0o600);
  });

  it('still loads the saved login', async () => {
    const res = await request(app).get('/api/auth/status').set('Host', 'localhost:3333');

    expect(res.body).toEqual({ authenticated: true });
  });
});

describe('saveCredentials', () => {
  const tokens = { idToken: 'id', accessToken: 'access', refreshToken: 'refresh' };

  it('creates the file readable by its owner only', () => {
    unlinkSync(credentialsFile);

    saveCredentials('new@example.com', tokens);

    expect(mode()).toBe(0o600);
  });

  it('makes an existing world-readable file owner-only when overwriting it', () => {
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
