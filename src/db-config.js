/**
 * @file Database backend configuration (SQLite by default, optionally MySQL/PostgreSQL).
 * Stored under DATA_DIR/database.json with mode 0600; env vars can override it.
 */
const fs = require('fs');
const path = require('path');
const env = require('./env');

const FILE = path.join(env.DATA_DIR, 'database.json');
const DRIVERS = ['sqlite', 'postgres', 'mysql'];
const DEFAULTS = {
  driver: 'sqlite',
  sqliteFile: env.DB_FILE,
  host: '127.0.0.1',
  port: null,
  database: '',
  user: '',
  password: '',
  ssl: false,
  url: '',
};

function defaultPortFor(driver) {
  return driver === 'mysql' ? 3306 : 5432;
}

/**
 * Normalize a host string that may include whitespace or a trailing `:port` (e.g. `127.0.0.1:3306`
 * or `[::1]:5432`), without breaking bare IPv6 addresses like `::1`.
 */
function splitHostPort(rawHost, rawPort, driver) {
  let host = String(rawHost || '').trim();
  let port = rawPort != null && rawPort !== '' && Number.isFinite(Number(rawPort)) && Number(rawPort) > 0
    ? Number(rawPort)
    : null;
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(host);
  if (bracketed) {
    host = bracketed[1];
    if (!port && bracketed[2]) port = Number(bracketed[2]);
  } else if (host && host.indexOf(':') === host.lastIndexOf(':')) {
    const colon = host.indexOf(':');
    if (colon > 0) {
      const maybePort = Number(host.slice(colon + 1));
      if (Number.isInteger(maybePort) && maybePort > 0 && maybePort <= 65535) {
        host = host.slice(0, colon).trim();
        if (!port) port = maybePort;
      }
    }
  }
  return { host: host || '127.0.0.1', port: port || defaultPortFor(driver) };
}

function maskUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.password) u.password = '***';
    return u.toString();
  } catch (e) {
    return s.replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@');
  }
}

/** Format connection errors including Node AggregateError (whose `.message` is empty). */
function formatDbError(err) {
  if (!err) return '数据库连接失败';
  if (Array.isArray(err.errors) && err.errors.length) {
    const parts = err.errors.map((e) => formatDbError(e)).filter(Boolean);
    if (parts.length) return parts.join('; ');
  }
  const msg = String(err.message || '').split('\n')[0].trim();
  if (msg) return err.code && !msg.includes(err.code) ? `${msg} (${err.code})` : msg;
  if (err.code) {
    const target = err.address ? ` ${err.address}${err.port ? `:${err.port}` : ''}` : '';
    return `${err.code}${target}`;
  }
  return String(err).split('\n')[0].trim() || '数据库连接失败';
}

function envConfig() {
  const out = {};
  if (process.env.DB_DRIVER) out.driver = String(process.env.DB_DRIVER);
  if (process.env.DB_URL) out.url = String(process.env.DB_URL);
  if (process.env.DB_HOST) out.host = String(process.env.DB_HOST);
  if (process.env.DB_PORT) out.port = Number(process.env.DB_PORT);
  if (process.env.DB_NAME) out.database = String(process.env.DB_NAME);
  if (process.env.DB_USER) out.user = String(process.env.DB_USER);
  if (process.env.DB_PASSWORD) out.password = String(process.env.DB_PASSWORD);
  if (process.env.DB_SSL != null) out.ssl = /^(1|true|yes|on)$/i.test(String(process.env.DB_SSL));
  return out;
}

function load() {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {}
  const cfg = { ...DEFAULTS, ...file, ...envConfig() };
  cfg.driver = DRIVERS.includes(cfg.driver) ? cfg.driver : 'sqlite';
  const hp = splitHostPort(cfg.host, cfg.port, cfg.driver);
  cfg.host = hp.host;
  cfg.port = cfg.port == null ? defaultPortFor(cfg.driver) : hp.port;
  return cfg;
}

