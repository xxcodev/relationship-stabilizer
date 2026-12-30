// Dashboard config/preview/db/AI endpoints against a throwaway SQLite database.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-dash-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');

const repos = require('../src/repos');
const burstPlanner = require('../src/burst');
const { POOLS } = require('../src/pools');
const { startServer } = require('../src/dashboard');
const db = require('../src/db');

let server;
let url;

test.before(async () => {
  repos.seedPools(POOLS);
  const a = repos.upsertAccount({ label: 'A', profileDir: path.join(tmp, 'pa'), port: 9334, friend: 'Hime', enabled: true });
  const b = repos.upsertAccount({ label: 'B', profileDir: path.join(tmp, 'pb'), port: 9335, friend: 'Other', enabled: true });
  for (const acc of [a, b]) {
    repos.replaceBands(acc.id, [{ name: '晚间', startMin: 1200, endMin: 1410, minCount: 2, maxCount: 4 }]);
    repos.seedAccountDefaults(acc.id);
  }
  repos.setSetting('activeAccount', 'A');
  const started = await startServer({ host: '127.0.0.1', port: 0 });
  server = started.server;
  url = started.url;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = async (p) => (await fetch(url + p)).json();
const post = async (p, body) => (await fetch(url + p, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})).json();

const ACCOUNT_A_POINTS = [
  { mode: 'fixed', time: '09:00', count: 3 },
  { mode: 'random', from: '12:00', to: '14:00', count: 2 },
];

test('schedule config round-trips per account', async () => {
  const before = await get('/api/config');
  assert.equal(before.account, 'A');
  // No schedulePoints stored yet: the legacy bands/dailyTotal config is converted on read.
  assert.ok(Array.isArray(before.schedulePoints) && before.schedulePoints.length >= 1);

  const saved = await post('/api/config', {
    account: 'A',
    enabled: true,
    schedulePoints: ACCOUNT_A_POINTS,
    burstMinSec: 15,
    burstMaxSec: 45,
    burstDurationFloor: true,
    burstFallbackSec: 20,
    videoSource: 'pool',
    dailyReadEnabled: false,
    weekendRandomEnabled: false,
    filterAgeEnabled: false,
    filterMinLikes: 1000,
    filterMinComments: 20,
    filterMinFavorites: 5,
    filterMinShares: 2,
    filterLikesEnabled: true,
    filterCommentsEnabled: true,
    filterFavoritesEnabled: false,
    filterSharesEnabled: true,
    banWords: ['恐怖'],
    recommendMaxAgeDays: 14,
    pools: {},
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.config.filterAgeEnabled, false);
  assert.equal(saved.config.filterMinLikes, 1000);
  assert.equal(saved.config.filterMinComments, 20);
  assert.equal(saved.config.filterMinFavorites, 5);
  assert.equal(saved.config.filterMinShares, 2);
  assert.equal(saved.config.filterLikesEnabled, true);
  assert.equal(saved.config.filterCommentsEnabled, true);
  assert.equal(saved.config.filterFavoritesEnabled, false);
  assert.equal(saved.config.filterSharesEnabled, true);
  assert.deepEqual(saved.config.schedulePoints, ACCOUNT_A_POINTS);
  assert.equal(saved.config.scheduleTotal, 5);
  assert.equal(saved.config.burstMinSec, 15);
  assert.equal(saved.config.burstMaxSec, 45);
  assert.equal(saved.config.burstDurationFloor, true);
  assert.equal(saved.config.burstFallbackSec, 20);
  assert.equal(saved.config.recommendMaxAgeDays, 14);
  assert.equal(saved.config.dailyReadEnabled, false);
  assert.deepEqual(saved.config.banWords, ['恐怖']);

  const b = await post('/api/config', {
    account: 'B',
    enabled: true,
    schedulePoints: [{ mode: 'fixed', time: '21:00', count: 5 }],
    burstMinSec: 10,
    burstMaxSec: 30,
    burstDurationFloor: false,
    burstFallbackSec: 0,
    videoSource: 'pool',
    banWords: [],
    pools: {},
  });
  assert.equal(b.config.schedulePoints.length, 1);
  assert.equal(b.config.schedulePoints[0].time, '21:00');

  const aAgain = await get('/api/config');
  assert.deepEqual(aAgain.schedulePoints, ACCOUNT_A_POINTS);
  assert.equal(aAgain.burstMinSec, 15);
  assert.equal(aAgain.filterMinLikes, 1000);
  assert.equal(aAgain.filterAgeEnabled, false);
  assert.equal(aAgain.filterLikesEnabled, true);
  assert.equal(aAgain.filterFavoritesEnabled, false);
  assert.equal(aAgain.account, 'A', 'the active account is still A');
});

test('preview estimates every trigger', async () => {
  const out = await post('/api/preview', {
    account: 'A',
    enabled: true,
    schedulePoints: ACCOUNT_A_POINTS,
    burstMinSec: 15,
    burstMaxSec: 45,
    burstDurationFloor: true,
    burstFallbackSec: 20,
    videoSource: 'pool',
    banWords: [],
  });
  assert.equal(out.ok, true);
  assert.equal(out.mode, 'schedule');
  assert.equal(out.pointCount, 2);
  assert.equal(out.count, 5);
  assert.deepEqual(out.points.map((p) => p.mode), ['fixed', 'random']);
  assert.ok(out.points.every((p) => p.end));
  assert.match(out.summary, /09:00×3/);
  assert.match(out.summary, /12:00–14:00 随机×2/);
});

test('database and AI status endpoints default to SQLite/off', async () => {
  const database = await get('/api/database');
  assert.equal(database.active, 'sqlite');
  assert.equal(database.config.driver, 'sqlite');
  const tested = await post('/api/database/test', { driver: 'sqlite', sqliteFile: process.env.DB_FILE });
  assert.equal(tested.ok, true);
  assert.equal(tested.driver, 'sqlite');

  const ai = await get('/api/ai/status');
  assert.equal(ai.ok, true);
  assert.equal(ai.config.enabled, false);
  assert.equal(ai.aiMode, 'off');
});

test('switching the configured driver requires an app restart', async () => {
  const saved = await post('/api/database', {
    driver: 'postgres',
    host: '127.0.0.1',
    port: 5432,
    database: 'df',
    user: 'df',
    password: 'secret',
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.restartRequired, true);
  const restart = await post('/api/control', { action: 'restart' });
  assert.equal(restart.ok, false);
  assert.match(restart.error, /重启整个应用/);
  // restore SQLite so other tests / cleanup are unaffected
  const back = await post('/api/database', { driver: 'sqlite', sqliteFile: process.env.DB_FILE });
  assert.equal(back.ok, true);
  assert.equal(back.restartRequired, false);
});

test('data exposes schedule progress and the next trigger', async () => {
  const acc = repos.getAccount('A');
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const plan = burstPlanner.normalizeConfig({
    points: ACCOUNT_A_POINTS,
    minSec: 15, maxSec: 45, floor: true, fallbackSec: 20,
  });
  const state = burstPlanner.freshState({ day, burst: plan, nowMs: Date.now() });
  state.points[0] = { ...state.points[0], sent: 1, status: 'running', nextAt: Date.now() + 20000, lastDurationMs: 9000 };
  state.lastDurationMs = 9000;
  burstPlanner.settleState(state);
  repos.saveBurstState(acc.id, state);

  const data = await get('/api/data');
  assert.equal(data.todayPlan, 5);
  assert.equal(data.schedule.sent, 1);
  assert.equal(data.schedule.points.length, 2);
  assert.equal(data.schedule.points[0].sent, 1);
  assert.equal(data.schedule.lastDurationMs, 9000);
  assert.ok(data.schedule.nextAt);
  assert.ok(data.schedule.timeline.some((t) => t.status === 'pending'));
});

test('today\'s progress can be reset', async () => {
  const acc = repos.getAccount('A');
  const reset = await post('/api/today/burst-reset', { account: 'A' });
  assert.equal(reset.ok, true);
  const fresh = repos.getBurstState(acc.id);
  assert.ok(fresh);
  assert.equal(fresh.sent, 0);
  assert.equal(fresh.points.length, 2);
  assert.deepEqual(fresh.points.map((p) => p.sent), [0, 0]);
  if (reset.forceNow) assert.equal(fresh.points[0].startAt, fresh.points[0].nextAt);
});

test('auto read config round-trips and requires a friend when enabled', async () => {
  const before = await get('/api/auto-read');
  assert.equal(before.config.enabled, false);
  const bad = await post('/api/auto-read', { enabled: true, friends: [] });
  assert.equal(bad.ok, false);
  const saved = await post('/api/auto-read', {
    enabled: true,
    friends: [{ uid: '12345', name: 'Hime' }, { uid: '67890', name: 'Other' }],
    minMin: 10,
    maxMin: 60,
    windowEnabled: true,
    windowStart: '09:00',
    windowEnd: '23:00',
    windowIntervalMin: 15,
    outside: 'pause',
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.config.enabled, true);
  assert.equal(saved.config.friends.length, 2);
  assert.equal(saved.config.friends[0].uid, '12345');
  assert.equal(saved.config.minMin, 10);
  assert.equal(saved.config.maxMin, 60);
  assert.equal(saved.config.minSec, 600);
  assert.equal(saved.config.maxSec, 3600);
  assert.equal(saved.config.windowEnabled, true);
  assert.equal(saved.config.windowIntervalMin, 15);
  assert.equal(saved.config.windowIntervalSec, 900);
  assert.equal(saved.config.outside, 'pause');
  const secSaved = await post('/api/auto-read', {
    enabled: true,
    friends: [{ uid: '12345', name: 'Hime' }],
    minSec: 15,
    maxSec: 45,
    windowEnabled: true,
    windowStart: '09:00',
    windowEnd: '23:00',
    windowIntervalSec: 30,
    outside: 'random',
  });
  assert.equal(secSaved.config.minSec, 15);
  assert.equal(secSaved.config.maxSec, 45);
  assert.equal(secSaved.config.windowIntervalSec, 30);
  const off = await post('/api/auto-read', {
    enabled: false,
    friends: [{ uid: '12345', name: 'Hime' }],
  });
  assert.equal(off.config.enabled, false);
});

test('full-history counts, server-side records pagination and CSV export exceed 200 cap', async () => {
  const acc = repos.getAccount('A');
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  for (let i = 0; i < 205; i++) {
    repos.insertSend({
      accountId: acc.id,
      ts: new Date(Date.now() - (205 - i) * 1000).toISOString(),
      bucket: i % 2 === 0 ? '美食' : '萌宠',
      title: `视频标题-${i}`,
      author: `@作者${i}`,
      likes: 100 + i,
      friend: 'Hime',
      ok: i < 200,
      toast: i < 200 ? 'HTTP API 已发送' : '超时失败',
      day,
    });
  }

  const data = await get('/api/data');
  assert.equal(data.totalSends, 205);
  assert.equal(data.totalOkSends, 200);
  assert.equal(data.sends.length, 200);

  const accounts = await get('/api/accounts');
  const aRow = accounts.accounts.find((x) => x.label === 'A');
  assert.equal(aRow.sends, 205);

  const page1 = await get('/api/records?page=1&pageSize=20');
  assert.equal(page1.ok, true);
  assert.equal(page1.allTotal, 205);
  assert.equal(page1.okCount, 200);
  assert.equal(page1.failCount, 5);
  assert.equal(page1.items.length, 20);
  assert.equal(page1.totalPages, 11);
  assert.deepEqual(page1.buckets.sort(), ['美食', '萌宠']);

  const failedOnly = await get('/api/records?result=failed&page=1&pageSize=20');
  assert.equal(failedOnly.total, 5);
  assert.equal(failedOnly.items.length, 5);
  assert.ok(failedOnly.items.every((x) => !x.ok));

  const searched = await get('/api/records?q=' + encodeURIComponent('视频标题-204'));
  assert.equal(searched.total, 1);
  assert.equal(searched.items[0].title, '视频标题-204');

  const csvRes = await fetch(url + '/api/records/export.csv?result=failed');
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
  const csvBuf = Buffer.from(await csvRes.arrayBuffer());
  assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = csvBuf.toString('utf8');
  assert.equal(csvText.trim().split('\n').length, 6);
});

test('batch friend add and cross-account config copy work cleanly', async () => {
  const batch = await post('/api/friends/batch', {
    friends: [
      { name: '好友甲', userid: '10001' },
      { name: '好友乙', userid: '10002' },
    ],
  });
  assert.equal(batch.ok, true);
  assert.equal(batch.added, 2);
  assert.equal(batch.failed, 0);
  assert.ok(batch.friends.some((f) => f.userid === '10001' && f.name === '好友甲'));
  assert.ok(batch.friends.some((f) => f.userid === '10002' && f.name === '好友乙'));

  const copied = await post('/api/config/copy', { fromAccount: 'A', toAccount: 'B' });
  assert.equal(copied.ok, true);
  assert.ok(copied.copiedSettings >= 1);
  assert.deepEqual(copied.config.schedulePoints, ACCOUNT_A_POINTS);
  assert.deepEqual(copied.config.banWords, ['恐怖']);
  const accB = repos.getAccount('B');
  assert.equal(repos.getBurstState(accB.id), null);
});

test('dashboard root supports ETag 304 and gzip and ships UI optimizations', async () => {
  const res = await fetch(url + '/', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(res.status, 200);
  const etag = res.headers.get('etag');
  assert.ok(etag);
  const html = await res.text();
  assert.ok(html.includes('id="cfgDirtyBar"'));
  assert.ok(html.includes('id="homeTabs"'));
  assert.ok(html.includes('id="swimlaneGrid"'));
  assert.ok(html.includes('data-sched-preset="balanced"'));
  assert.ok(html.includes('id="btnSaveHomeSchedule"'));
  assert.ok(html.includes('id="cfgCopyFrom"'));
  assert.ok(html.includes('id="apiImportJson"'));
  assert.ok(html.includes('id="vue-mobile-chrome"'));
  assert.ok(html.includes('id="vue-diag-inspector"'));
  const cssMatch = /href="(\/assets\/index-[^"]+\.css)"/.exec(html);
  const jsMatch = /src="(\/assets\/index-[^"]+\.js)"/.exec(html);
  assert.ok(cssMatch && jsMatch, 'index.html should reference Vite-built CSS and JS bundles');
  const cssRes = await fetch(url + cssMatch[1]);
  assert.equal(cssRes.status, 200);
  const cssText = await cssRes.text();
  assert.ok(cssText.includes('.hb-mobile-tabbar') || cssText.includes('--page-gutter'));
  assert.ok(cssText.includes('--mobile-header-h'), 'mobile sticky header height variable should be bundled');
  assert.ok(html.includes('id="aiPetVideo"') && html.includes('preload="none"'), 'aiPetVideo should start deferred/hidden to prevent iOS Safari black box');
  assert.ok(!html.includes('id="homeBrowserPill"'));
  assert.ok(!html.includes('id="homeScreenCard"'));
  assert.ok(!html.includes('id="apiModeSeg"'));
  assert.ok(!html.includes('id="sec-connection"'));
  assert.ok(!html.includes('active.bands'));
  assert.ok(!html.includes('05 AI'));
  assert.ok(html.includes('来源方式'));

  const loginRes = await fetch(url + '/login');
  assert.equal(loginRes.status, 200);
  const loginHtml = await loginRes.text();
  assert.ok(loginHtml.includes('id="login-app"'));

  const res304 = await fetch(url + '/', { headers: { 'if-none-match': etag } });
  assert.equal(res304.status, 304);
});

test('pure API mode rejects browser mode and supports direct session JSON import', async () => {
  const rejected = await post('/api/api-session/mode', { mode: 'browser' });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /纯 API/);

  const imported = await post('/api/api-session/import', {
    account: 'A',
    raw: JSON.stringify({
      cookies: [{ name: 'sessionid', value: 'pure-api-cookie' }],
      template: { bodyB64: 'AA==' },
    }),
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.valid, true);
  assert.equal(imported.cookies, 1);
  const saved = await get('/api/api-session?account=A');
  const missing = await get('/api/api-session?account=B');
  assert.equal(saved.account, 'A');
  assert.equal(saved.present, true);
  assert.equal(missing.account, 'B');
  assert.equal(missing.present, false);
});

test('POST and DELETE /api/pools manage all categories and guard the last remaining pool', async () => {
  const html = await (await fetch(url + '/')).text();
  assert.ok(html.includes('id="poolAddToggle"'));
  assert.ok(html.includes('id="poolAddBar"'));

  const createdRes = await fetch(url + '/api/pools', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '健身测试', keyword: '健身日常' }),
  });
  assert.equal(createdRes.status, 200);
  const created = await createdRes.json();
  assert.equal(created.ok, true);
  assert.equal(created.pool.name, '健身测试');
  assert.equal(created.pool.keyword, '健身日常');
  const found = created.pools.find((p) => p.name === '健身测试');
  assert.ok(found && found.enabled === true && found.builtin === false);

  const dupRes = await fetch(url + '/api/pools', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '健身测试' }),
  });
  assert.equal(dupRes.status, 409);

  const builtinDelRes = await fetch(url + '/api/pools', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '沙雕' }),
  });
  assert.equal(builtinDelRes.status, 200);
  const builtinDelJson = await builtinDelRes.json();
  assert.equal(builtinDelJson.ok, true);
  assert.equal(builtinDelJson.pools.some((p) => p.name === '沙雕'), false);

  const delRes = await fetch(url + '/api/pools', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '健身测试' }),
  });
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.ok, true);
  assert.equal(delJson.pools.some((p) => p.name === '健身测试'), false);

  const subRes = await fetch(url + '/api/pools', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '沙雕宠物', keyword: '沙雕动物', parentName: '搞笑' }),
  });
  assert.equal(subRes.status, 200);
  const subJson = await subRes.json();
  assert.equal(subJson.pool.parent_name, '搞笑');
  const delSubRes = await fetch(url + '/api/pools', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '沙雕宠物' }),
  });
  assert.equal(delSubRes.status, 200);
  const delSubJson = await delSubRes.json();
  assert.equal(delSubJson.pools.some((p) => p.name === '沙雕宠物'), false);

  // Guard deleting down to zero pools
  const remaining = delSubJson.pools.filter((p) => p.parent_id == null);
  for (let i = 0; i < remaining.length - 1; i++) {
    const r = await fetch(url + '/api/pools', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: remaining[i].name }),
    });
    assert.equal(r.status, 200);
  }
  const lastName = remaining[remaining.length - 1].name;
  const lastDel = await fetch(url + '/api/pools', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: lastName }),
  });
  assert.equal(lastDel.status, 400);
});

