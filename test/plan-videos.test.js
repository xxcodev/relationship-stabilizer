// Unit & integration tests for today's planned video pre-selection, swap, friend assignment, and scheduler consumption.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-planvid-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');

const db = require('../src/db');
const repos = require('../src/repos');
const burst = require('../src/burst');
const planVideos = require('../src/plan-videos');
const apiSession = require('../src/api-session');
const apiSender = require('../src/api-sender');
const scheduler = require('../src/scheduler');
const { POOLS } = require('../src/pools');
const { startServer } = require('../src/dashboard');

let acc;
let server;
let url;

function makeCandidate(n, bucket = '数码') {
  const labels = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  return {
    awemeId: String(7500000 + n),
    title: `测试精选视频第${labels[n % labels.length]}${n}期`,
    author: `作者${n}`,
    bucket,
    source: 'pool',
    likes: 1000 + n,
    comments: 50 + n,
    favorites: 20,
    shares: 10,
    durationMs: 25000,
    createTime: Math.floor(Date.now() / 1000) - 3600,
    width: 1080,
    height: 1920,
    coverUrlList: [`https://p3-sign.douyinpic.com/img/${n}.jpeg`],
    coverUri: `uri-${n}`,
    thumbUrlList: [`https://p3-sign.douyinpic.com/thumb/${n}.jpeg`],
    thumbUri: `turi-${n}`,
    uid: `u-${n}`,
  };
}

test.before(async () => {
  repos.seedPools(POOLS);
  acc = repos.upsertAccount({ label: 'A', profileDir: path.join(tmp, 'pa'), port: 9334, friend: '俺滴钱啊', enabled: true });
  repos.seedAccountDefaults(acc.id);
  repos.upsertFriendByUid(acc.id, '俺滴钱啊', '3068071980827148');
  repos.upsertFriendByUid(acc.id, 'Hime', '8821045120317640');
  repos.setSetting('activeAccount', 'A');
  const started = await startServer({ host: '127.0.0.1', port: 0 });
  server = started.server;
  url = started.url;
});

