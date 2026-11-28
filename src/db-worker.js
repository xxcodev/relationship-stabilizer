/**
 * @file Worker that owns an external PostgreSQL/MySQL connection.
 *
 * The rest of the app is synchronous (node:sqlite heritage). db.js talks to this worker with
 * a shared buffer + Atomics.wait, so repositories keep their existing sync API. The worker is
 * only used for external backends; SQLite stays in-process and synchronous.
 */
const { parentPort, workerData } = require('worker_threads');
const { toPgSql } = require('./db-sql');

let client = null;
let driver = null;
let connecting = null;
let inTransaction = false;

const CLOSED_CODES = new Set([
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR',
  'PROTOCOL_ENQUEUE_AFTER_QUIT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ETIMEDOUT',
  'ENETUNREACH',
  '57P01',
  '57P02',
  '57P03',
  '08006',
  '08003',
  '08000',
]);

function isConnectionError(err) {
  if (!err) return false;
  if (err.fatal) return true;
  if (err.code && CLOSED_CODES.has(String(err.code))) return true;
  const msg = String(err.message || err);
  return /closed state|connection.*closed|connection lost|Connection terminated|socket hang up|ECONNRESET|EPIPE/i.test(msg);
}

function isClientClosed(c) {
  if (!c) return true;
  if (driver === 'mysql') {
    const raw = c.connection || c;
    if (raw._closing || raw._fatalError || raw._protocolError) return true;
    if (raw.stream && (raw.stream.destroyed || raw.stream.writableEnded)) return true;
  } else if (driver === 'postgres') {
    if (c._ending || c._ended) return true;
    if (c.connection && c.connection.stream && c.connection.stream.destroyed) return true;
  }
  return false;
}

function resetClient(target = client) {
  if (target && target !== client) return;
  const old = client;
  client = null;
  inTransaction = false;
  if (old) {
    try {
      if (typeof old.destroy === 'function') old.destroy();
      else if (typeof old.end === 'function') Promise.resolve(old.end()).catch(() => {});
    } catch (e) {}
  }
}

function attachListeners(c) {
  const onDrop = () => resetClient(c);
  if (typeof c.on === 'function') {
    c.on('error', onDrop);
    c.on('end', onDrop);
    c.on('close', onDrop);
  }
  if (c.connection && typeof c.connection.on === 'function') {
    c.connection.on('error', onDrop);
    c.connection.on('end', onDrop);
    c.connection.on('close', onDrop);
  }
}

function sslOption(ssl) {
  return ssl ? { rejectUnauthorized: false } : undefined;
}

async function connect() {
  const cfg = workerData.config || {};
  driver = cfg.driver;
  if (driver === 'postgres') {
    // Test hook: allow a pg-compatible in-memory module (pg-mem) in integration tests.
    const pgModule = process.env.DB_PG_MODULE || 'pg';
    const { Client } = require(pgModule);
    const next = new Client(cfg.url
      ? { connectionString: cfg.url, ssl: sslOption(cfg.ssl) }
      : {
        host: cfg.host,
        port: cfg.port,
        database: cfg.database,
        user: cfg.user,
        password: cfg.password,
        ssl: sslOption(cfg.ssl),
      });
    await next.connect();
    attachListeners(next);
    client = next;
    return;
  }
  if (driver === 'mysql') {
    const mysqlModule = process.env.DB_MYSQL_MODULE || 'mysql2/promise';
    const mysql = require(mysqlModule);
    const next = cfg.url
      ? await mysql.createConnection(cfg.url)
      : await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        database: cfg.database,
        user: cfg.user,
        password: cfg.password,
        ssl: cfg.ssl ? {} : undefined,
        connectTimeout: 15000,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10000,
      });
    attachListeners(next);
    client = next;
    return;
  }
  throw new Error(`unsupported external driver: ${driver}`);
}

async function ensureConnected() {
  if (client && isClientClosed(client)) resetClient(client);
  if (client) return;
  if (!connecting) connecting = connect().finally(() => { connecting = null; });
  await connecting;
}

async function withReconnect(fn, { retryable = true } = {}) {
  const wasInTx = inTransaction;
  try {
    return await fn();
  } catch (e) {
    if (!isConnectionError(e)) throw e;
    resetClient(client);
    if (!retryable || wasInTx) throw e;
    return fn();
  }
}