test('accounts support in-app QR bridge and per-account deletion', async () => {
  const http = require('node:http');
  const calls = [];
  const bridge = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const u = new URL(req.url, 'http://127.0.0.1');
    calls.push({ method: req.method, path: u.pathname, token: req.headers['x-bridge-token'], body: body ? JSON.parse(body) : null });
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/qr-login') return res.end(JSON.stringify({ ok: true, status: 'waiting' }));
    if (u.pathname === '/qr-status') {
      return res.end(JSON.stringify({ ok: true, status: 'done', nickname: '扫码新号', hasCookies: true, hasFeed: true, hasSearch: true }));
    }
    if (u.pathname === '/clear-partition') return res.end(JSON.stringify({ ok: true }));
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise((r) => bridge.listen(0, '127.0.0.1', r));
  const bridgePort = bridge.address().port;
  const prevUrl = process.env.DF_APP_BRIDGE_URL;
  const prevToken = process.env.DF_APP_BRIDGE_TOKEN;
  process.env.DF_APP_BRIDGE_URL = `http://127.0.0.1:${bridgePort}`;
  process.env.DF_APP_BRIDGE_TOKEN = 'test-bridge-token';

  try {
    // Delete 'B' so 'A' stays the only remaining account; only 'A' may be deleted on purpose.
    const delB = await fetch(url + '/api/accounts', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'B' }),
    });
    assert.equal(delB.status, 200);

    // Add account via in-app QR bridge — must keep current activeAccount ('A') unchanged
    const qrRes = await post('/api/accounts/add-qr', { name: '小号测试', friend: '小美' });
    assert.equal(qrRes.ok, true);
    assert.equal(qrRes.mode, 'electron');
    assert.equal(qrRes.account.label, '小号测试');
    assert.equal(repos.getSetting('activeAccount'), 'A');
    assert.ok(calls.some((c) => c.path === '/qr-login' && c.token === 'test-bridge-token' && c.body.label === '小号测试'));

    const stRes = await fetch(url + '/api/accounts/qr-status?label=' + encodeURIComponent('小号测试'));
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.status, 'done');
    assert.equal(stJson.nickname, '扫码新号');

    // Delete the newly added account ('小号测试'), keeping activeAccount ('A')
    const delNew = await fetch(url + '/api/accounts', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: '小号测试' }),
    });
    assert.equal(delNew.status, 200);
    const delNewJson = await delNew.json();
    assert.equal(delNewJson.ok, true);
    assert.equal(delNewJson.deleted, '小号测试');
    assert.equal(delNewJson.active, 'A');
    assert.equal(repos.getAccount('小号测试'), null);
    assert.ok(calls.some((c) => c.path === '/clear-partition' && c.body.label === '小号测试'));
  } finally {
    if (prevUrl === undefined) delete process.env.DF_APP_BRIDGE_URL; else process.env.DF_APP_BRIDGE_URL = prevUrl;
    if (prevToken === undefined) delete process.env.DF_APP_BRIDGE_TOKEN; else process.env.DF_APP_BRIDGE_TOKEN = prevToken;
    await new Promise((r) => bridge.close(r));
  }
});

