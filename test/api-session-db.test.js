/**
 * @file Tests for UID-keyed DB persistence of API sessions, optional encryption,
 * and cross-container Chromium lock / cookie-seed recovery.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-api-session-db-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');
process.env.DB_DRIVER = 'sqlite';
delete process.env.SESSION_ENCRYPTION_KEY;

const db = require('../src/db');
const repos = require('../src/repos');
const apiSession = require('../src/api-session');
const externalSchema = require('../src/external-schema');
const { cleanStaleProfileLocks, shouldSeedCookies } = require('../src/browser-server');

function makeSession(overrides = {}) {
  return {
    version: 4,
    createdAt: new Date().toISOString(),
    account: 'acc-1',
    accountName: '主号',
    douyinUid: '100001234567',
    friend: 'Hime',
    template: { url: 'https://imapi.douyin.com/v1/message/send', bodyB64: 'AAAA' },
    cookies: [{ name: 'sessionid', value: 'secret-cookie-val', domain: '.douyin.com' }],
    ...overrides,
  };
}

test.after(() => {
  delete process.env.SESSION_ENCRYPTION_KEY;
  try { db.close(); } catch (e) {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('saves session to DB keyed by Douyin UID and survives local file loss', () => {
  const acc = repos.upsertAccount({ label: 'acc-1', profileDir: path.join(tmp, 'p1'), port: 9334, enabled: false });
  repos.setAccountSetting(acc.id, 'dockerLoginUid', JSON.stringify('100001234567'));

  apiSession.save(makeSession(), 'acc-1');
  const localFile = apiSession.pathFor('acc-1');
  assert.equal(fs.existsSync(localFile), true);

  // Simulate container rebuild wiping container-local /data/api-sessions.
  fs.rmSync(localFile, { force: true });
  assert.equal(fs.existsSync(localFile), false);

  const loaded = apiSession.load('acc-1');
  assert.ok(loaded);
  assert.equal(loaded._source, 'db');
  assert.equal(loaded._sessionKey, 'uid:100001234567');
  assert.equal(loaded.douyinUid, '100001234567');
  assert.equal(loaded.cookies[0].value, 'secret-cookie-val');

  const byUid = apiSession.loadByUid('100001234567');
  assert.ok(byUid);
  assert.equal(byUid.friend, 'Hime');
});

test('another account label bound to the same Douyin UID reuses the DB session', () => {
  const acc2 = repos.upsertAccount({ label: 'nas-node', profileDir: path.join(tmp, 'p2'), port: 9335, enabled: false });
  repos.setAccountSetting(acc2.id, 'dockerLoginUid', JSON.stringify('100001234567'));

  const loaded = apiSession.load('nas-node');
  assert.ok(loaded);
  assert.equal(loaded._source, 'db');
  assert.equal(loaded.douyinUid, '100001234567');
  assert.equal(loaded.cookies[0].value, 'secret-cookie-val');
});

test('prefers newer DB session over stale local file and migrates local-only files into DB', () => {
  const uid = '200009998888';
  const acc = repos.upsertAccount({ label: 'sync-acc', profileDir: path.join(tmp, 'p3'), port: 9336, enabled: false });
  repos.setAccountSetting(acc.id, 'dockerLoginUid', JSON.stringify(uid));

  const t1 = new Date(Date.now() - 3600000).toISOString();
  const t2 = new Date().toISOString();

  // Write a local-only legacy file first (bypassing DB).
  const localFile = apiSession.pathFor('sync-acc');
  fs.mkdirSync(path.dirname(localFile), { recursive: true });
  fs.writeFileSync(localFile, JSON.stringify(makeSession({
    account: 'sync-acc',
    douyinUid: uid,
    createdAt: t1,
    cookies: [{ name: 'sessionid', value: 'old-local', domain: '.douyin.com' }],
  })), { mode: 0o600 });

  // First load auto-migrates local file into DB.
  const migrated = apiSession.load('sync-acc');
  assert.equal(migrated.cookies[0].value, 'old-local');
  assert.ok(repos.getApiSession({ douyinUid: uid }));

  // Another host updates DB with a newer cookie while local file remains stale.
  repos.upsertApiSession({
    sessionKey: `uid:${uid}`,
    douyinUid: uid,
    accountLabel: 'sync-acc',
    accountName: '主号',
    payloadJson: JSON.stringify(makeSession({
      account: 'sync-acc',
      douyinUid: uid,
      createdAt: t2,
      cookies: [{ name: 'sessionid', value: 'fresh-from-db', domain: '.douyin.com' }],
    })),
    createdAt: t2,
  });

  const latest = apiSession.load('sync-acc');
  assert.equal(latest._source, 'db');
  assert.equal(latest.cookies[0].value, 'fresh-from-db');
});

test('upgrades label-keyed legacy DB record to UID-keyed record once UID is known', () => {
  repos.upsertAccount({ label: 'legacy-u', profileDir: path.join(tmp, 'p4'), port: 9337, enabled: false });
  apiSession.save(makeSession({ account: 'legacy-u', douyinUid: '', dockerLoginUid: '' }), 'legacy-u');
  assert.equal(repos.getApiSession({ accountLabel: 'legacy-u' }).session_key, 'label:legacy-u');

  apiSession.save(makeSession({ account: 'legacy-u', douyinUid: '300001112222' }), 'legacy-u');
  const rows = repos.listApiSessions().filter((r) => r.account_label === 'legacy-u');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].session_key, 'uid:300001112222');
});

test('supports optional AES-256-GCM encryption via SESSION_ENCRYPTION_KEY', () => {
  const uid = '400005556666';
  const acc = repos.upsertAccount({ label: 'enc-acc', profileDir: path.join(tmp, 'p5'), port: 9338, enabled: false });
  repos.setAccountSetting(acc.id, 'dockerLoginUid', JSON.stringify(uid));

  process.env.SESSION_ENCRYPTION_KEY = 'super-secret-passphrase';
  try {
    apiSession.save(makeSession({
      account: 'enc-acc',
      douyinUid: uid,
      cookies: [{ name: 'sessionid', value: 'ultra-sensitive-token', domain: '.douyin.com' }],
    }), 'enc-acc');

    const rawRow = repos.getApiSession({ douyinUid: uid });
    assert.ok(rawRow);
    assert.equal(rawRow.payload_json.includes('ultra-sensitive-token'), false);
    assert.equal(JSON.parse(rawRow.payload_json).__enc, 'aes-256-gcm');

    fs.rmSync(apiSession.pathFor('enc-acc'), { force: true });
    const decrypted = apiSession.load('enc-acc');
    assert.ok(decrypted);
    assert.equal(decrypted.cookies[0].value, 'ultra-sensitive-token');

    process.env.SESSION_ENCRYPTION_KEY = 'wrong-key';
    assert.equal(apiSession.load('enc-acc'), null);
  } finally {
    delete process.env.SESSION_ENCRYPTION_KEY;
  }
});

test('deleteAccount and clearAccount remove DB sessions cleanly', () => {
  const uid = '500007778888';
  const acc = repos.upsertAccount({ label: 'del-acc', profileDir: path.join(tmp, 'p6'), port: 9339, enabled: false });
  repos.setAccountSetting(acc.id, 'dockerLoginUid', JSON.stringify(uid));
  apiSession.save(makeSession({ account: 'del-acc', douyinUid: uid }), 'del-acc');
  assert.ok(apiSession.loadByUid(uid));

  const out = repos.deleteAccount('del-acc');
  assert.equal(out.deleted, true);
  assert.equal(out.douyinUid, uid);
  apiSession.clearAccount('del-acc', { uid: out.douyinUid });
  assert.equal(apiSession.loadByUid(uid), null);
  assert.equal(apiSession.load('del-acc'), null);
});

test('external MySQL and PostgreSQL schemas include api_sessions table', () => {
  const mysqlSql = externalSchema.statements('mysql').join('\n');
  const pgSql = externalSchema.statements('postgres').join('\n');
  assert.match(mysqlSql, /CREATE TABLE IF NOT EXISTS api_sessions[\s\S]*douyin_uid[\s\S]*MEDIUMTEXT/);
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS api_sessions[\s\S]*douyin_uid/);
});

test('cleanStaleProfileLocks clears cross-container and dead-PID locks while keeping live locks', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'profile-lock-'));
  const lock = path.join(dir, 'SingletonLock');
  const cookie = path.join(dir, 'SingletonCookie');

  // 1. Cross-container stale lock in Docker mode -> cleaned
  fs.symlinkSync('old-container-id-999999', lock);
  fs.writeFileSync(cookie, '1');
  assert.equal(cleanStaleProfileLocks(dir, { isDocker: true, hostname: 'new-container-id' }), true);
  assert.throws(() => fs.lstatSync(lock));
  assert.equal(fs.existsSync(cookie), false);

  // 2. Dead PID on same host -> cleaned
  fs.symlinkSync(`${os.hostname()}-99999999`, lock);
  assert.equal(cleanStaleProfileLocks(dir, { isDocker: false, hostname: os.hostname() }), true);
  assert.throws(() => fs.lstatSync(lock));

  // 3. Live PID on same host -> preserved
  fs.symlinkSync(`${os.hostname()}-${process.pid}`, lock);
  assert.equal(cleanStaleProfileLocks(dir, { isDocker: true, hostname: os.hostname() }), false);
  assert.equal(fs.lstatSync(lock).isSymbolicLink(), true);
});

test('shouldSeedCookies seeds empty profiles and updates when sessionid rotates', () => {
  const fresh = [{ name: 'sessionid', value: 'new-sid' }];
  assert.equal(shouldSeedCookies([], fresh), true);
  assert.equal(shouldSeedCookies([{ name: 'sessionid', value: 'old-sid' }], fresh), true);
  assert.equal(shouldSeedCookies([{ name: 'sessionid', value: 'new-sid' }], fresh), false);
  assert.equal(shouldSeedCookies([{ name: 'sessionid', value: 'new-sid' }], []), false);
});