function save(patch = {}) {
  const current = load();
  const next = { ...current, ...patch };
  if (!DRIVERS.includes(next.driver)) throw new Error('driver must be sqlite|postgres|mysql');
  const driverChanged = patch.driver != null && patch.driver !== current.driver;
  if (driverChanged && (patch.port == null || patch.port === '')) {
    next.port = defaultPortFor(next.driver);
  }
  const hp = splitHostPort(next.host, next.port, next.driver);
  next.host = hp.host;
  next.port = hp.port;
  if (next.driver !== 'sqlite' && !String(next.url || '').trim()) {
    if (!next.host) throw new Error('数据库主机不能为空');
    if (!String(next.database || '').trim()) throw new Error('数据库名不能为空');
    if (!String(next.user || '').trim()) throw new Error('数据库用户不能为空');
  }
  // An empty password means "keep the current one" (the UI never receives the real password).
  if (patch.password == null || patch.password === '' || /^\*+$/.test(String(patch.password))) next.password = current.password;
  const data = {
    driver: next.driver,
    sqliteFile: String(next.sqliteFile || env.DB_FILE),
    host: String(next.host || '127.0.0.1').trim(),
    port: Number(next.port) || defaultPortFor(next.driver),
    database: String(next.database || '').trim(),
    user: String(next.user || '').trim(),
    password: String(next.password || ''),
    ssl: !!next.ssl,
    url: String(next.url || '').trim(),
  };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
  try { fs.chmodSync(FILE, 0o600); } catch (e) {}
  return publicConfig(data);
}

function publicConfig(cfg = load()) {
  return {
    driver: cfg.driver,
    sqliteFile: cfg.sqliteFile,
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    hasPassword: !!cfg.password,
    ssl: !!cfg.ssl,
    hasUrl: !!cfg.url,
    urlMasked: maskUrl(cfg.url),
    file: FILE,
  };
}

function external(cfg = load()) {
  return cfg.driver === 'mysql' || cfg.driver === 'postgres';
}

function sameTarget(a, b) {
  if (!a || !b) return false;
  if (a.driver !== b.driver) return false;
  if (a.driver === 'sqlite') {
    const normFile = (v) => {
      const s = String(v || env.DB_FILE).trim();
      return s === ':memory:' ? ':memory:' : path.resolve(s);
    };
    return normFile(a.sqliteFile) === normFile(b.sqliteFile);
  }
  const urlA = String(a.url || '').trim();
  const urlB = String(b.url || '').trim();
  if (urlA || urlB) {
    return urlA === urlB && Boolean(a.ssl) === Boolean(b.ssl);
  }
  const hpA = splitHostPort(a.host, a.port, a.driver);
  const hpB = splitHostPort(b.host, b.port, b.driver);
  return hpA.host === hpB.host
    && hpA.port === hpB.port
    && String(a.database || '').trim() === String(b.database || '').trim()
    && String(a.user || '').trim() === String(b.user || '').trim()
    && String(a.password || '') === String(b.password || '')
    && Boolean(a.ssl) === Boolean(b.ssl);
}

function connectionOptions(cfg = load()) {
  if (cfg.url) return { url: cfg.url, ssl: cfg.ssl };
  const hp = splitHostPort(cfg.host, cfg.port, cfg.driver);
  return {
    host: hp.host,
    port: hp.port,
    database: String(cfg.database || '').trim(),
    user: String(cfg.user || '').trim(),
    password: cfg.password,
    ssl: !!cfg.ssl,
  };
}

function urlDisablesSsl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    const mode = (u.searchParams.get('sslmode') || u.searchParams.get('ssl-mode') || u.searchParams.get('ssl') || '').toLowerCase();
    return mode === 'disable' || mode === 'disabled' || mode === 'false' || mode === '0';
  } catch (e) {
    return false;
  }
}