test('GET /api/read-records returns filtered read receipt history for the active account', async () => {
  const html = await (await fetch(url + '/')).text();
  assert.ok(html.includes('id="recViewTabs"'));
  assert.ok(html.includes('id="readTable"'));

  repos.logEvent('auto-read', { account: 'A', friends: ['Hime'], count: 1 });
  repos.logEvent('daily-read', { account: 'A', friend: 'Hime', conversationId: '0:1:100:200' });
  repos.logEvent('auto-read-fail', { account: 'A', friends: ['Other'], error: 'cookie expired' });
  repos.logEvent('daily-read', { account: 'OTHER', friend: 'Stranger', conversationId: '0:1:300:400' });

  const allRes = await get('/api/read-records');
  assert.equal(allRes.ok, true);
  assert.equal(allRes.allTotal, 3);
  assert.equal(allRes.okCount, 2);
  assert.equal(allRes.failCount, 1);

  const failRes = await get('/api/read-records?result=failed');
  assert.equal(failRes.total, 1);
  assert.equal(failRes.items[0].error, 'cookie expired');

  const dailyRes = await get('/api/read-records?kind=daily&q=Hime');
  assert.equal(dailyRes.total, 1);
  assert.equal(dailyRes.items[0].kindLabel, '发送后已读');
  assert.equal(dailyRes.items[0].conversationId, '0:1:100:200');
});

