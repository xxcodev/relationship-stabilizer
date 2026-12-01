// Regression tests for external MySQL worker auto-reconnect on closed connections.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-mysql-reconn-'));
const fakeMysqlPath = path.join(tmp, 'fake-mysql.js');
const statePath = path.join(tmp, 'state.json');

fs.writeFileSync(
  fakeMysqlPath,
  `
const { EventEmitter } = require('events');
const fs = require('fs');
const stateFile = ${JSON.stringify(statePath)};
let connIndex = 0;

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; }
}

async function createConnection() {
  connIndex += 1;
  const id = connIndex;
  const conn = new EventEmitter();
  conn.connection = new EventEmitter();
  conn.connection._closing = false;
  conn.ping = async () => {};
  conn.destroy = () => { conn.connection._closing = true; };
  conn.end = async () => { conn.connection._closing = true; };
  conn.query = async (sql) => {
    const st = readState();
    if (st.dropOnQuery && id === st.dropConnId) {
      conn.connection._closing = true;
      throw new Error("Can't add new command when connection is in closed state");
    }
    return [[], []];
  };
  conn.execute = async (sql, params) => {
    const st = readState();
    if (st.dropOnExecute && id === st.dropConnId) {
      conn.connection._closing = true;
      throw new Error("Can't add new command when connection is in closed state");
    }
    if (sql.includes('SELECT value FROM settings')) {
      if (st.oversizedReply) {
        return [[{ value: 'x'.repeat(9 * 1024 * 1024) }], []];
      }
      return [[{ value: JSON.stringify({ connId: id, param: params[0] }) }], []];
    }
    return [{ affectedRows: 1, insertId: 1 }, []];
  };
  return conn;
}

module.exports = { createConnection };
`
);

process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');
process.env.DB_MYSQL_MODULE = fakeMysqlPath;
process.env.DB_PG_MODULE = '';
process.env.DB_DRIVER = '';
process.env.DB_URL = '';
process.env.DB_HOST = '';
process.env.DB_PORT = '';
process.env.DB_NAME = '';
process.env.DB_USER = '';
process.env.DB_PASSWORD = '';
process.env.DB_SSL = '';

const dbConfig = require('../src/db-config');
dbConfig.save({ driver: 'mysql', host: '127.0.0.1', port: 3306, database: 'df', user: 'df', password: 'x' });
const db = require('../src/db');

test.after(() => {
  try { db.close(); } catch (e) {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('MySQL worker transparently reconnects after closed-state error outside transactions and aborts safely inside transactions', () => {
  fs.writeFileSync(statePath, JSON.stringify({}));
  const conn = db.open();
  const first = conn.prepare('SELECT value FROM settings WHERE `key` = ?').get('a');
  assert.equal(JSON.parse(first.value).connId, 1);

  // Next execute on connection #1 fails with closed state -> worker reconnects to #2 and retries.
  fs.writeFileSync(statePath, JSON.stringify({ dropOnExecute: true, dropConnId: 1 }));
  const second = conn.prepare('SELECT value FROM settings WHERE `key` = ?').get('b');
  assert.equal(JSON.parse(second.value).connId, 2);

  // Inside an explicit transaction, a closed connection must fail rather than silently replay half a tx.
  fs.writeFileSync(statePath, JSON.stringify({ dropOnExecute: true, dropConnId: 2 }));
  conn.exec('BEGIN');
  assert.throws(
    () => conn.prepare('SELECT value FROM settings WHERE `key` = ?').get('c'),
    /closed state/
  );
  conn.exec('ROLLBACK');

  // Subsequent query after failed transaction recovers on connection #3.
  fs.writeFileSync(statePath, JSON.stringify({}));
  const third = conn.prepare('SELECT value FROM settings WHERE `key` = ?').get('d');
  assert.equal(JSON.parse(third.value).connId, 3);

  // Oversized replies must report a clear error instead of truncating JSON in SharedArrayBuffer.
  fs.writeFileSync(statePath, JSON.stringify({ oversizedReply: true }));
  assert.throws(
    () => conn.prepare('SELECT value FROM settings WHERE `key` = ?').get('huge'),
    /返回结果过大/
  );
  fs.writeFileSync(statePath, JSON.stringify({}));
});
