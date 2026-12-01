/**
 * @file Worker that owns an external PostgreSQL/MySQL connection.
 *
 * The rest of the app is synchronous (node:sqlite heritage). db.js talks to this worker with
 * a shared buffer + Atomics.wait, so repositories keep their existing sync API. The worker is
 * only used for external backends; SQLite stays in-process and synchronous.
 */
const { parentPort, workerData } = require('worker_threads');
const { toPgSql } = require('./db-sql');
const { connectPg, connectMysql, formatDbError } = require('./db-config');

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

async function connect() {
  const cfg = workerData.config || {};
  driver = cfg.driver;
  if (driver === 'postgres') {
    const next = await connectPg(cfg, { timeoutMs: 15000 });
    attachListeners(next);
    client = next;
    return;
  }
  if (driver === 'mysql') {
    const next = await connectMysql(cfg, { timeoutMs: 15000, keepAlive: true });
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

function writeReplyBuffer(msg, buf) {
  const maxBytes = msg.result.byteLength - 4;
  const length = Math.min(buf.length, maxBytes);
  const out = new Uint8Array(msg.result, 4, length);
  out.set(buf.subarray(0, length));
  new Int32Array(msg.result, 0, 1)[0] = length;
  Atomics.store(new Int32Array(msg.signal), 0, 1);
  Atomics.notify(new Int32Array(msg.signal), 0);
}

function reply(msg, payload) {
  try {
    const maxBytes = msg.result.byteLength - 4;
    const json = Buffer.from(JSON.stringify(payload));
    if (json.length > maxBytes) {
      const overflow = Buffer.from(JSON.stringify({
        ok: false,
        error: `数据库返回结果过大（${json.length} bytes，超过 ${maxBytes} bytes 上限）`,
      }));
      writeReplyBuffer(msg, overflow);
      return;
    }
    writeReplyBuffer(msg, json);
  } catch (e) {
    try {
      const errBuf = Buffer.from(JSON.stringify({ ok: false, error: 'worker reply failed: ' + e.message }));
      writeReplyBuffer(msg, errBuf);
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
    reply(msg, { ok: false, error: formatDbError(e) });
  }
});