test('data exposes unified nextSend across active slow-mail and schedule, and weekendRandomEnabled round-trips', async () => {
  const acc = repos.getAccount('A');
  const html = await (await fetch(url + '/')).text();
  assert.ok(html.includes('id="c_weekend_switch"'));

  const cfgSaved = await post('/api/config', {
    account: 'A',
    enabled: true,
    schedulePoints: ACCOUNT_A_POINTS,
    burstMinSec: 15,
    burstMaxSec: 45,
    burstDurationFloor: true,
    burstFallbackSec: 20,
    videoSource: 'pool',
    weekendRandomEnabled: true,
    banWords: [],
    pools: {},
  });
  assert.equal(cfgSaved.ok, true);
  assert.equal(cfgSaved.config.weekendRandomEnabled, true);

  const preview = await post('/api/preview', {
    account: 'A',
    enabled: true,
    schedulePoints: ACCOUNT_A_POINTS,
    burstMinSec: 15,
    burstMaxSec: 45,
    burstDurationFloor: true,
    burstFallbackSec: 20,
    weekendRandomEnabled: true,
    videoSource: 'pool',
    banWords: [],
  });
  assert.equal(preview.weekendRandomEnabled, true);
  assert.ok(Array.isArray(preview.weekendPoints) && preview.weekendPoints.length >= 2);
  assert.equal(preview.weekendPoints.reduce((n, p) => n + p.count, 0), 5);

  const futureMs = Date.now() + 95_000;
  repos.saveSlowMailState(acc.id, {
    id: 'slow-next-test',
    status: 'running',
    friend: 'Hime',
    friendUid: '100',
    startedAt: Date.now() - 10_000,
    endsAt: Date.now() + 3600_000,
    nextAt: futureMs,
    sent: 1,
    maxSends: 10,
    minGapSec: 60,
    maxGapSec: 120,
    bufferSec: 5,
    fallbackSec: 15,
    updatedAt: new Date().toISOString(),
  });
  try {
    const withSlow = await get('/api/data');
    assert.equal(withSlow.nextSend.source, 'slow');
    assert.equal(withSlow.nextSend.at, futureMs);
    assert.match(withSlow.nextTime, /^慢递 · /);
  } finally {
    repos.clearSlowMailState(acc.id);
  }

  const withSchedule = await get('/api/data');
  assert.ok(withSchedule.nextSend);
  assert.ok(['schedule', 'weekend', 'done', 'none'].includes(withSchedule.nextSend.source));
});

