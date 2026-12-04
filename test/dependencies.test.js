import request from 'supertest';
import { readFileSync } from 'fs';
import { app } from '../server.js';

const installedVersion = (name) =>
  JSON.parse(readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), 'utf8')).version;

// a >= b for plain x.y.z versions.
const atLeast = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return true;
};

// First versions free of the advisories npm audit reported (December 2026).
const PATCHED = {
  express: '4.22.3',
  'proxy-addr': '2.0.8',
  'body-parser': '1.20.9',
  'path-to-regexp': '0.1.13',
  qs: '6.16.2',
  'js-cookie': '3.0.8',
  'amazon-cognito-identity-js': '6.3.22',
};

describe('installed dependencies', () => {
  it.each(Object.entries(PATCHED))('%s is at least %s', (name, minimum) => {
    expect(atLeast(installedVersion(name), minimum)).toBe(true);
  });

  it('does not declare node-fetch: the server uses the built-in fetch', () => {
    const { dependencies } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

    expect(dependencies).not.toHaveProperty('node-fetch');
  });
});

// The request handling the patched packages provide still works after the upgrade.
// These routes fail before any network call, because the test HOME has no saved login.
describe('request handling after the upgrade', () => {
  const api = (method, path) => request(app)[method](path).set('Host', 'localhost:3333');

  it('parses a JSON body (body-parser)', async () => {
    const res = await api('post', '/api/content/register').send({});

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, error: expect.any(String) }); // the "missing code" error
  });

  it('answers malformed JSON with 400 instead of crashing (body-parser)', async () => {
    const res = await api('post', '/api/content/register').set('Content-Type', 'application/json').send('{"code":');

    expect(res.status).toBe(400);
  });

  it('refuses a JSON body over the 100 kB limit (body-parser)', async () => {
    const res = await api('post', '/api/content/register').send({ code: 'x'.repeat(200 * 1024) });

    expect(res.status).toBe(413);
  });

  it('matches route parameters (path-to-regexp)', async () => {
    const res = await api('get', '/api/content/audio/42');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Not authenticated' });
  });

  it('parses query strings without hanging on a huge array (qs)', async () => {
    const res = await api('get', `/api/auth/status?a=${Array(5000).fill('x').join(',')}&b[999999]=1`);

    expect(res.status).toBe(200);
  });
});
