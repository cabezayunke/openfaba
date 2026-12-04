import request from 'supertest';
import { app, startServer } from '../server.js';

const SAME_ORIGIN = 'http://localhost:3333';

describe('requests from the app itself', () => {
  it.each(['localhost:3333', '127.0.0.1:3333'])('are allowed with Host %s', async (host) => {
    const res = await request(app).get('/api/auth/status').set('Host', host);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ authenticated: false });
  });

  it('are allowed with the app origin', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Host', 'localhost:3333')
      .set('Origin', SAME_ORIGIN);

    expect(res.status).toBe(200);
  });

  it('serve the page', async () => {
    const res = await request(app).get('/').set('Host', 'localhost:3333');

    expect(res.status).toBe(200);
    expect(res.text).toContain('<!DOCTYPE html>');
  });

  it('get no CORS headers, so other websites cannot read the responses', async () => {
    const res = await request(app)
      .get('/api/auth/status')
      .set('Host', 'localhost:3333')
      .set('Origin', SAME_ORIGIN);

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('requests from anywhere else', () => {
  it('are rejected when Host is another domain (DNS rebinding)', async () => {
    const res = await request(app).get('/api/auth/status').set('Host', 'evil.example:3333');

    expect(res.status).toBe(403);
  });

  it('are rejected when Host is localhost on another port', async () => {
    const res = await request(app).get('/api/auth/status').set('Host', 'localhost:4000');

    expect(res.status).toBe(403);
  });

  it('are rejected when Host is missing', async () => {
    const res = await request(app).get('/api/auth/status').set('Host', '');

    expect(res.status).toBe(403);
  });

  it('are rejected when a cross-site form posts with a foreign Origin', async () => {
    const res = await request(app)
      .delete('/api/sync/character/K0128')
      .set('Host', 'localhost:3333')
      .set('Origin', 'https://evil.example');

    expect(res.status).toBe(403);
  });

  it.each(['https://localhost:3333', 'http://localhost:4000', 'null'])(
    'are rejected with Origin %s',
    async (origin) => {
      const res = await request(app)
        .post('/api/auth/logout')
        .set('Host', 'localhost:3333')
        .set('Origin', origin);

      expect(res.status).toBe(403);
    },
  );

  it('are rejected at the CORS preflight', async () => {
    const res = await request(app)
      .options('/api/auth/status')
      .set('Host', 'localhost:3333')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');

    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('startServer', () => {
  it('listens on the loopback interface only', async () => {
    const server = startServer(0); // any free port
    await new Promise((resolve) => server.once('listening', resolve));

    try {
      expect(server.address().address).toBe('127.0.0.1');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
