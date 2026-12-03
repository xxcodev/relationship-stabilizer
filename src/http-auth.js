/**
 * @file Shared HTTP Basic Auth + same-origin guard for the dashboard.
 *
 * Used unconditionally in Docker mode (via docker-web.js) and optionally in
 * host/CLI/desktop deployments whenever DASH_PASSWORD or DASH_PASSWORD_FILE is set.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');

const HEALTH_METHODS = new Set(['GET', 'HEAD']);
const SESSION_COOKIE = 'df_session';
const BASIC_LOGOUT_COOKIE = 'df_basic_logout';
const SESSION_TTL_DEFAULT_MS = 24 * 3600 * 1000;
const SESSION_TTL_REMEMBER_MS = 7 * 24 * 3600 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILURES = 10;

function digest(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function parseCookie(header, name) {
  if (!header) return '';
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return '';
}

function isSecureRequest(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return Boolean(req?.socket?.encrypted || proto === 'https');
}

function appendSetCookie(res, value) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', value);
  else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev, value]);
  else res.setHeader('Set-Cookie', [prev, value]);
}

function pathnameOf(req) {
  try {
    return new URL(req.url || '/', 'http://127.0.0.1').pathname;
  } catch {
    return '/';
  }
}

const PUBLIC_BROWSER_META = new Set([
  '/favicon.ico',
  '/safari-pinned-tab.svg',
  '/robots.txt',
  '/manifest.json',
  '/site.webmanifest',
]);
const APPLE_TOUCH_ICON_RE = /^\/apple-touch-icon(?:-\d+x\d+)?(?:-precomposed)?\.png$/;

function isPublicPath(req) {
  const pathname = pathnameOf(req);
  if (HEALTH_METHODS.has(req.method)) {
    if (pathname === '/login' || pathname === '/login/' || PUBLIC_BROWSER_META.has(pathname) || APPLE_TOUCH_ICON_RE.test(pathname)) return true;
    if (pathname.startsWith('/assets/')) return true;
  }
  if (pathname === '/api/auth/me' && req.method === 'GET') return true;
  if ((pathname === '/api/auth/login' || pathname === '/api/auth/logout') && req.method === 'POST') return true;
  return false;
}

function isBrowserRequest(req) {
  const h = req?.headers || {};
  if (h['sec-fetch-site'] || h['sec-fetch-dest']) return true;
  return /\b(?:Mozilla\/5\.0|Safari\/|CFNetwork\/)\b/i.test(String(h['user-agent'] || ''));
}

function wantsHtmlLoginRedirect(req) {
  if (req.method !== 'GET') return false;
  const loggedOutBasic = parseCookie(req?.headers?.cookie || '', BASIC_LOGOUT_COOKIE) === '1';
  if (req.headers && req.headers.authorization && !loggedOutBasic) return false;
  const pathname = pathnameOf(req);
  if (pathname.startsWith('/api/') || pathname.startsWith('/login-desktop/')) return false;
  return String(req.headers?.accept || '').includes('text/html');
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
  const username = envObj.DASH_USERNAME || 'admin';
  const credentials = resolveCredentials(envObj);
  // Derive session signing key from credentials so password rotation immediately revokes all cookies.
  const sessionKey = crypto.createHmac('sha256', credentials).update('heartbeat-session-v1').digest();
  const failures = new Map();

  function clientKey(req) {
    return String(req?.socket?.remoteAddress || 'local');
  }

  function isRateLimited(req) {
    const key = clientKey(req);
    const entry = failures.get(key);
    if (!entry) return false;
    if (Date.now() - entry.firstAt > RATE_WINDOW_MS) {
      failures.delete(key);
      return false;
    }
    return entry.count >= RATE_MAX_FAILURES;
  }

  function recordFailure(req) {
    const key = clientKey(req);
    const now = Date.now();
    const entry = failures.get(key);
    if (!entry || now - entry.firstAt > RATE_WINDOW_MS) {
      failures.set(key, { count: 1, firstAt: now });
    } else {
      entry.count += 1;
    }
  }

  function clearFailures(req) {
    failures.delete(clientKey(req));
  }

  function verifyCredentials(inputUser, inputPassword) {
    if (typeof inputUser !== 'string' || typeof inputPassword !== 'string') return false;
    if (!inputUser || !inputPassword || inputUser.includes(':')) return false;
    return crypto.timingSafeEqual(credentials, digest(`${inputUser}:${inputPassword}`));
  }

  function signSession({ remember = false } = {}) {
    const ttlMs = remember ? SESSION_TTL_REMEMBER_MS : SESSION_TTL_DEFAULT_MS;
    const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + ttlMs }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', sessionKey).update(payload).digest('base64url');
    return { token: `${payload}.${sig}`, maxAgeSec: remember ? Math.floor(ttlMs / 1000) : null };
  }

  function verifySessionToken(token) {
    if (typeof token !== 'string' || !token.includes('.')) return false;
    const dot = token.indexOf('.');
    const payload = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    if (!payload || !sig || sig.includes('.')) return false;
    const expected = crypto.createHmac('sha256', sessionKey).update(payload).digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return parsed && parsed.u === username && Number(parsed.exp) > Date.now();
    } catch {
      return false;
    }
  }

  function setSessionCookie(req, res, { remember = false } = {}) {
    const { token, maxAgeSec } = signSession({ remember });
    const secure = isSecureRequest(req);
    const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
    if (maxAgeSec) parts.push(`Max-Age=${maxAgeSec}`);
    if (secure) parts.push('Secure');
    appendSetCookie(res, parts.join('; '));
    const clearLogout = [`${BASIC_LOGOUT_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'];
    if (secure) clearLogout.push('Secure');
    appendSetCookie(res, clearLogout.join('; '));
  }

  function clearSessionCookie(req, res) {
    const secure = isSecureRequest(req);
    const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'];
    if (secure) parts.push('Secure');
    appendSetCookie(res, parts.join('; '));
    // Suppress stale browser-cached Authorization: Basic headers until the user logs in again.
    const markLogout = [`${BASIC_LOGOUT_COOKIE}=1`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
    if (secure) markLogout.push('Secure');
    appendSetCookie(res, markLogout.join('; '));
  }

  function authenticated(req) {
    const cookieHeader = req?.headers?.cookie || '';
    const cookieToken = parseCookie(cookieHeader, SESSION_COOKIE);
    if (verifySessionToken(cookieToken)) return true;
    if (parseCookie(cookieHeader, BASIC_LOGOUT_COOKIE) === '1') return false;
    const match = /^Basic ([\w+/]+=*)$/i.exec(req?.headers?.authorization || '');
    if (match) {
      if (crypto.timingSafeEqual(credentials, digest(Buffer.from(match[1], 'base64')))) return true;
    }
    return false;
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
    if (isPublicPath(req)) return true;
    if (!authenticated(req)) {
      if (wantsHtmlLoginRedirect(req)) {
        res.writeHead(302, {
          'Cache-Control': 'no-store',
          Location: '/login',
        }).end();
        return false;
      }
      const headers = { 'Cache-Control': 'no-store' };
      // Avoid triggering native Basic Auth popups in browsers (e.g. Safari icon probes or expired-session fetches).
      if (!isBrowserRequest(req)) {
        headers['WWW-Authenticate'] = 'Basic realm="Heartbeat Delivery", charset="UTF-8"';
      }
      res.writeHead(401, headers).end('Authentication required');
      return false;
    }
    return true;
  }

  return {
    username,
    credentials,
    authenticated,
    sameOrigin,
    authorize,
    verifyCredentials,
    setSessionCookie,
    clearSessionCookie,
    isRateLimited,
    recordFailure,
    clearFailures,
  };
}

module.exports = {
  digest,
  hasPasswordConfig,
  isLoopbackHost,
  sameOrigin,
  resolveCredentials,
  createAuth,
};