function buildPgClientConfig(cfg = load(), { timeoutMs = 15000, sslOverride = null, hostOverride = null } = {}) {
  const opts = connectionOptions(cfg);
  const useTimeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : undefined;
  if (opts.url) {
    let urlStr = String(opts.url).trim();
    let ssl = sslOverride !== null ? sslOverride : (opts.ssl ? { rejectUnauthorized: false } : undefined);
    try {
      const u = new URL(urlStr);
      if (hostOverride) u.hostname = hostOverride;
      const sslmode = (u.searchParams.get('sslmode') || '').toLowerCase();
      const sslParam = (u.searchParams.get('ssl') || '').toLowerCase();
      const hasExplicitCert = u.searchParams.has('sslcert') || u.searchParams.has('sslrootcert');
      if (sslOverride === null) {
        if (sslmode === 'disable' || sslParam === '0' || sslParam === 'false') {
          ssl = false;
        } else if (sslmode === 'verify-full' && hasExplicitCert) {
          ssl = undefined; // let pg handle strict verify-full with explicit certs
        } else if (sslmode === 'require' || sslmode === 'prefer' || sslmode === 'verify-ca' || sslmode === 'no-verify' || sslParam === 'true' || sslParam === '1' || opts.ssl) {
          ssl = { rejectUnauthorized: false };
          u.searchParams.delete('sslmode');
          u.searchParams.delete('uselibpqcompat');
          u.searchParams.delete('ssl');
        }
      } else {
        u.searchParams.delete('sslmode');
        u.searchParams.delete('uselibpqcompat');
        u.searchParams.delete('ssl');
      }
      urlStr = u.toString();
    } catch (e) {
      // keep raw connectionString if URL constructor rejects custom socket forms
    }
    return {
      connectionString: urlStr,
      ...(ssl !== undefined ? { ssl } : {}),
      ...(useTimeout ? { connectionTimeoutMillis: useTimeout } : {}),
    };
  }
  return {
    host: hostOverride || opts.host,
    port: opts.port,
    database: opts.database,
    user: opts.user,
    password: opts.password,
    ssl: sslOverride !== null ? sslOverride : (opts.ssl ? { rejectUnauthorized: false } : undefined),
    ...(useTimeout ? { connectionTimeoutMillis: useTimeout } : {}),
  };
}