test('today plan API pre-generates, re-rolls keeping manual edits, and locks customized time points', async () => {
  const html = await (await fetch(url + '/')).text();
  assert.ok(html.includes('id="previewBox"'));
  const jsMatch = /src="(\/assets\/index-[^"]+\.js)"/.exec(html);
  assert.ok(jsMatch);
  const bundle = await (await fetch(url + jsMatch[1])).text();
  assert.ok(bundle.includes('/api/today/plan'));

  const cfgSaved = await post('/api/config', {
    account: 'A',
    enabled: true,
    generateToday: true,
    schedulePoints: [
      { mode: 'fixed', time: '09:00', count: 2 },
      { mode: 'random', from: '14:00', to: '17:00', count: 3 },
    ],
    burstMinSec: 15,
    burstMaxSec: 45,
    burstDurationFloor: true,
    burstFallbackSec: 20,
    weekendRandomEnabled: false,
    videoSource: 'pool',
    banWords: [],
    pools: {},
  });
  const enabledFriendsCount = (await get('/api/friends')).friends.filter((f) => f.enabled).length || 1;
  assert.equal(cfgSaved.ok, true);
  assert.ok(cfgSaved.todayPlan && cfgSaved.todayPlan.points.length === 2 * enabledFriendsCount);

  const loaded = await get('/api/today/plan?account=A');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.points.length, 2 * enabledFriendsCount);
  const randPt = loaded.points.find((p) => p.mode === 'random');
  assert.ok(randPt && randPt.startAt > 0);
  assert.equal(randPt.items.length, 3);

  // User adjusts the random range point to 15:25 and adds a temporary point
  const adjusted = await post('/api/today/plan', {
    action: 'save',
    account: 'A',
    points: [
      loaded.points[0],
      { ...randPt, timeHm: '15:25', startAt: undefined, manual: true, count: 2 },
      { id: 'temp_dash_1', mode: 'fixed', origin: 'temp', timeHm: '20:10', count: 1, manual: true },
    ],
  });
  assert.equal(adjusted.ok, true);
  assert.equal(adjusted.customized, true);
  assert.equal(adjusted.points.length, 3);
  assert.equal(adjusted.points[1].timeHm, '15:25');
  assert.equal(adjusted.points[1].manual, true);
  assert.equal(adjusted.points[2].timeHm, '20:10');

  // Reroll keeps manual edits intact when includeManual is false
  const rerolled = await post('/api/today/plan', {
    action: 'reroll',
    account: 'A',
    points: adjusted.points,
    persist: false,
  });
  assert.equal(rerolled.ok, true);
  assert.equal(rerolled.changed, 0);
  assert.equal(rerolled.points[1].timeHm, '15:25');

  // Home data timeline reflects the customized times
  const data = await get('/api/data');
  assert.ok(data.todayTimeline.some((t) => t.timeHm === '15:25' && t.manual === true));
  assert.ok(data.todayTimeline.some((t) => t.timeHm === '20:10'));
});

