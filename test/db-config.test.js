// Database backend configuration (SQLite path is exercised; external drivers are only schema-checked).
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-dbcfg-'));
process.env.DATA_DIR = tmpData;
process.env.DB_FILE = path.join(tmpData, 'app.db');
process.env.DB_DRIVER = '';
process.env.DB_URL = '';
process.env.DB_HOST = '';
process.env.DB_PORT = '';
process.env.DB_NAME = '';
process.env.DB_USER = '';
process.env.DB_PASSWORD = '';
process.env.DB_SSL = '';

const dbConfig = require('../src/db-config');
const externalSchema = require('../src/external-schema');

test.after(() => fs.rmSync(tmpData, { recursive: true, force: true }));

test('defaults to SQLite and never exposes the password', () => {
  const cfg = dbConfig.load();
  assert.equal(cfg.driver, 'sqlite');
  const saved = dbConfig.save({
    driver: 'postgres',
    host: '127.0.0.1',
    port: 5432,
    database: 'df',
    user: 'df',
    password: 'secret',
  });
  assert.equal(saved.hasPassword, true);
  assert.equal(saved.password, undefined);
  dbConfig.save({ password: '' });
  assert.equal(dbConfig.load().password, 'secret');
  assert.equal(fs.statSync(dbConfig.FILE).mode & 0o777, 0o600);
});

test('rejects an unknown driver', () => {
  assert.throws(() => dbConfig.save({ driver: 'oracle' }), /driver/);
});

test('external() recognizes postgres/mysql only', () => {
  dbConfig.save({ driver: 'sqlite' });
  assert.equal(dbConfig.external(), false);
  dbConfig.save({ driver: 'postgres' });
  assert.equal(dbConfig.external(), true);
  dbConfig.save({ driver: 'mysql' });
  assert.equal(dbConfig.external(), true);
  dbConfig.save({ driver: 'sqlite' });
});

test('SQLite connection test works on a fresh file', async () => {
  const out = await dbConfig.testConnection({ driver: 'sqlite', sqliteFile: path.join(tmpData, 'fresh.db') });
  assert.equal(out.ok, true);
  assert.equal(out.driver, 'sqlite');
});

test('external schema covers every table and quotes the reserved key column', () => {
  const tables = ['accounts', 'settings', 'pools', 'bands', 'plans', 'sends', 'events', 'friends', 'account_settings', 'account_pools'];
  for (const driver of ['postgres', 'mysql']) {
    const sql = externalSchema.statements(driver).join('\n');
    for (const table of tables) assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `${driver} ${table}`);
    assert.ok(sql.includes('key'), `${driver} key column`);
  }
  assert.ok(externalSchema.statements('postgres').join('\n').includes('"key"'));
  assert.ok(externalSchema.statements('mysql').join('\n').includes('`key`'));
});

test('deleteAccount quotes reserved key column for mysql and postgres', () => {
  const db = require('../src/db');
  const repos = require('../src/repos');
  const origOpen = db.open;
  const origDialect = db.dialect;
  try {
    for (const [driver, expected] of [['mysql', '`key`'], ['postgres', '"key"']]) {
      const sqls = [];
      db.dialect = driver;
      db.open = () => ({
        exec(sql) {
          sqls.push(sql);
        },
        prepare(sql) {
          sqls.push(sql);
          return {
            get(param) {
              if (sql.includes('FROM accounts') && param === 'A') return { id: 1, label: 'A', profile_dir: '/tmp/a', display_name: 'A' };
              if (sql.includes('FROM accounts') && param === 'B') return { id: 2, label: 'B', profile_dir: '/tmp/b', display_name: 'B' };
              if (sql.includes('FROM settings')) return { value: '"B"' };
              return undefined;
            },
            all() {
              return [{ id: 1, label: 'A' }, { id: 2, label: 'B' }];
            },
            run() {
              return { changes: 1, lastInsertRowid: null };
            },
          };
        },
      });
      const res = repos.deleteAccount('A');
      assert.equal(res.deleted, true);
      assert.ok(sqls.includes('BEGIN') && sqls.includes('COMMIT'), `${driver}: missing tx`);
      assert.ok(sqls.some((s) => s.includes(`DELETE FROM settings WHERE ${expected} = ?`)), `${driver}: ${sqls.join(' | ')}`);
      assert.ok(!sqls.some((s) => /WHERE\s+key\s*=/.test(s)), `${driver} unquoted key`);
    }
  } finally {
    db.open = origOpen;
    db.dialect = origDialect;
  }
});

test('splitHostPort, driver switch port reset, and AggregateError formatting work cleanly', () => {
  assert.deepEqual(dbConfig.splitHostPort('127.0.0.1:3306', null, 'mysql'), { host: '127.0.0.1', port: 3306 });
  assert.deepEqual(dbConfig.splitHostPort('[::1]:5433', null, 'postgres'), { host: '::1', port: 5433 });
  assert.deepEqual(dbConfig.splitHostPort('::1', null, 'postgres'), { host: '::1', port: 5432 });

  dbConfig.save({ driver: 'postgres', host: '127.0.0.1', port: 5432, database: 'df', user: 'df', password: 'x', url: '' });
  const switched = dbConfig.save({ driver: 'mysql', host: '127.0.0.1', database: 'df', user: 'df' });
  assert.equal(switched.port, 3306);

  const agg = new AggregateError([
    Object.assign(new Error(''), { code: 'ECONNREFUSED', address: '::1', port: 3306 }),
    Object.assign(new Error(''), { code: 'ECONNREFUSED', address: '127.0.0.1', port: 3306 }),
  ], '');
  const formatted = dbConfig.formatDbError(agg);
  assert.match(formatted, /ECONNREFUSED ::1:3306/);
  assert.match(formatted, /127\.0\.0\.1:3306/);

  dbConfig.save({ driver: 'sqlite' });
});

