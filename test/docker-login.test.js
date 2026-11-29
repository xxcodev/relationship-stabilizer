const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const { test, before, after } = require('node:test');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-login-test-'));
process.env.DATA_DIR = dataDir;
process.env.DB_FILE = path.join(dataDir, 'app.db');
process.env.DB_DRIVER = 'sqlite';

const db = require('../src/db');
const repos = require('../src/repos');
const apiSession = require('../src/api-session');
const { createDockerLogin } = require('../src/docker-login');

const UID = '1234567890123456789';
const WRONG_UID = '1234567890123456701';
const boundKey = 'dockerLoginUid';

function makeSession(uid, label, marker, hoursAgo = 0) {
  return {
    account: label,
    createdAt: new Date(Date.now() - hoursAgo * 3600000).toISOString(),
    searchUrl: 'https://www.douyin.com/aweme/v1/web/general/search/single/?keyword=test',
    template: { url: 'https://imapi.douyin.com/v1/message/send', bodyB64: 'YQ==' },
    cookies: [{ name: 'syntheticIdentity', value: uid }],
    marker,
  };
}

function makeAccount(label, port, enabled = false) {
  return repos.upsertAccount({ label, profileDir: '/legacy/' + label, port, enabled });
}

function makeCoordinator({ identityUid = UID, exportSession, verifyIdentity } = {}) {
  const controller = createDockerLogin({
    launchBrowser(profile) {
      assert.equal(fs.existsSync(profile), true);
      return { port: 4444, ready: Promise.resolve(4444), stop: async () => {} };
    },
    browserIdentity: async () => ({ ok: true, loggedIn: true, uid: identityUid, nickname: '扫码账号' }),
    exportSession: exportSession || (async ({ account, expectedUid }) => ({
      session: makeSession(expectedUid, account.label, 'replaced'),
    })),
    verifyIdentity: verifyIdentity || (async (session) => ({ uid: session.cookies[0].value })),
  });
  return controller;
}

async function until(getState, predicate) {
  for (let i = 0; i < 100; i++) {
    const value = await getState();
    if (predicate(value)) return value;
    await delay(2);
  }
  assert.fail('workspace did not reach expected state');
}

before(() => {
  makeAccount('primary', 9333);
});

