// Optional real-MySQL integration test. Disabled by default because it downloads/starts mysqld:
//   TEST_MYSQL=1 node --test test/db-mysql.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const enabled = process.env.TEST_MYSQL === '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-mysql-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');
process.env.DB_PG_MODULE = '';
process.env.DB_DRIVER = '';
process.env.DB_URL = '';
process.env.DB_HOST = '';
process.env.DB_PORT = '';
process.env.DB_NAME = '';
process.env.DB_USER = '';
process.env.DB_PASSWORD = '';
process.env.DB_SSL = '';

test('MySQL schema + account/config/send repositories round-trip', { skip: !enabled }, async () => {
  const { createDB } = require('mysql-memory-server');
  const server = await createDB({ version: '8.0' });
  let db;
  try {
    const dbConfig = require('../src/db-config');
    dbConfig.save({
      driver: 'mysql',
      host: '127.0.0.1',
      port: server.port,
      database: server.dbName,
      user: server.username,
      password: '',
    });
    db = require('../src/db');
    db.open();
    assert.equal(db.dialect, 'mysql');
    const repos = require('../src/repos');
    const { POOLS } = require('../src/pools');

    repos.seedPools(POOLS);
    repos.seedPools(POOLS);
    assert.equal(repos.listPools().length, POOLS.length);

    const acc = repos.upsertAccount({ label: 'M', profileDir: '/tmp/m', port: 9334, friend: 'Hime', enabled: true });
    repos.upsertAccount({ label: 'M', profileDir: '/tmp/m2', port: 9335, friend: 'Other', enabled: true });
    assert.equal(repos.getAccount('M').port, 9335);

    repos.replaceBands(acc.id, [{ name: '晚', startMin: 1200, endMin: 1410, minCount: 2, maxCount: 4 }]);
    repos.seedAccountDefaults(acc.id);
    assert.ok(Number(repos.getAccountSetting(acc.id, 'dailyTotal')) > 0);
    assert.equal(repos.listAccountPools(acc.id).length, POOLS.length);

    repos.setAccountSetting(acc.id, 'banWords', ['恐怖']);
    assert.deepEqual(repos.getAccountSetting(acc.id, 'banWords'), ['恐怖']);

    repos.addFriend(acc.id, 'Hime');
    repos.addFriend(acc.id, 'Hime', '123');
    assert.equal(repos.getFriendByName(acc.id, 'Hime').userid, '123');

    repos.savePlan(acc.id, '2026-11-25', { times: [1200, 1210], done: [1200] });
    repos.savePlan(acc.id, '2026-11-25', { times: [1200, 1210, 1220], done: [1200, 1210] });
    assert.deepEqual(repos.getPlan(acc.id, '2026-11-25').done, [1200, 1210]);

    repos.insertSend({ accountId: acc.id, ts: new Date(Date.now() - 1000).toISOString(), day: '2026-11-25', bucket: '默认推荐', source: 'recommend', title: 't', friend: 'Hime', ok: true, videoId: 'v1' });
    repos.insertSend({ accountId: acc.id, ts: new Date().toISOString(), day: '2026-11-25', bucket: '日番', title: 'u', friend: 'Hime', ok: false, videoId: 'v2' });
    assert.equal(repos.countSendsByDay('2026-11-25', acc.id), 1);
    assert.deepEqual(repos.friendSendCounts(acc.id, '2026-11-25'), { Hime: 1 });
    const sends = repos.listSends({ accountId: acc.id, limit: 10 });
    assert.equal(sends.length, 2);
    assert.equal(sends.find((x) => x.title === 't').source, 'recommend');

    const ts = '2026-11-25T00:00:00.000Z';
    repos.logEvent('mysql-test', { a: 1 }, ts);
    repos.logEvent('mysql-test', { a: 1 }, ts);
    assert.equal(repos.listEvents(20).filter((e) => e.event === 'mysql-test').length, 1);

    repos.upsertAccount({ label: 'N', profileDir: '/tmp/n', port: 9336, friend: 'Other', enabled: true });
    repos.upsertApiSession({
      sessionKey: 'uid:777000111',
      douyinUid: '777000111',
      accountLabel: 'M',
      accountName: 'MySQL号',
      payloadJson: JSON.stringify({ cookies: [{ name: 'sessionid', value: 'mysql-sid' }] }),
      createdAt: ts,
    });
    assert.equal(repos.getApiSession({ douyinUid: '777000111' }).account_label, 'M');
    repos.setSetting('mutualFriends:M', { list: [] });
    const del = repos.deleteAccount('M');
    assert.equal(del.deleted, true);
    assert.equal(repos.getAccount('M'), null);
    assert.equal(repos.getSetting('mutualFriends:M', null), null);
    assert.equal(repos.getApiSession({ douyinUid: '777000111' }), null);
  } finally {
    try { if (db) db.close(); } catch (e) {}
    await server.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