test('buildPgClientConfig and buildMysqlConnectionConfig normalize SSL and URLs', () => {
  const pgUrlCfg = dbConfig.buildPgClientConfig({
    driver: 'postgres',
    url: 'postgres://u:p@db.internal:5432/app?sslmode=require',
    ssl: false,
  }, { timeoutMs: 8000 });
  assert.equal(pgUrlCfg.connectionTimeoutMillis, 8000);
  assert.deepEqual(pgUrlCfg.ssl, { rejectUnauthorized: false });
  assert.ok(!pgUrlCfg.connectionString.includes('sslmode=require'));

  const mysqlSslCfg = dbConfig.buildMysqlConnectionConfig({
    driver: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    database: 'df',
    user: 'root',
    password: 'pw',
    ssl: true,
  }, { timeoutMs: 15000, keepAlive: true });
  assert.deepEqual(mysqlSslCfg.ssl, { rejectUnauthorized: false });
  assert.equal(mysqlSslCfg.connectTimeout, 15000);
  assert.equal(mysqlSslCfg.enableKeepAlive, true);

  const mysqlUrlCfg = dbConfig.buildMysqlConnectionConfig({
    driver: 'mysql',
    url: 'mysql://root:pw@10.0.0.5:3307/df?ssl-mode=REQUIRED',
    ssl: false,
  }, { timeoutMs: 8000 });
  assert.equal(mysqlUrlCfg.host, '10.0.0.5');
  assert.equal(mysqlUrlCfg.port, 3307);
  assert.equal(mysqlUrlCfg.database, 'df');
  assert.deepEqual(mysqlUrlCfg.ssl, { rejectUnauthorized: false });
});

test('connectPg and connectMysql auto-retry with SSL and localhost IPv4 fallback', async () => {
  const pgAttempts = [];
  const fakePgPath = path.join(tmpData, 'fake-pg-ssl.js');
  fs.writeFileSync(fakePgPath, `
    const log = [];
    class Client {
      constructor(cfg) { this.cfg = cfg; }
      async connect() {
        log.push({ host: this.cfg.host, ssl: !!this.cfg.ssl });
        if (this.cfg.host === 'localhost' && !this.cfg.ssl) {
          throw new Error('no pg_hba.conf entry for host "127.0.0.1", no encryption');
        }
      }
      async end() {}
    }
    module.exports = { Client, log };
  `);
  const pgClient = await dbConfig.connectPg({
    driver: 'postgres',
    host: 'localhost',
    port: 5432,
    database: 'df',
    user: 'df',
    password: 'x',
    ssl: false,
  }, { pgModule: fakePgPath });
  assert.deepEqual(pgClient.cfg.ssl, { rejectUnauthorized: false });
  assert.equal(require(fakePgPath).log.length, 2);

  const fakeMysqlPath = path.join(tmpData, 'fake-mysql-localhost.js');
  fs.writeFileSync(fakeMysqlPath, `
    const hosts = [];
    async function createConnection(cfg) {
      hosts.push(cfg.host);
      if (cfg.host === 'localhost') {
        const err = new Error('');
        err.code = 'ECONNREFUSED';
        throw err;
      }
      return { host: cfg.host, end: async () => {} };
    }
    module.exports = { createConnection, hosts };
  `);
  const mysqlConn = await dbConfig.connectMysql({
    driver: 'mysql',
    host: 'localhost',
    port: 3306,
    database: 'df',
    user: 'root',
    password: 'x',
    ssl: false,
  }, { mysqlModule: fakeMysqlPath });
  assert.equal(mysqlConn.host, '127.0.0.1');
  assert.deepEqual(require(fakeMysqlPath).hosts, ['localhost', '127.0.0.1']);
});

test('sameTarget detects same-driver target changes across sqlite, postgres and mysql', () => {
  assert.equal(
    dbConfig.sameTarget(
      { driver: 'sqlite', sqliteFile: path.join(tmpData, 'app.db') },
      { driver: 'sqlite', sqliteFile: path.join(tmpData, '.', 'app.db') }
    ),
    true
  );
  assert.equal(
    dbConfig.sameTarget(
      { driver: 'sqlite', sqliteFile: path.join(tmpData, 'app.db') },
      { driver: 'sqlite', sqliteFile: path.join(tmpData, 'other.db') }
    ),
    false
  );
  const pgBase = { driver: 'postgres', host: '127.0.0.1', port: 5432, database: 'df', user: 'df', password: 'secret', ssl: false, url: '' };
  assert.equal(dbConfig.sameTarget(pgBase, { ...pgBase, host: '127.0.0.1:5432' }), true);
  assert.equal(dbConfig.sameTarget(pgBase, { ...pgBase, host: '10.0.0.2' }), false);
  assert.equal(dbConfig.sameTarget(pgBase, { ...pgBase, password: 'new-secret' }), false);
  assert.equal(dbConfig.sameTarget(pgBase, { ...pgBase, ssl: true }), false);
  assert.equal(
    dbConfig.sameTarget(
      { driver: 'mysql', url: 'mysql://u:p@127.0.0.1:3306/a', ssl: false },
      { driver: 'mysql', url: 'mysql://u:p@127.0.0.1:3306/b', ssl: false }
    ),
    false
  );
});
