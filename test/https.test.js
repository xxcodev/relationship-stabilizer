// Unit and HTTPS integration tests for dashboard TLS configuration via .env / process.env.
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const env = require('../src/env');

function httpsRequest(port, reqPath, { method = 'GET', headers = {}, body = null, ca } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
        ca,
        agent: false,
        servername: 'localhost',
        rejectUnauthorized: false,
      },
      (res) => {
        const encrypted = Boolean(res.socket?.encrypted);
        const peerCn = res.socket?.getPeerCertificate?.()?.subject?.CN || '';
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            encrypted,
            peerCn,
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('resolveDashboardTls validates env vars and resolves cert/key/ca/passphrase', () => {
  assert.equal(env.resolveDashboardTls({}), null);
  assert.equal(env.resolveDashboardTls({ DASH_TLS_CERT: '  ', DASH_TLS_KEY: '' }), null);

  assert.throws(
    () => env.resolveDashboardTls({ DASH_TLS_CERT: 'cert.pem' }),
    /both DASH_TLS_CERT and DASH_TLS_KEY/
  );
  assert.throws(
    () => env.resolveDashboardTls({ DASH_TLS_KEY: 'key.pem' }),
    /both DASH_TLS_CERT and DASH_TLS_KEY/
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-tls-unit-'));
  try {
    const certsDir = path.join(tmp, 'certs');
    fs.mkdirSync(certsDir);
    const certFile = path.join(certsDir, 'fullchain.pem');
    const keyFile = path.join(certsDir, 'privkey.pem');
    const caFile = path.join(certsDir, 'ca.pem');
    fs.writeFileSync(certFile, 'CERT-PEM');
    fs.writeFileSync(keyFile, 'KEY-PEM');
    fs.writeFileSync(caFile, 'CA-PEM');

    assert.throws(
      () => env.resolveDashboardTls({ DASH_TLS_CERT: 'missing.pem', DASH_TLS_KEY: keyFile }, tmp),
      /Failed to read DASH_TLS_CERT/
    );
    assert.throws(
      () => env.resolveDashboardTls({ DASH_TLS_CERT: certFile, DASH_TLS_KEY: 'missing.pem' }, tmp),
      /Failed to read DASH_TLS_KEY/
    );

    const resolved = env.resolveDashboardTls(
      {
        DASH_TLS_CERT: 'certs/fullchain.pem',
        DASH_TLS_KEY: keyFile,
        DASH_TLS_CA: 'certs/ca.pem',
        DASH_TLS_PASSPHRASE: 'secret-pass',
      },
      tmp
    );
    assert.equal(resolved.cert.toString('utf8'), 'CERT-PEM');
    assert.equal(resolved.key.toString('utf8'), 'KEY-PEM');
    assert.equal(resolved.ca.toString('utf8'), 'CA-PEM');
    assert.equal(resolved.passphrase, 'secret-pass');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('dashboard startServer serves HTTPS and sets Secure cookies when DASH_TLS_CERT/KEY are configured', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-tls-int-'));
  const certFile = path.join(tmp, 'cert.pem');
  const keyFile = path.join(tmp, 'key.pem');
  try {
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=localhost'],
      { stdio: 'ignore' }
    );
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    t.skip(`openssl unavailable: ${e.message}`);
    return;
  }

  const prev = {
    DATA_DIR: process.env.DATA_DIR,
    DB_FILE: process.env.DB_FILE,
    DF_DOCKER: process.env.DF_DOCKER,
    DASH_USERNAME: process.env.DASH_USERNAME,
    DASH_PASSWORD: process.env.DASH_PASSWORD,
    DASH_PASSWORD_FILE: process.env.DASH_PASSWORD_FILE,
    DASH_TLS_CERT: process.env.DASH_TLS_CERT,
    DASH_TLS_KEY: process.env.DASH_TLS_KEY,
    DASH_TLS_CA: process.env.DASH_TLS_CA,
    DASH_TLS_PASSPHRASE: process.env.DASH_TLS_PASSPHRASE,
  };
  process.env.DATA_DIR = tmp;
  process.env.DB_FILE = path.join(tmp, 'app.db');
  delete process.env.DF_DOCKER;
  process.env.DASH_USERNAME = 'admin';
  process.env.DASH_PASSWORD = 'tls-test-password';
  delete process.env.DASH_PASSWORD_FILE;
  process.env.DASH_TLS_CERT = certFile;
  process.env.DASH_TLS_KEY = keyFile;
  delete process.env.DASH_TLS_CA;
  delete process.env.DASH_TLS_PASSPHRASE;

  const db = require('../src/db');
  const repos = require('../src/repos');
  const { startServer } = require('../src/dashboard');
  let server;
  try {
    repos.upsertAccount({ label: 'A', profileDir: path.join(tmp, 'pa'), port: 9334, friend: 'F', enabled: true });
    const started = await startServer({ host: '127.0.0.1', port: 0 });
    server = started.server;
    assert.equal(started.protocol, 'https');
    assert.match(started.url, /^https:\/\/127\.0\.0\.1:\d+$/);

    const ca = fs.readFileSync(certFile);
    const health = await httpsRequest(started.port, '/healthz', { ca });
    assert.equal(health.status, 200);
    assert.equal(health.body, 'ok');
    assert.equal(health.encrypted, true);
    assert.equal(health.peerCn, 'localhost');

    const { ping } = require('../src/host');
    assert.equal(await ping(`${started.url}/healthz`), true);

    const loginPayload = JSON.stringify({ username: 'admin', password: 'tls-test-password' });
    const login = await httpsRequest(started.port, '/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(loginPayload),
      },
      body: loginPayload,
      ca,
    });
    assert.equal(login.status, 200);
    const cookies = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'] : [login.headers['set-cookie']];
    assert.ok(cookies.some((c) => /df_session=/.test(c) && /;\s*Secure\b/.test(c)), 'HTTPS login should set Secure session cookie');

    // Plain HTTP client against the HTTPS port must fail (no silent fallback)
    const plainStatus = await new Promise((resolve) => {
      const req = http.get({ hostname: '127.0.0.1', port: started.port, path: '/healthz', agent: false }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', () => resolve('error'));
    });
    assert.notEqual(plainStatus, 200);
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
    db.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
