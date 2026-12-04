import { JSDOM, VirtualConsole } from 'jsdom';
import { pageHtml } from './page.js';

// The server ends the session when Cognito refuses the token refresh; from then on
// the content endpoints answer 401 and /api/auth/status reports logged out.
let loggedIn;
const answer = (path) => {
  if (path === '/api/auth/status') return [200, { authenticated: loggedIn }];
  if (path === '/api/faba/status') return [200, { connected: false, contents: [] }];
  if (path.startsWith('/api/content/')) {
    loggedIn = false;
    return [401, { error: 'Session expired, please log in again' }];
  }
  return [404, {}];
};

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the page');
}

it('shows the login form again when the session has ended', async () => {
  loggedIn = true;
  const scriptErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => scriptErrors.push(error));
  const dom = new JSDOM(pageHtml(), {
    url: 'http://localhost:3333/',
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(window) {
      window.fetch = async (path) => {
        const [status, body] = answer(path);
        return { status, ok: status === 200, json: async () => structuredClone(body) };
      };
    },
  });
  const { document } = dom.window;

  try {
    await waitFor(() => !loggedIn && !document.getElementById('login-card').classList.contains('hidden'));

    expect(document.getElementById('content-card').classList.contains('hidden')).toBe(true);
    expect(document.getElementById('content-grid').textContent).not.toContain('No content found');
    expect(scriptErrors).toEqual([]);
  } finally {
    dom.window.close();
  }
});