function buildMysqlConnectionConfig(cfg = load(), { timeoutMs = 15000, sslOverride = null, hostOverride = null, keepAlive = false } = {}) {
  const opts = connectionOptions(cfg);
  const keepAliveOpts = keepAlive ? { enableKeepAlive: true, keepAliveInitialDelay: 10000 } : {};
  if (opts.url) {
    try {
      const u = new URL(String(opts.url).trim());
      const sslmode = (u.searchParams.get('sslmode') || u.searchParams.get('ssl-mode') || u.searchParams.get('ssl') || '').toLowerCase();
      let ssl = sslOverride !== null ? sslOverride : undefined;
      if (ssl === undefined) {
        if (sslmode === 'disable' || sslmode === 'disabled' || sslmode === 'false' || sslmode === '0') {
          ssl = undefined;
        } else if (opts.ssl || sslmode === 'require' || sslmode === 'required' || sslmode === 'prefer' || sslmode === 'preferred' || sslmode === 'verify_ca' || sslmode === 'true' || sslmode === '1') {
          ssl = { rejectUnauthorized: false };
        } else if (sslmode === 'verify_identity' || sslmode === 'verify-full') {
          ssl = {};
        }
      }
      const out = {
        host: hostOverride || decodeURIComponent(u.hostname.replace(/^\[|\]$/g, '')),
        port: Number(u.port) || 3306,
        user: decodeURIComponent(u.username || ''),
        password: decodeURIComponent(u.password || ''),
        database: decodeURIComponent((u.pathname || '').replace(/^\//, '')),
        connectTimeout: timeoutMs,
        ...keepAliveOpts,
        ...(ssl !== undefined ? { ssl } : {}),
      };
      if (u.searchParams.get('charset')) out.charset = u.searchParams.get('charset');
      if (u.searchParams.get('timezone')) out.timezone = u.searchParams.get('timezone');
      return out;
    } catch (e) {
      return opts.url;
    }
  }
  return {
    host: hostOverride || opts.host,
    port: opts.port,
    database: opts.database,
    user: opts.user,
    password: opts.password,
    ssl: sslOverride !== null ? sslOverride : (opts.ssl ? { rejectUnauthorized: false } : undefined),
    connectTimeout: timeoutMs,
    ...keepAliveOpts,
  };
}

function isSslRequiredError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = formatDbError(err);
  return code === '3159'
    || /no pg_hba\.conf entry.*no encryption|insecure transport|requires?\s+ssl|must use ssl|ssl\s+is\s+required/i.test(msg);
}

function resolvedHost(cfg) {
  if (cfg && cfg.url) {
    try { return new URL(String(cfg.url).trim()).hostname.toLowerCase(); } catch (e) { return ''; }
  }
  return String((cfg && cfg.host) || '').trim().toLowerCase();
}

function isLocalhostNetworkError(err, cfg) {
  if (resolvedHost(cfg) !== 'localhost') return false;
  const code = String((err && err.code) || '');
  const msg = formatDbError(err);
  return code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || /ECONNREFUSED|ETIMEDOUT/.test(msg);
}

async function connectPg(cfg, { pgModule = process.env.DB_PG_MODULE || 'pg', timeoutMs = 15000 } = {}) {
  const { Client } = require(pgModule);
  const tryConnect = async (opts) => {
    const client = new Client(buildPgClientConfig(cfg, { timeoutMs, ...opts }));
    try {
      await client.connect();
      return client;
    } catch (e) {
      await client.end().catch(() => {});
      throw e;
    }
  };
  const attemptWithSslFallback = async (hostOverride) => {
    try {
      return await tryConnect({ hostOverride });
    } catch (e) {
      if (!cfg.ssl && !urlDisablesSsl(cfg.url) && isSslRequiredError(e)) {
        return await tryConnect({ hostOverride, sslOverride: { rejectUnauthorized: false } });
      }
      throw e;
    }
  };
  try {
    return await attemptWithSslFallback(null);
  } catch (e) {
    if (isLocalhostNetworkError(e, cfg)) {
      return await attemptWithSslFallback('127.0.0.1');
    }
    throw e;
  }
}

async function connectMysql(cfg, { mysqlModule = process.env.DB_MYSQL_MODULE || 'mysql2/promise', timeoutMs = 15000, keepAlive = false } = {}) {
  const mysql = require(mysqlModule);
  const tryConnect = async (opts) => {
    return await mysql.createConnection(buildMysqlConnectionConfig(cfg, { timeoutMs, keepAlive, ...opts }));
  };
  const attemptWithSslFallback = async (hostOverride) => {
    try {
      return await tryConnect({ hostOverride });
    } catch (e) {
      if (!cfg.ssl && !urlDisablesSsl(cfg.url) && isSslRequiredError(e)) {
        return await tryConnect({ hostOverride, sslOverride: { rejectUnauthorized: false } });
      }
      throw e;
    }
  };
  try {
    return await attemptWithSslFallback(null);
  } catch (e) {
    if (isLocalhostNetworkError(e, cfg)) {
      return await attemptWithSslFallback('127.0.0.1');
    }
    throw e;
  }
}

async function testConnection(cfg = load()) {
  if (cfg.driver === 'sqlite') {
    const { DatabaseSync } = require('node:sqlite');
    const file = cfg.sqliteFile || env.DB_FILE;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const conn = new DatabaseSync(file);
    try {
      conn.prepare('SELECT 1 AS ok').get();
      return { ok: true, driver: 'sqlite', detail: file };
    } finally {
      conn.close();
    }
  }
  if (cfg.driver === 'postgres') {
    const client = await connectPg(cfg, { timeoutMs: 8000 }).catch((e) => {
      throw new Error(formatDbError(e));
    });
    try {
      const r = await client.query('SELECT 1 AS ok');
      return { ok: true, driver: 'postgres', detail: `PostgreSQL ${r.rows[0] ? r.rows[0].ok : 1}` };
    } finally {
      await client.end().catch(() => {});
    }
  }
  const conn = await connectMysql(cfg, { timeoutMs: 8000, keepAlive: false }).catch((e) => {
    throw new Error(formatDbError(e));
  });
  try {
    await conn.ping();
    return { ok: true, driver: 'mysql', detail: 'MySQL' };
  } finally {
    await conn.end().catch(() => {});
  }
}

module.exports = {
  FILE,
  DRIVERS,
  DEFAULTS,
  defaultPortFor,
  splitHostPort,
  formatDbError,
  load,
  save,
  publicConfig,
  external,
  sameTarget,
  connectionOptions,
  buildPgClientConfig,
  buildMysqlConnectionConfig,
  isSslRequiredError,
  connectPg,
  connectMysql,
  testConnection,
};
