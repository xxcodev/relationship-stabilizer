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
