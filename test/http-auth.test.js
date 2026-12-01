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
