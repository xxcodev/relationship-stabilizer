// Unit and HTTP integration tests for shared dashboard Basic Auth (non-Docker & Docker).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert');

const httpAuth = require('../src/http-auth');

test('hasPasswordConfig and isLoopbackHost classify env and bind hosts accurately', () => {
  assert.equal(httpAuth.hasPasswordConfig({}), false);
  assert.equal(httpAuth.hasPasswordConfig({ DASH_PASSWORD: '' }), false);
  assert.equal(httpAuth.hasPasswordConfig({ DASH_PASSWORD: 'secret' }), true);
  assert.equal(httpAuth.hasPasswordConfig({ DASH_PASSWORD_FILE: '/tmp/pw' }), true);

  assert.equal(httpAuth.isLoopbackHost('127.0.0.1'), true);
  assert.equal(httpAuth.isLoopbackHost('::1'), true);
  assert.equal(httpAuth.isLoopbackHost('[::1]'), true);
  assert.equal(httpAuth.isLoopbackHost('localhost'), true);
  assert.equal(httpAuth.isLoopbackHost('0.0.0.0'), false);
  assert.equal(httpAuth.isLoopbackHost('192.168.1.10'), false);
});

test('createAuth supports optional mode, password files, and rejects conflicting env vars', () => {
  assert.equal(httpAuth.createAuth({ envObj: {}, required: false }), null);
  assert.throws(() => httpAuth.createAuth({ envObj: {}, required: true }), /DASH_PASSWORD/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-auth-'));
  try {
    const pwFile = path.join(tmp, 'pw.txt');
    fs.writeFileSync(pwFile, 'file-secret\n', 'utf8');
    assert.throws(
      () => httpAuth.createAuth({ envObj: { DASH_PASSWORD: 'a', DASH_PASSWORD_FILE: pwFile } }),
      /only one/
    );
    const auth = httpAuth.createAuth({ envObj: { DASH_USERNAME: 'alice', DASH_PASSWORD_FILE: pwFile } });
    assert.ok(auth);
    const goodHeader = 'Basic ' + Buffer.from('alice:file-secret').toString('base64');
    const badHeader = 'Basic ' + Buffer.from('alice:wrong').toString('base64');
    assert.equal(auth.authenticated({ headers: { authorization: goodHeader } }), true);
    assert.equal(auth.authenticated({ headers: { authorization: badHeader } }), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('non-Docker dashboard enforces Basic Auth when DASH_PASSWORD is set', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-dash-auth-'));
  const prev = {
    DATA_DIR: process.env.DATA_DIR,
    DB_FILE: process.env.DB_FILE,
    DF_DOCKER: process.env.DF_DOCKER,
    DASH_USERNAME: process.env.DASH_USERNAME,
    DASH_PASSWORD: process.env.DASH_PASSWORD,
    DASH_PASSWORD_FILE: process.env.DASH_PASSWORD_FILE,
  };
  process.env.DATA_DIR = tmp;
  process.env.DB_FILE = path.join(tmp, 'app.db');
  delete process.env.DF_DOCKER;
  process.env.DASH_USERNAME = 'ops';
  process.env.DASH_PASSWORD = 's3cr3t-password';
  delete process.env.DASH_PASSWORD_FILE;

  const db = require('../src/db');
  const repos = require('../src/repos');
  const { startServer } = require('../src/dashboard');
  let server;
  try {
    repos.upsertAccount({ label: 'A', profileDir: path.join(tmp, 'pa'), port: 9334, friend: 'F', enabled: true });
    const started = await startServer({ host: '127.0.0.1', port: 0 });
    server = started.server;
    const base = started.url;

    const health = await fetch(base + '/healthz');
    assert.equal(health.status, 200);

    const unauth = await fetch(base + '/api/status');
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('www-authenticate') || '', /Basic/);

    // Browser icon probes (Safari apple-touch-icon, etc.) must not return 401/WWW-Authenticate
    for (const iconPath of ['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/apple-touch-icon-180x180.png', '/safari-pinned-tab.svg']) {
      const iconRes = await fetch(base + iconPath);
      assert.equal(iconRes.status, 404);
      assert.equal(iconRes.headers.get('www-authenticate'), null);
    }

    // Browser API fetches still get 401, but without WWW-Authenticate so no native Basic popup appears
    const browserApi = await fetch(base + '/api/status', {
      headers: { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(browserApi.status, 401);
    assert.equal(browserApi.headers.get('www-authenticate'), null);

    const safariUaApi = await fetch(base + '/api/status', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15' },
    });
    assert.equal(safariUaApi.status, 401);
    assert.equal(safariUaApi.headers.get('www-authenticate'), null);

    const authHeader = 'Basic ' + Buffer.from('ops:s3cr3t-password').toString('base64');
    const crossOrigin = await fetch(base + '/api/status', {
      headers: { Authorization: authHeader, Origin: 'https://evil.example' },
    });
    assert.equal(crossOrigin.status, 403);

    const ok = await fetch(base + '/api/status', {
      headers: { Authorization: authHeader },
    });
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.equal(data.account, 'A');

    // Browser HTML request without credentials redirects to /login instead of showing Basic popup
    const htmlRedirect = await fetch(base + '/', {
      headers: { Accept: 'text/html,application/xhtml+xml' },
      redirect: 'manual',
    });
    assert.equal(htmlRedirect.status, 302);
    assert.equal(htmlRedirect.headers.get('location'), '/login');

    // /api/auth/me is public and reflects current auth state
    const meBefore = await (await fetch(base + '/api/auth/me')).json();
    assert.equal(meBefore.authEnabled, true);
    assert.equal(meBefore.authenticated, false);

    // Wrong credentials return 401
    const badLogin = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ops', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    // Valid credentials issue HttpOnly df_session cookie that unlocks both API and HTML
    const goodLogin = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ops', password: 's3cr3t-password', remember: true }),
    });
    assert.equal(goodLogin.status, 200);
    const setCookie = goodLogin.headers.get('set-cookie') || '';
    assert.match(setCookie, /df_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Max-Age=604800/);
    const cookiePair = setCookie.split(';')[0];

    const meAfter = await (await fetch(base + '/api/auth/me', { headers: { Cookie: cookiePair } })).json();
    assert.equal(meAfter.authenticated, true);
    assert.equal(meAfter.username, 'ops');

    const apiWithCookie = await fetch(base + '/api/status', { headers: { Cookie: cookiePair } });
    assert.equal(apiWithCookie.status, 200);

    const logoutRes = await fetch(base + '/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookiePair, Authorization: authHeader },
    });
    assert.equal(logoutRes.status, 200);
    const logoutCookies = logoutRes.headers.getSetCookie
      ? logoutRes.headers.getSetCookie()
      : [logoutRes.headers.get('set-cookie') || ''];
    assert.ok(logoutCookies.some((c) => c.includes('df_session=') && c.includes('Max-Age=0')));
    const basicLogoutPair = (logoutCookies.find((c) => c.startsWith('df_basic_logout=')) || '').split(';')[0];
    assert.equal(basicLogoutPair, 'df_basic_logout=1');

    // Even if the browser still sends a cached Authorization: Basic header after logout,
    // /login stays on the login page instead of bouncing back to /, and / redirects to /login.
    const loginPageAfterLogout = await fetch(base + '/login', {
      headers: { Accept: 'text/html', Authorization: authHeader, Cookie: basicLogoutPair },
      redirect: 'manual',
    });
    assert.equal(loginPageAfterLogout.status, 200);

    const meAfterLogout = await (await fetch(base + '/api/auth/me', {
      headers: { Authorization: authHeader, Cookie: basicLogoutPair },
    })).json();
    assert.equal(meAfterLogout.authenticated, false);

    const rootAfterLogout = await fetch(base + '/', {
      headers: { Accept: 'text/html', Authorization: authHeader, Cookie: basicLogoutPair },
      redirect: 'manual',
    });
    assert.equal(rootAfterLogout.status, 302);
    assert.equal(rootAfterLogout.headers.get('location'), '/login');

    // Logging back in issues df_session and clears df_basic_logout
    const relogin = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: basicLogoutPair },
      body: JSON.stringify({ username: 'ops', password: 's3cr3t-password' }),
    });
    assert.equal(relogin.status, 200);
    const reloginCookies = relogin.headers.getSetCookie
      ? relogin.headers.getSetCookie()
      : [relogin.headers.get('set-cookie') || ''];
    assert.ok(reloginCookies.some((c) => c.startsWith('df_basic_logout=') && c.includes('Max-Age=0')));
  } finally {
    if (server) server.close();
    try { db.close(); } catch (e) {}
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