async function run(sql, params = []) {
  return withReconnect(async () => {
    await ensureConnected();
    if (driver === 'postgres') {
      const text = toPgSql(sql);
      const result = await client.query(text, params);
      return {
        rows: Array.isArray(result.rows) ? result.rows : [],
        changes: result.rowCount || 0,
        lastInsertRowid: null,
        command: result.command,
      };
    }
    const [rows] = await client.execute(sql, params);
    if (Array.isArray(rows)) return { rows, changes: 0, lastInsertRowid: null };
    return { rows: [], changes: rows.affectedRows || 0, lastInsertRowid: rows.insertId || null };
  });
}

async function exec(sql) {
  const text = String(sql);
  const isBegin = /^\s*(BEGIN|START\s+TRANSACTION)\b/i.test(text);
  const isCommit = /^\s*COMMIT\b/i.test(text);
  const isRollback = /^\s*ROLLBACK\b/i.test(text);

  try {
    const out = await withReconnect(async () => {
      await ensureConnected();
      if (driver === 'postgres') {
        const result = await client.query(text);
        return { rows: [], changes: result.rowCount || 0, lastInsertRowid: null };
      }
      const [rows] = await client.query(text);
      return { rows: Array.isArray(rows) ? rows : [], changes: rows && rows.affectedRows ? rows.affectedRows : 0, lastInsertRowid: null };
    }, { retryable: !isCommit && !isRollback });

    if (isBegin) inTransaction = true;
    else if (isCommit || isRollback) inTransaction = false;
    return out;
  } catch (e) {
    if (isRollback && isConnectionError(e)) {
      resetClient(client);
      return { rows: [], changes: 0, lastInsertRowid: null };
    }
    if (isCommit || isRollback) inTransaction = false;
    throw e;
  }
}

function reply(msg, payload) {
  try {
    const json = Buffer.from(JSON.stringify(payload));
    const length = Math.min(json.length, msg.result.byteLength - 4);
    const out = new Uint8Array(msg.result, 4, length);
    out.set(json.subarray(0, length));
    new Int32Array(msg.result, 0, 1)[0] = length;
    Atomics.store(new Int32Array(msg.signal), 0, 1);
    Atomics.notify(new Int32Array(msg.signal), 0);
  } catch (e) {
    try {
      const json = Buffer.from(JSON.stringify({ ok: false, error: 'worker reply failed: ' + e.message }));
      new Uint8Array(msg.result, 4, Math.min(json.length, msg.result.byteLength - 4)).set(json.subarray(0, msg.result.byteLength - 4));
      new Int32Array(msg.result, 0, 1)[0] = Math.min(json.length, msg.result.byteLength - 4);
      Atomics.store(new Int32Array(msg.signal), 0, 1);
      Atomics.notify(new Int32Array(msg.signal), 0);
    } catch (e2) {}
  }
}

parentPort.on('message', async (msg) => {
  try {
    let result;
    if (msg.op === 'ping') {
      await ensureConnected();
      result = { ok: true, driver };
    } else if (msg.op === 'query') {
      result = { ok: true, ...(await run(msg.sql, msg.params || [])) };
    } else if (msg.op === 'exec') {
      result = { ok: true, ...(await exec(msg.sql)) };
    } else if (msg.op === 'queryOne') {
      const r = await run(msg.sql, msg.params || []);
      result = { ok: true, row: r.rows[0] || null, changes: r.changes };
    } else if (msg.op === 'close') {
      if (client) {
        if (driver === 'postgres') await client.end().catch(() => {});
        else await client.end().catch(() => {});
      }
      result = { ok: true };
      reply(msg, result);
      process.exit(0);
      return;
    } else {
      throw new Error(`unknown op ${msg.op}`);
    }
    reply(msg, result);
  } catch (e) {
    // Do not tear down the connection here: a failed statement inside a transaction must be
    // followed by ROLLBACK on the same connection. A truly lost connection fails the next call,
    // and the caller/worker startup handles reconnecting.
    reply(msg, { ok: false, error: (e.message || String(e)).split('\n')[0] });
  }
});