test('spread random interval saves 6 distinct points via /api/config and /api/today/plan', async () => {
  const html = await (await fetch(url + '/')).text();
  assert.ok(html.includes('id="cfgDirtyBar"'));
  assert.ok(html.includes('id="ai_save"'));
  assert.ok(html.includes('id="db_clear_url"'));

  const cfgSaved = await post('/api/config', {
    account: 'A',
    enabled: true,
    generateToday: true,
    schedulePoints: [
      { mode: 'random', from: '09:00', to: '12:00', count: 6, spread: true },
    ],
    burstMinSec: 15,
    burstMaxSec: 45,
    burstDurationFloor: true,
    burstFallbackSec: 20,
    weekendRandomEnabled: false,
    videoSource: 'pool',
    banWords: [],
    pools: {},
  });
  const enabledFriendsCount = (await get('/api/friends')).friends.filter((f) => f.enabled).length || 1;
  assert.equal(cfgSaved.ok, true);
  assert.ok(cfgSaved.todayPlan && cfgSaved.todayPlan.points.length === 6 * enabledFriendsCount);
  const groupId = cfgSaved.todayPlan.points[0].groupId;
  assert.ok(groupId);
  const groupPoints = cfgSaved.todayPlan.points.filter((p) => p.groupId === groupId);
  assert.equal(groupPoints.length, 6);
  assert.equal(cfgSaved.todayPlan.points.every((p) => p.spread && p.count === 1), true);

  const rerolled = await post('/api/today/plan', {
    action: 'reroll',
    account: 'A',
    points: cfgSaved.todayPlan.points,
    groupId,
    includeManual: true,
    persist: true,
  });
  assert.equal(rerolled.ok, true);
  assert.equal(rerolled.changed, 6);
  assert.equal(rerolled.points.length, 6 * enabledFriendsCount);
  assert.equal(rerolled.points.every((p) => p.spread), true);

  const cleared = await post('/api/today/plan', { action: 'save', account: 'A', points: [] });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.points.length, 0);
});