after(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('an existing bound account rejects a different UID without replacing its session', async () => {
  const acc = repos.getAccount('primary');
  repos.setAccountSetting(acc.id, boundKey, JSON.stringify(UID));
  apiSession.save(makeSession(UID, acc.label, 'old'), acc.label);
  const coordinator = makeCoordinator({
    identityUid: WRONG_UID,
    exportSession: async () => assert.fail('wrong UID must never be exported'),
  });
  const workspace = coordinator.start({ label: acc.label });
  await until(() => coordinator.status(workspace.id), (state) => state.state === 'logged-in');
  await assert.rejects(coordinator.finish(workspace.id, WRONG_UID), /UID 不同/);
  assert.throws(() => coordinator.startRefresh(acc), /正在登录/);
  assert.equal(apiSession.load(acc.label).marker, 'old');
  await coordinator.cancel(workspace.id);
  assert.equal(coordinator.canView(workspace.id), false);
  assert.equal(repos.getAccountSetting(acc.id, boundKey), UID);
});

test('staged relogin stays private, confirms a legacy binding and publishes its verified profile', async () => {
  const acc = makeAccount('legacy', 9334);
  apiSession.save(makeSession(WRONG_UID, acc.label, 'old'), acc.label);
  const coordinator = makeCoordinator({
    identityUid: WRONG_UID,
    verifyIdentity: async () => { throw new Error('expired migration fixture'); },
    exportSession: async ({ account, commit, profileDir, expectedUid, seedExisting }) => {
      assert.equal(commit, false);
      assert.equal(seedExisting, false);
      assert.equal(expectedUid, WRONG_UID);
      assert.match(path.basename(profileDir), /^\.login-/);
      fs.writeFileSync(path.join(profileDir, 'synthetic-profile'), 'persisted');
      return { session: makeSession(expectedUid, account.label, 'replaced') };
    },
  });
  const workspace = coordinator.start({ label: acc.label });
  await until(() => coordinator.status(workspace.id), (state) => state.state === 'logged-in');
  assert.equal(coordinator.canView(workspace.id), true);
  await assert.rejects(coordinator.finish(workspace.id), (error) => error.detail?.uid === WRONG_UID);
  assert.equal(apiSession.load(acc.label).marker, 'old');
  assert.equal((await coordinator.finish(workspace.id, WRONG_UID)).state, 'exporting');
  assert.equal(coordinator.canView(workspace.id), false);
  await until(() => coordinator.status(workspace.id), (state) => state.state === 'ready');
  const session = apiSession.load(acc.label);
  assert.equal(session.marker, 'replaced');
  assert.equal(session.profileRef, workspace.id);
  assert.equal(fs.existsSync(path.join(dataDir, 'browser-profiles', session.profileRef, 'synthetic-profile')), true);
  assert.equal(repos.getAccountSetting(acc.id, boundKey), WRONG_UID);
  assert.equal(repos.getAccount(acc.label).id, acc.id);
});

test('new account creation waits for a complete export and preserves a paused default', async () => {
  const coordinator = makeCoordinator({ identityUid: '9991' });
  const workspace = coordinator.start({ name: '新账户', friend: '测试好友' });
  await until(() => coordinator.status(workspace.id), (state) => state.state === 'logged-in');
  assert.equal(repos.getAccount(workspace.label), null);
  await coordinator.finish(workspace.id);
  await until(() => coordinator.status(workspace.id), (state) => state.state === 'ready');
  const acc = repos.getAccount(workspace.label);
  assert.equal(acc.enabled, 0);
  assert.equal(acc.display_name, '新账户');
  assert.equal(repos.getAccountSetting(acc.id, boundKey), '9991');
  assert.deepEqual(repos.listEnabledFriendNames(acc.id), ['测试好友']);
});

test('an incomplete recommendation export keeps the prior saved bundle', async () => {
  const acc = makeAccount('recommend-account', 9337);
  const uid = '9994';
  repos.setAccountSetting(acc.id, 'videoSource', 'recommend');
  repos.setAccountSetting(acc.id, boundKey, JSON.stringify(uid));
  const previous = makeSession(uid, acc.label, 'old');
  previous.feedUrl = 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10';
  apiSession.save(previous, acc.label);
  const coordinator = makeCoordinator({ identityUid: uid });
  const workspace = coordinator.start({ label: acc.label });
  await until(() => coordinator.status(workspace.id), (state) => state.state === 'logged-in');
  await coordinator.finish(workspace.id);
  const state = await until(() => coordinator.status(workspace.id), (state) => state.state === 'error');
  assert.match(state.error, /推荐选片会话/);
  assert.equal(apiSession.load(acc.label).marker, 'old');
  assert.equal(fs.existsSync(path.join(dataDir, 'browser-profiles', workspace.id)), false);
});

test('login exposes export frames while saving and can save a recommendation-only session', async () => {
  const frame = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/screen?format=jpeg');
    res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(frame);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const acc = makeAccount('recommend-only-export', 9340);
  const uid = '9988';
  repos.setAccountSetting(acc.id, boundKey, JSON.stringify(uid));
  let resumeExport;
  const pending = new Promise((resolve) => { resumeExport = resolve; });
  const coordinator = makeCoordinator({ identityUid: uid, async exportSession({ onBrowserReady }) {
    onBrowserReady(server.address().port);
    await pending;
    const session = makeSession(uid, acc.label, 'recommend-only');
    session.searchUrl = null;
    session.feedUrl = 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10';
    return { session };
  } });
  try {
    const workspace = coordinator.start({ label: acc.label });
    await until(() => coordinator.status(workspace.id), (status) => status.state === 'logged-in');
    await assert.rejects(coordinator.exportScreen(workspace.id), { statusCode: 404 });
    await coordinator.finish(workspace.id);
    await until(() => coordinator.status(workspace.id), (status) => status.screenAvailable);
    assert.equal(coordinator.canView(workspace.id), false);
    assert.deepEqual(await coordinator.exportScreen(workspace.id), frame);
    resumeExport();
    const state = await until(() => coordinator.status(workspace.id), (status) => status.state === 'ready');
    assert.equal(state.screenAvailable, false);
    assert.match(state.notice, /默认推荐/);
    assert.equal(apiSession.load(acc.label).marker, 'recommend-only');
    assert.match(coordinator.accountStatus(acc).sourceWarning, /默认推荐/);
    await assert.rejects(coordinator.exportScreen(workspace.id), { statusCode: 404 });
  } finally {
    resumeExport();
    server.close();
  }
});

test('JSON import verifies the account, ignores untrusted profile pointers and preserves credentials on rejection', async () => {
  const acc = makeAccount('import-account', 9338);
  const coordinator = makeCoordinator();
  const session = { ...makeSession('9992', acc.label, 'imported'), profileRef: '../../private', dockerLoginUid: '9993' };
  await assert.rejects(coordinator.importSession(acc, session), (error) => error.detail?.uid === '9992');
  assert.equal(apiSession.load(acc.label), null);
  await coordinator.importSession(acc, session, '9992');
  assert.equal(apiSession.load(acc.label).dockerLoginUid, '9992');
  assert.equal(apiSession.load(acc.label).profileRef, undefined);
  await assert.rejects(coordinator.importSession(acc, makeSession('9995', acc.label, 'wrong'), '9995'), /UID 不同/);
  assert.equal(apiSession.load(acc.label).marker, 'imported');
});

test('the refresh timer also renews paused accounts that can still use automatic read marking', async () => {
  const acc = makeAccount('refresh-account', 9339);
  const uid = '9996';
  repos.setAccountSetting(acc.id, boundKey, JSON.stringify(uid));
  apiSession.save(makeSession(uid, acc.label, 'old', 11), acc.label);
  const coordinator = makeCoordinator();
  await coordinator.tick();
  await until(() => coordinator.getRefreshJob(acc.label), (job) => job && !job.running);
  assert.equal(coordinator.getRefreshJob(acc.label).ok, true);
  assert.equal(coordinator.accountStatus(acc).loginState, 'ready');
  assert.equal(apiSession.load(acc.label).marker, 'replaced');
});