test.after(() => {
  if (server) server.close();
  planVideos.clearCache();
  try { db.close(); } catch (e) {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('isAllowedCoverUrl strictly allows only HTTPS Douyin CDN image hosts', () => {
  assert.equal(planVideos.isAllowedCoverUrl('https://p3-sign.douyinpic.com/tos-cn-i-0813/abc.jpeg'), true);
  assert.equal(planVideos.isAllowedCoverUrl('https://p1.byteimg.com/img/cover.webp'), true);
  assert.equal(planVideos.isAllowedCoverUrl('http://p3-sign.douyinpic.com/insecure.jpeg'), false);
  assert.equal(planVideos.isAllowedCoverUrl('https://127.0.0.1/secret'), false);
  assert.equal(planVideos.isAllowedCoverUrl('https://douyinpic.com.evil.com/x.png'), false);
  assert.equal(planVideos.isAllowedCoverUrl('https://user:pass@p3.douyinpic.com/x.png'), false);
  assert.equal(planVideos.isAllowedCoverUrl('https://p3.douyinpic.com:8443/x.png'), false);
  assert.equal(planVideos.isAllowedCoverUrl(''), false);
});

test('prepareVideos, swapSlotVideo, and updateSlot reuse candidate cache and honor locks and friend filters', async () => {
  planVideos.clearCache(acc.label);
  const cfg = scheduler.runtimeConfig(acc.label);
  cfg.pools = [{ name: '数码', enabled: true }];
  const day = '2026-12-01';
  const plan = burst.normalizeConfig({
    points: [
      { time: '12:00', count: 2 },
      { time: '20:00', count: 1 },
    ],
    minSec: 15,
    maxSec: 45,
  });
  let state = burst.freshState({ day, burst: plan, nowMs: Date.parse('2026-12-01T01:00:00Z') });

  let fetchCount = 0;
  const fakeFetch = async () => {
    fetchCount += 1;
    return {
      scopeKey: 'pool:数码',
      items: [1, 2, 3, 4, 5, 6].map((n) => makeCandidate(n)),
    };
  };

  // 1. Prepare fills all 3 slots in a single fetch and caches the remaining 3 candidates.
  const prepared = await planVideos.prepareVideos(acc, state, { cfg, fetchCandidatesFn: fakeFetch });
  assert.equal(fetchCount, 1);
  assert.equal(prepared.changed, 3);
  assert.equal(planVideos.countCache(acc.label, state), 3);

  const p0 = state.points[0];
  const p1 = state.points[1];
  assert.equal(p0.plannedVideos.length, 2);
  assert.equal(p1.plannedVideos.length, 1);
  // Both enabled friends are assigned in round-robin balance.
  const assignedFriends = [p0.plannedVideos[0].friend, p0.plannedVideos[1].friend].sort();
  assert.deepEqual(assignedFriends, ['Hime', '俺滴钱啊']);

  // 2. Swapping a slot pops directly from cache (0 extra fetch!) and rejects the old ID.
  const oldId = p0.plannedVideos[0].awemeId;
  const swapped = await planVideos.swapSlotVideo(acc, state, {
    cfg,
    pointId: p0.id,
    slot: 0,
    fetchCandidatesFn: fakeFetch,
  });
  assert.equal(fetchCount, 1);
  assert.equal(swapped.fromCache, true);
  assert.notEqual(swapped.entry.awemeId, oldId);
  assert.ok(state.rejectedVideoIds.includes(oldId));

  // 3. Locking slot 0 protects it during replaceUnlocked, and friendFilter restricts replacement.
  planVideos.updateSlot(acc, state, { pointId: p0.id, slot: 0, friend: 'Hime', locked: true });
  planVideos.updateSlot(acc, state, { pointId: p0.id, slot: 1, friend: '俺滴钱啊', locked: false });
  const lockedId = p0.plannedVideos[0].awemeId;
  const otherId = p0.plannedVideos[1].awemeId;

  const replaced = await planVideos.prepareVideos(acc, state, {
    cfg,
    replaceUnlocked: true,
    friendFilter: '俺滴钱啊',
    fetchCandidatesFn: fakeFetch,
  });
  assert.ok(replaced.changed >= 1);
  assert.equal(p0.plannedVideos[0].awemeId, lockedId);
  assert.notEqual(p0.plannedVideos[1].awemeId, otherId);

  // 4. Clearing a slot removes awemeId while preserving explicit friend assignment.
  planVideos.updateSlot(acc, state, { pointId: p0.id, slot: 1, clear: true });
  assert.equal(p0.plannedVideos[1].awemeId, '');
  assert.equal(p0.plannedVideos[1].friend, '俺滴钱啊');

  // 5. Adjusting point time via applyCustomTodayPlan preserves plannedVideos.
  const adjusted = burst.applyCustomTodayPlan(
    state,
    state.points.map((pt, i) => ({ id: pt.id, time: i === 0 ? '13:15' : '20:30', count: pt.count, origin: 'fixed' })),
    { day, burst: plan, nowMs: Date.parse('2026-12-01T01:05:00Z') }
  );
  assert.equal(adjusted.points[0].plannedVideos[0].awemeId, lockedId);
});

test('scheduler sends preselectedVideo directly to preselectedFriend without hitting search API', async () => {
  apiSession.save({
    account: acc.label,
    createdAt: new Date().toISOString(),
    cookies: [{ name: 'sessionid', value: 'ok', domain: '.douyin.com' }],
    template: { url: 'https://imapi.douyin.com/v1/message/send', bodyB64: Buffer.from('x').toString('base64') },
    friends: [{ name: 'Hime', uid: '8821045120317640', conversationId: '0:1:1:2', conversationShortId: '99' }],
  }, acc.label);

  const origSendVideo = apiSender.sendVideo;
  const origSearch = apiSender.collectSearchCandidates;
  const sentCalls = [];
  let searchCalls = 0;
  apiSender.collectSearchCandidates = async () => { searchCalls += 1; throw new Error('should not search'); };
  apiSender.sendVideo = async (_session, video, opts) => {
    sentCalls.push({ awemeId: video.awemeId, title: video.title, friend: opts.friend, toUserId: opts.toUserId });
    return { ok: true, serverMessageId: 'srv-123', conversationId: '0:1:1:2', conversationShortId: '99' };
  };

  try {
    const cfg = scheduler.runtimeConfig(acc.label);
    const chosen = makeCandidate(88, '音乐现场');
    const res = await scheduler.sendOne(cfg, {
      preselectedVideo: chosen,
      preselectedFriend: { name: 'Hime', userid: '8821045120317640' },
    });
    assert.equal(res.ok, true);
    assert.equal(res.preselected, true);
    assert.equal(res.awemeId, chosen.awemeId);
    assert.equal(res.friend, 'Hime');
    assert.equal(searchCalls, 0);
    assert.deepEqual(sentCalls, [{
      awemeId: chosen.awemeId,
      title: chosen.title,
      friend: 'Hime',
      toUserId: '8821045120317640',
    }]);
  } finally {
    apiSender.sendVideo = origSendVideo;
    apiSender.collectSearchCandidates = origSearch;
  }
});

test('HTTP /api/today/videos endpoints and /api/video-cover allowlist work end-to-end', async () => {
  const getRes = await fetch(url + '/api/today/videos');
  assert.equal(getRes.status, 200);
  const view = await getRes.json();
  assert.equal(view.ok, true);
  assert.ok(Array.isArray(view.points) && view.points.length >= 1);
  assert.equal(view.friends.length, 2);

  const firstPoint = view.points[0];
  const patchRes = await fetch(url + '/api/today/videos', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pointId: firstPoint.id, slot: 0, friend: 'Hime' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.points[0].slots[0].friend, 'Hime');

  const badCover = await fetch(url + '/api/video-cover?url=' + encodeURIComponent('http://127.0.0.1:9400/api/status'));
  assert.equal(badCover.status, 400);
});

test('ensureAutoPrepare fills unpicked swimlane slots automatically while respecting manualCleared', async () => {
  planVideos.clearCache(acc.label);
  planVideos.resetAutoPrepareState(acc.label);
  const day = '2026-12-03';
  const cfg = scheduler.runtimeConfig(acc.label);
  cfg.pools = [{ name: '数码', enabled: true }];
  const friends = [
    { name: '俺滴钱啊', userid: '3068071980827148' },
    { name: 'Hime', userid: '8821045120317640' },
  ];
  const plan = burst.normalizeConfig({
    points: [{ mode: 'fixed', time: '12:00', count: 2 }],
    minSec: 15,
    maxSec: 45,
  });
  const state = burst.freshState({ day, burst: plan, nowMs: Date.parse('2026-12-03T01:00:00Z'), friends });
  assert.equal(state.points.length, 2);
  // Mark one slot manually cleared on the first lane
  planVideos.updateSlot(acc, state, { pointId: state.points[0].id, slot: 1, clear: true });
  repos.saveBurstState(acc.id, state);

  const fakeFetch = async () => ({
    scopeKey: 'pool:数码',
    items: [21, 22, 23, 24, 25].map((n) => makeCandidate(n)),
  });

  const job = planVideos.ensureAutoPrepare(acc, {
    force: true,
    reason: 'test-auto',
    ensureStateFn: () => repos.getBurstState(acc.id),
    cfgFn: () => cfg,
    fetchCandidatesFn: fakeFetch,
  });
  assert.equal(job.started, true);
  await planVideos.waitAutoPrepare(acc.label);

  const after = repos.getBurstState(acc.id);
  const view = planVideos.buildQueueView(acc, after);
  assert.equal(view.autoPreparing, false);
  // 2 friends × 2 slots = 4 total slots; 1 was manually cleared, so 3 were auto-filled and 1 stayed empty & manualCleared.
  assert.equal(view.summary.pendingTotal, 4);
  assert.equal(view.summary.prepared, 3);
  assert.equal(view.points[0].slots[0].friend, view.points[0].friend);
  assert.equal(view.points[0].slots[1].manualCleared, true);
  assert.equal(view.points[0].slots[1].video, null);
  assert.equal(view.points[1].slots[0].friend, view.points[1].friend);
  assert.ok(view.points[1].slots[0].video && view.points[1].slots[1].video);
});

test('automatic picks rotate through enabled pools before reusing each cache, including across batches', async () => {
  planVideos.clearCache(acc.label);
  const cfg = scheduler.runtimeConfig(acc.label);
  const names = ['旅行', '数码', '萌宠'];
  cfg.pools = [...names.map((name) => ({ name, enabled: true })), { name: '音乐', enabled: false }];
  const state = { day: '2026-12-04', points: [{ id: 'am', count: 2 }, { id: 'pm', count: 4 }] };
  const calls = [];
  const fetchCandidatesFn = async (_, __, { poolName }) => {
    calls.push(poolName);
    return { items: Array.from({ length: 5 }, (_, i) => makeCandidate(100 * calls.length + i, poolName)) };
  };
  const options = { cfg, fetchCandidatesFn };
  await planVideos.prepareVideos(acc, state, { ...options, pointId: 'am' });
  await planVideos.prepareVideos(acc, state, options);
  const videos = state.points.flatMap((p) => p.plannedVideos);
  assert.deepEqual(new Set(calls), new Set(names));
  assert.equal(calls.length, 3);
  assert.deepEqual(videos.map((v) => v.bucket), [...calls, ...calls]);
  assert.equal(new Set(videos.map((v) => v.awemeId)).size, 6);

  const swap = (poolName) => planVideos.swapSlotVideo(acc, state, { ...options, pointId: 'am', slot: 0, poolName });
  assert.notEqual((await swap()).entry.bucket, calls[0]);
  assert.equal((await swap('数码')).entry.bucket, '数码');
  cfg.pools = [{ name: '音乐', enabled: true }];
  assert.equal((await swap()).entry.bucket, '音乐');
  cfg.videoSource = 'recommend';
  assert.equal((await swap()).entry.bucket, '默认推荐');
});

test('an exhausted category yields to another pool without repeating requests or bypassing explicit picks', async () => {
  planVideos.clearCache(acc.label);
  const cfg = scheduler.runtimeConfig(acc.label);
  cfg.pools = ['旅行', '萌宠'].map((name) => ({ name, enabled: true }));
  const state = { day: '2026-12-04', points: [{ id: 'a', count: 3, plannedVideos: [planVideos.toPlannedVideo(makeCandidate(900, '旅行'), { slot: 0 })] }] };
  const calls = [];
  const fetchCandidatesFn = async (_, __, { poolName }) => {
    calls.push(poolName);
    return { items: (poolName === '萌宠' ? [900] : [901, 902]).map((id) => makeCandidate(id, poolName)) };
  };
  const result = await planVideos.prepareVideos(acc, state, { cfg, fetchCandidatesFn });
  assert.equal(result.changed, 2);
  assert.deepEqual(calls, ['萌宠', '旅行']);
  await assert.rejects(planVideos.swapSlotVideo(acc, state, {
    cfg, fetchCandidatesFn, pointId: 'a', slot: 0, poolName: '萌宠',
  }), /萌宠/);
});

test('pool search labels each clip with its own category, including ACG, and reuses one result set per pool', async (t) => {
  planVideos.clearCache(acc.label);
  const cfg = scheduler.runtimeConfig(acc.label);
  cfg.pools = [
    { name: '二次元', keyword: '@acg', enabled: true },
    { name: '城市', keyword: '城市漫步', enabled: true },
    { name: '山野', keyword: '森林徒步', enabled: true },
  ];
  const state = { day: '2026-12-04', points: [{ id: 'all', count: 9 }] };
  t.mock.method(apiSession, 'load', () => ({
    searchUrl: 'https://example.invalid/search', cookies: [{}], template: { bodyB64: 'eA==' },
  }));
  const searches = [];
  t.mock.method(apiSender, 'collectSearchCandidates', async (_, { keyword }) => {
    searches.push(keyword);
    return { candidates: [1, 2, 3].map((n) => makeCandidate(1000 + searches.length * 10 + n, '')) };
  });
  const result = await planVideos.prepareVideos(acc, state, { cfg });
  assert.deepEqual(result.errors, []);
  assert.equal(result.changed, 9);
  assert.equal(result.fromCacheCount, 6);
  assert.deepEqual(searches.sort(), ['二次元', '城市漫步', '森林徒步'].sort());
  const buckets = state.points[0].plannedVideos.map((v) => v.bucket);
  assert.deepEqual(new Set(buckets.slice(0, 3)), new Set(cfg.pools.map((p) => p.name)));
  assert.deepEqual(buckets.slice(3), buckets.slice(0, 6));
});