test('database API preserves saved url when toggling ssl and supports clearUrl + driver port reset', async () => {
  const savedUrl = await post('/api/database', {
    driver: 'postgres',
    url: 'postgres://u:secret@127.0.0.1:5432/df',
    ssl: false,
  });
  assert.equal(savedUrl.ok, true);
  assert.equal(savedUrl.config.hasUrl, true);
  assert.match(savedUrl.config.urlMasked, /u:\*\*\*@127\.0\.0\.1:5432\/df/);

  const sslToggled = await post('/api/database', {
    driver: 'postgres',
    host: '127.0.0.1',
    database: '',
    user: '',
    ssl: true,
    url: '',
  });
  assert.equal(sslToggled.ok, true);
  assert.equal(sslToggled.config.hasUrl, true);
  assert.equal(sslToggled.config.ssl, true);

  const clearedUrl = await post('/api/database', {
    driver: 'mysql',
    host: '127.0.0.1',
    database: 'df',
    user: 'root',
    clearUrl: true,
    url: '',
  });
  assert.equal(clearedUrl.ok, true);
  assert.equal(clearedUrl.config.hasUrl, false);
  assert.equal(clearedUrl.config.port, 3306);

  const back = await post('/api/database', { driver: 'sqlite', sqliteFile: process.env.DB_FILE });
  assert.equal(back.ok, true);
});

test('PATCH /api/friends toggles or creates synced friend by userid in one step', async () => {
  const resOn = await (await fetch(url + '/api/friends', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userid: '99887766', name: '互关测试友', enabled: true }),
  })).json();
  assert.equal(resOn.ok, true);
  const added = resOn.friends.find((f) => String(f.userid) === '99887766');
  assert.ok(added);
  assert.equal(added.name, '互关测试友');
  assert.equal(added.enabled, 1);

  const resOff = await (await fetch(url + '/api/friends', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userid: '99887766', name: '互关测试友', enabled: false }),
  })).json();
  assert.equal(resOff.ok, true);
  const disabled = resOff.friends.find((f) => String(f.userid) === '99887766');
  assert.ok(disabled);
  assert.equal(disabled.enabled, 0);
});

test('every account can be deleted: panel falls back to a recoverable empty state', async () => {
  const remaining = repos.listAccounts().map((a) => a.label);
  assert.ok(remaining.length >= 1);
  for (const label of remaining) {
    const res = await fetch(url + '/api/accounts', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    assert.equal(res.status, 200, `delete ${label}`);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.deleted, label);
  }
  assert.equal(repos.listAccounts().length, 0);
  assert.equal(repos.getSetting('activeAccount', null), null);

  // Bootstrap endpoints keep answering while account-scoped endpoints answer 409 (not 500).
  const accounts = await get('/api/accounts');
  assert.deepEqual(accounts.accounts, []);
  assert.equal(accounts.active, null);
  assert.equal(accounts.noAccount, true);

  const status = await get('/api/status');
  assert.equal(status.account, null);
  assert.equal(status.enabled, false);
  assert.equal(status.noAccount, true);

  const dataRes = await fetch(url + '/api/data');
  assert.equal(dataRes.status, 409);
  const dataJson = await dataRes.json();
  assert.equal(dataJson.code, 'no-account');
  assert.match(dataJson.error, /还没有账户/);
  assert.equal((await fetch(url + '/api/config')).status, 409);

  // The first account added again adopts the empty panel without any manual switch.
  const added = await post('/api/accounts/add', { name: '恢复账户' });
  assert.equal(added.ok, true);
  assert.equal(repos.getSetting('activeAccount'), '恢复账户');

  const recovered = await get('/api/data');
  assert.equal(recovered.account, '恢复账户');
  const accountsAgain = await get('/api/accounts');
  assert.equal(accountsAgain.active, '恢复账户');
  assert.equal(accountsAgain.noAccount, false);
});

