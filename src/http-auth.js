/**
 * @file Shared HTTP Basic Auth + same-origin guard for the dashboard.
 *
 * Used unconditionally in Docker mode (via docker-web.js) and optionally in
 * host/CLI/desktop deployments whenever DASH_PASSWORD or DASH_PASSWORD_FILE is set.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');

const HEALTH_METHODS = new Set(['GET', 'HEAD']);

function digest(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function hasPasswordConfig(envObj = process.env) {
  return Boolean(
    (envObj.DASH_PASSWORD != null && String(envObj.DASH_PASSWORD) !== '')
    || (envObj.DASH_PASSWORD_FILE != null && String(envObj.DASH_PASSWORD_FILE) !== '')
  );
}

function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return !h || h === '127.0.0.1' || h === '::1' || h === 'localhost';
}

function sameOrigin(req) {
  if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return false;
  if (!req.headers.origin) return true;
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch (e) {
    return false;
  }
}

function resolveCredentials(envObj = process.env) {
  const username = envObj.DASH_USERNAME || 'admin';
  const file = envObj.DASH_PASSWORD_FILE;
  if (file && envObj.DASH_PASSWORD) {
    throw new Error('Set only one of DASH_PASSWORD and DASH_PASSWORD_FILE');
  }
  const password = file ? fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '') : envObj.DASH_PASSWORD;
  if (!password || username.includes(':')) {
    throw new Error('Dashboard authentication requires DASH_PASSWORD or DASH_PASSWORD_FILE and a valid DASH_USERNAME');
  }
  return digest(`${username}:${password}`);
}

function createAuth({ envObj = process.env, required = false } = {}) {
  if (!required && !hasPasswordConfig(envObj)) return null;
  const credentials = resolveCredentials(envObj);

  function authenticated(req) {
    const match = /^Basic ([\w+/]+=*)$/i.exec(req.headers.authorization || '');
    if (!match) return false;
    return crypto.timingSafeEqual(credentials, digest(Buffer.from(match[1], 'base64')));
  }

  function authorize(req, res) {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (HEALTH_METHODS.has(req.method) && req.url === '/healthz') {
      res.writeHead(200, { 'Cache-Control': 'no-store' }).end('ok');
      return false;
    }
    if (!sameOrigin(req)) {
      res.writeHead(403, { 'Cache-Control': 'no-store' }).end('Origin denied');
      return false;
    }
    if (!authenticated(req)) {
      res.writeHead(401, {
        'Cache-Control': 'no-store',
        'WWW-Authenticate': 'Basic realm="Heartbeat Delivery", charset="UTF-8"',
      }).end('Authentication required');
      return false;
    }
    return true;
  }

  return { credentials, authenticated, sameOrigin, authorize };
}

module.exports = {
  digest,
  hasPasswordConfig,
  isLoopbackHost,
  sameOrigin,
  resolveCredentials,
  createAuth,
};