test('config read/save stay within a small number of database round trips', async () => {
  // Remote MySQL charges one network round trip per statement; batching must keep this bounded.
  const realOpen = db.open;
  let count = 0;
  db.open = () => new Proxy(realOpen(), {
    get(target, prop) {
      if (prop === 'prepare') {
        return (...args) => { count += 1; return target.prepare(...args); };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  try {
    count = 0;
    const cfg = await get('/api/config');
    const getCount = count;

    count = 0;
    const saved = await post('/api/config', { account: cfg.account });
    const saveCount = count;

    assert.equal(saved.ok, true);
    assert.ok(getCount <= 9, `config GET used ${getCount} statements (expected <= 9)`);
    assert.ok(saveCount <= 18, `config POST used ${saveCount} statements (expected <= 18)`);
  } finally {
    db.open = realOpen;
  }
});

test('changing sqliteFile under the same driver flags restartRequired and restoring clears it', async () => {
  const otherDb = path.join(tmp, 'other.db');
  const changed = await post('/api/database', { driver: 'sqlite', sqliteFile: otherDb });
  assert.equal(changed.ok, true);
  assert.equal(changed.restartRequired, true);
  const status = await get('/api/database');
  assert.equal(status.restartRequired, true);

  const restored = await post('/api/database', { driver: 'sqlite', sqliteFile: process.env.DB_FILE });
  assert.equal(restored.ok, true);
  assert.equal(restored.restartRequired, false);
});

test('POST endpoints return 400 on invalid JSON and 413 on oversized bodies', async () => {
  const badRes = await fetch(url + '/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{invalid-json',
  });
  assert.equal(badRes.status, 400);
  const badJson = await badRes.json();
  assert.equal(badJson.ok, false);
  assert.match(badJson.error, /请求格式不正确/);

  const hugeRes = await fetch(url + '/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pad: 'a'.repeat(1024 * 1024 + 64) }),
  });
  assert.equal(hugeRes.status, 413);
  const hugeJson = await hugeRes.json();
  assert.equal(hugeJson.ok, false);
  assert.match(hugeJson.error, /请求内容过大/);

  // A streaming request has no Content-Length and reaches the in-loop size check.
  const streamed = await fetch(url + '/api/config', {
    method: 'POST',
    duplex: 'half',
    headers: { 'Content-Type': 'application/json' },
    body: require('node:stream').Readable.from([Buffer.alloc(1024 * 1024), Buffer.alloc(64)]),
  });
  assert.equal(streamed.status, 413);
  assert.match((await streamed.json()).error, /请求内容过大/);
  assert.equal((await get('/api/config')).account, repos.getSetting('activeAccount'));
});

test('runSendJob sends sequentially to every enabled friend and handles partial or fatal failures', async () => {
  const { runSendJob } = require('../src/dashboard');
  const acc = repos.getAccount(repos.getSetting('activeAccount')) || repos.listAccounts()[0];
  for (const f of repos.listFriends(acc.id)) repos.removeFriend(acc.id, f.id);
  repos.upsertFriendByUid(acc.id, '好友甲', '10001');
  repos.upsertFriendByUid(acc.id, '好友乙', '10002');
  repos.addFriend(acc.id, '停用好友');
  const off = repos.getFriendByName(acc.id, '停用好友');
  repos.setFriendEnabled(acc.id, off.id, false);

  // 1. All enabled friends receive one send in order, with gap callback called between them.
  const calls = [];
  let gaps = 0;
  const allOk = await runSendJob({
    accountLabel: acc.label,
    gapMsFn: () => { gaps += 1; return 0; },
    sendOneFn: async (perCfg) => {
      calls.push({ friends: perCfg.friends, uid: perCfg.friendUserId, naturalShare: perCfg.naturalShare });
      return { ok: true, toast: 'API', title: `v-${calls.length}` };
    },
  });
  assert.equal(allOk.status, 'done');
  assert.equal(allOk.total, 2);
  assert.equal(allOk.sentCount, 2);
  assert.equal(allOk.failedCount, 0);
  assert.equal(gaps, 1);
  assert.deepEqual(calls, [
    { friends: ['好友甲'], uid: '10001', naturalShare: false },
    { friends: ['好友乙'], uid: '10002', naturalShare: false },
  ]);
  assert.equal(allOk.result.target.name, '好友甲、好友乙');

  // 2. Single-friend error continues to remaining enabled friends.
  let idx = 0;
  const partial = await runSendJob({
    accountLabel: acc.label,
    gapMsFn: () => 0,
    sendOneFn: async (perCfg) => {
      idx += 1;
      if (idx === 1) return { ok: false, error: '目标拒绝', code: 'friend' };
      return { ok: true, toast: 'API', title: `ok-${perCfg.friend}` };
    },
  });
  assert.equal(partial.status, 'done');
  assert.equal(partial.result.partial, true);
  assert.equal(partial.sentCount, 1);
  assert.equal(partial.failedCount, 1);
  assert.equal(partial.result.target.name, '好友乙');
  assert.match(partial.result.error, /好友甲：目标拒绝/);

  // 3. Fatal session error stops immediately without calling remaining friends.
  let fatalCalls = 0;
  const fatal = await runSendJob({
    accountLabel: acc.label,
    gapMsFn: () => 0,
    sendOneFn: async () => {
      fatalCalls += 1;
      return { ok: false, error: '会话过期', code: 'session' };
    },
  });
  assert.equal(fatalCalls, 1);
  assert.equal(fatal.status, 'failed');
  assert.equal(fatal.sentCount, 0);
  assert.equal(fatal.failedCount, 2);
});
