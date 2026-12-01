/**
 * @file Pre-selection & swap engine for today's scheduled videos.
 *
 * Stores planned videos directly inside each account's `burstState` (`point.plannedVideos` and
 * `state.rejectedVideoIds`) so SQLite / PostgreSQL / MySQL need zero schema changes, while keeping
 * an in-memory per-account candidate cache to make "换一条" instant with minimal Douyin API traffic.
 */
const repos = require('./repos');
const apiSession = require('./api-session');
const apiSender = require('./api-sender');
const videoPicker = require('./video-picker');
const friendPicker = require('./friend-picker');

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_REJECTED_IDS = 300;
const ALLOWED_COVER_SUFFIXES = [
  '.douyinpic.com',
  '.byteimg.com',
  '.douyincdn.com',
  '.snssdk.com',
  '.amemv.com',
];

// Key: `${accountLabel}::${scopeKey}` -> { fetchedAt, items: [...] }
const candidateCache = new Map();

function isAllowedCoverUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_COVER_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
  } catch (e) {
    return false;
  }
}

function clearCache(accountLabel = null) {
  if (!accountLabel) {
    candidateCache.clear();
    return;
  }
  const prefix = `${accountLabel}::`;
  for (const key of candidateCache.keys()) {
    if (key.startsWith(prefix)) candidateCache.delete(key);
  }
}

function pruneExpiredCache(nowMs = Date.now()) {
  for (const [key, entry] of candidateCache.entries()) {
    if (!entry || nowMs - entry.fetchedAt > CACHE_TTL_MS || !entry.items.length) {
      candidateCache.delete(key);
    }
  }
}

function collectUsedIds(state, extraExcluded = []) {
  const used = new Set();
  for (const id of Array.isArray(state && state.rejectedVideoIds) ? state.rejectedVideoIds : []) {
    if (id) used.add(String(id));
  }
  for (const id of extraExcluded) {
    if (id) used.add(String(id));
  }
  for (const p of Array.isArray(state && state.points) ? state.points : []) {
    for (const v of Array.isArray(p && p.plannedVideos) ? p.plannedVideos : []) {
      if (v && v.awemeId) used.add(String(v.awemeId));
    }
  }
  return used;
}

function countCache(accountLabel, state = null) {
  pruneExpiredCache();
  const prefix = `${accountLabel}::`;
  const used = state ? collectUsedIds(state) : new Set();
  const unique = new Set();
  for (const [key, entry] of candidateCache.entries()) {
    if (!key.startsWith(prefix)) continue;
    for (const item of entry.items) {
      if (item && item.awemeId && !used.has(String(item.awemeId))) unique.add(String(item.awemeId));
    }
  }
  return unique.size;
}

function addRejected(state, awemeId) {
  const id = String(awemeId || '').trim();
  if (!id) return;
  if (!Array.isArray(state.rejectedVideoIds)) state.rejectedVideoIds = [];
  if (!state.rejectedVideoIds.includes(id)) state.rejectedVideoIds.push(id);
  if (state.rejectedVideoIds.length > MAX_REJECTED_IDS) {
    state.rejectedVideoIds = state.rejectedVideoIds.slice(-MAX_REJECTED_IDS);
  }
}

function toPlannedVideo(video, { slot, friend = 'auto', friendUid = '', locked = false, status = 'pending' } = {}) {
  const awemeId = String((video && video.awemeId) || '').trim();
  const coverUrlList = Array.isArray(video && video.coverUrlList) ? video.coverUrlList.filter(Boolean).slice(0, 3) : [];
  const thumbUrlList = Array.isArray(video && video.thumbUrlList) ? video.thumbUrlList.filter(Boolean).slice(0, 3) : [];
  return {
    slot: Number(slot) || 0,
    status,
    awemeId,
    title: String((video && video.title) || '').slice(0, 140),
    author: String((video && video.author) || '').slice(0, 60),
    bucket: String((video && video.bucket) || ''),
    source: String((video && video.source) || 'pool'),
    likes: Number((video && video.likes) || 0),
    comments: Number((video && video.comments) || 0),
    favorites: Number((video && video.favorites) || 0),
    shares: Number((video && video.shares) || 0),
    durationMs: Number((video && video.durationMs) || 0),
    createTime: Number((video && video.createTime) || 0),
    width: Number((video && video.width) || 1080),
    height: Number((video && video.height) || 1920),
    coverUrlList,
    coverUri: String((video && video.coverUri) || ''),
    thumbUrlList,
    thumbUri: String((video && video.thumbUri) || ''),
    uid: String((video && video.uid) || ''),
    url: awemeId ? `https://www.douyin.com/video/${awemeId}` : '',
    friend: friend || 'auto',
    friendUid: friend === 'auto' ? '' : String(friendUid || ''),
    locked: !!locked,
    pickedAt: (video && video.pickedAt) || new Date().toISOString(),
  };
}

function shortUid(uid) {
  const s = String(uid || '').trim();
  return s.length > 4 ? s.slice(-4) : s;
}

function clockHm(ms) {
  if (!(Number(ms) > 0)) return '';
  return new Date(ms).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function buildFriendCountMap(acc, state, day) {
  const counts = { ...(repos.friendSendCounts(acc.id, day) || {}) };
  for (const p of Array.isArray(state && state.points) ? state.points : []) {
    const sent = Math.max(0, Number(p && p.sent) || 0);
    for (const v of Array.isArray(p && p.plannedVideos) ? p.plannedVideos : []) {
      if (!v || Number(v.slot) < sent) continue;
      if (v.friend && v.friend !== 'auto') {
        counts[v.friend] = (counts[v.friend] || 0) + 1;
      }
    }
  }
  return counts;
}

function pickNextFriend(friendRows, counts, lastFriend = null) {
  if (!Array.isArray(friendRows) || !friendRows.length) return { name: 'auto', userid: '' };
  const chosen = friendPicker.chooseFriend(
    friendRows.map((f) => f.name),
    counts,
    Math.random,
    lastFriend
  );
  if (!chosen) return { name: 'auto', userid: '' };
  const row = friendRows.find((f) => f.name === chosen);
  return { name: chosen, userid: (row && row.userid) || '' };
}

function popFromCache(accountLabel, scopeKeys, usedIds, history) {
  pruneExpiredCache();
  const keysToCheck = Array.isArray(scopeKeys)
    ? scopeKeys.map((scopeKey) => `${accountLabel}::${scopeKey}`)
    : [...candidateCache.keys()].filter((k) => k.startsWith(`${accountLabel}::`));
  for (const key of keysToCheck) {
    const entry = candidateCache.get(key);
    if (!entry || !Array.isArray(entry.items)) continue;
    while (entry.items.length) {
      const item = entry.items.shift();
      if (!item || !item.awemeId) continue;
      const id = String(item.awemeId);
      if (usedIds.has(id)) continue;
      if (history && history.ids && history.ids.has(id)) continue;
      if (history && history.titles && history.titles.has(videoPicker.normalizeTitle(item.title))) continue;
      if (!entry.items.length) candidateCache.delete(key);
      return item;
    }
    candidateCache.delete(key);
  }
  return null;
}

async function defaultFetchCandidates(acc, cfg, { poolName = '' } = {}) {
  const session = apiSession.load(acc.label);
  const st = apiSession.status(session, null);
  if (!st.valid) {
    const err = new Error(`纯 API 会话不可用：${st.reason || '请先导入或刷新会话'}`);
    err.code = 'session';
    throw err;
  }

  const effectiveFilters = cfg.metricFilters || null;
  const wantRecommend = poolName === '默认推荐' || (!poolName && cfg.videoSource === 'recommend');
  const enabledPools = Array.isArray(cfg.pools) ? cfg.pools.filter((p) => p.enabled) : [];
  const allPools = Array.isArray(cfg.pools) ? cfg.pools : [];

  if (wantRecommend) {
    const { candidates } = await apiSender.collectFeedCandidates(session, {
      banWords: cfg.banWords || [],
      maxAgeDays: cfg.ageEnabled === false ? 0 : (cfg.recommendMaxAgeDays || 30),
      filters: effectiveFilters,
    });
    return {
      scopeKey: 'recommend',
      items: (candidates || []).map((c) => ({ ...c, bucket: '默认推荐', source: 'recommend' })),
    };
  }

  const targets = poolName
    ? allPools.filter((p) => p.name === poolName)
    : enabledPools.slice().sort(() => Math.random() - 0.5);

  if (poolName && !targets.length) {
    const err = new Error(`分类「${poolName}」不存在`);
    err.statusCode = 404;
    throw err;
  }

  if (!targets.length || !session.searchUrl) {
    if (session.feedUrl) {
      const { candidates } = await apiSender.collectFeedCandidates(session, {
        banWords: cfg.banWords || [],
        maxAgeDays: cfg.ageEnabled === false ? 0 : (cfg.recommendMaxAgeDays || 30),
        filters: effectiveFilters,
      });
      return {
        scopeKey: 'recommend',
        items: (candidates || []).map((c) => ({ ...c, bucket: '默认推荐（兜底）', source: 'recommend' })),
      };
    }
    throw new Error('当前会话缺少视频搜索或推荐流接口，请先刷新会话');
  }

  let lastErr = null;
  const maxTry = poolName ? 1 : Math.min(targets.length, 4);
  for (let i = 0; i < maxTry; i += 1) {
    const pool = targets[i];
    try {
      const { candidates } = await apiSender.collectSearchCandidates(session, {
        keyword: pool.keyword,
        banWords: cfg.banWords || [],
        maxAgeDays: cfg.ageEnabled === false ? 0 : (cfg.maxVideoAgeDays || 7),
        filters: effectiveFilters,
      });
      if (candidates && candidates.length) {
        return {
          scopeKey: `pool:${pool.name}`,
          items: candidates.map((c) => ({ ...c, bucket: pool.name, source: 'pool' })),
        };
      }
    } catch (e) {
      lastErr = e;
      if (e && e.code === 'session-login-required') throw e;
    }
  }

  if (!poolName && session.feedUrl) {
    const { candidates } = await apiSender.collectFeedCandidates(session, {
      banWords: cfg.banWords || [],
      maxAgeDays: cfg.ageEnabled === false ? 0 : (cfg.recommendMaxAgeDays || 30),
      filters: effectiveFilters,
    });
    if (candidates && candidates.length) {
      return {
        scopeKey: 'recommend',
        items: candidates.map((c) => ({ ...c, bucket: '默认推荐（兜底）', source: 'recommend' })),
      };
    }
  }

  throw lastErr || new Error('没有符合过滤条件的新视频候选');
}

async function acquireVideo(acc, cfg, state, { poolName = '', history, usedIds, fetchCandidatesFn = defaultFetchCandidates } = {}) {
  const scopeKeys = poolName
    ? (poolName === '默认推荐' ? ['recommend'] : [`pool:${poolName}`])
    : (cfg.videoSource === 'recommend' ? ['recommend'] : null);

  const cached = popFromCache(acc.label, scopeKeys, usedIds, history);
  if (cached) return { video: cached, fromCache: true };

  const fetched = await fetchCandidatesFn(acc, cfg, { poolName });
  const freshItems = Array.isArray(fetched && fetched.items) ? fetched.items : [];
  const filtered = videoPicker.filterHistory(freshItems, history).filter((item) => item && item.awemeId && !usedIds.has(String(item.awemeId)));
  if (!filtered.length) {
    throw new Error(poolName ? `分类「${poolName}」暂无更多未发新视频` : '暂无更多未发新视频，请稍后或放宽筛选条件');
  }
  const chosen = filtered[0];
  const rest = filtered.slice(1);
  if (rest.length) {
    const cacheKey = `${acc.label}::${(fetched && fetched.scopeKey) || (poolName ? `pool:${poolName}` : 'default')}`;
    candidateCache.set(cacheKey, { fetchedAt: Date.now(), items: rest });
  }
  return { video: chosen, fromCache: false };
}

function getSlotEntry(point, slot) {
  if (!point || !Array.isArray(point.plannedVideos)) return null;
  return point.plannedVideos.find((v) => v && Number(v.slot) === Number(slot)) || null;
}

function setSlotEntry(point, slot, entry) {
  if (!Array.isArray(point.plannedVideos)) point.plannedVideos = [];
  const idx = point.plannedVideos.findIndex((v) => v && Number(v.slot) === Number(slot));
  if (!entry) {
    if (idx >= 0) point.plannedVideos.splice(idx, 1);
    return;
  }
  if (idx >= 0) point.plannedVideos[idx] = entry;
  else point.plannedVideos.push(entry);
  point.plannedVideos.sort((a, b) => Number(a.slot) - Number(b.slot));
}

async function prepareVideos(acc, state, {
  cfg,
  pointId = null,
  poolName = '',
  replaceUnlocked = false,
  friendFilter = 'all',
  fetchCandidatesFn = defaultFetchCandidates,
} = {}) {
  const history = videoPicker.buildHistory(repos.listRecentSentVideos(acc.id, 30));
  const usedIds = collectUsedIds(state);
  const friendRows = Array.isArray(cfg.friendRows) && cfg.friendRows.length
    ? cfg.friendRows
    : repos.listFriends(acc.id).filter((f) => f.enabled).map((f) => ({ name: f.name, userid: f.userid || '' }));
  const counts = buildFriendCountMap(acc, state, state.day);
  let lastFriend = null;

  let changed = 0;
  let fromCacheCount = 0;
  const errors = [];

  for (const point of Array.isArray(state.points) ? state.points : []) {
    if (!point || point.status === 'done' || point.status === 'skipped' || point.status === 'aborted') continue;
    if (pointId && String(point.id) !== String(pointId)) continue;
    const sent = Math.max(0, Number(point.sent) || 0);
    const total = Math.max(1, Number(point.count) || 1);

    for (let slot = sent; slot < total; slot += 1) {
      const existing = getSlotEntry(point, slot);
      const currentFriend = (existing && existing.friend) || 'auto';
      if (replaceUnlocked) {
        if (existing && existing.locked) continue;
        if (friendFilter && friendFilter !== 'all' && currentFriend !== friendFilter) continue;
      } else if (existing && existing.awemeId) {
        continue;
      }

      if (existing && existing.awemeId) {
        addRejected(state, existing.awemeId);
        usedIds.add(String(existing.awemeId));
      }

      try {
        const picked = await acquireVideo(acc, cfg, state, {
          poolName,
          history,
          usedIds,
          fetchCandidatesFn,
        });
        usedIds.add(String(picked.video.awemeId));
        if (picked.fromCache) fromCacheCount += 1;

        let friend = currentFriend;
        let friendUid = (existing && existing.friendUid) || '';
        if (!friend || friend === 'auto') {
          const auto = pickNextFriend(friendRows, counts, lastFriend);
          friend = auto.name;
          friendUid = auto.userid;
          if (friend && friend !== 'auto') {
            counts[friend] = (counts[friend] || 0) + 1;
            lastFriend = friend;
          }
        }

        setSlotEntry(point, slot, toPlannedVideo(picked.video, {
          slot,
          friend,
          friendUid,
          locked: false,
          status: 'pending',
        }));
        changed += 1;
      } catch (e) {
        errors.push((e && e.message) || '选片失败');
        if (e && (e.code === 'session' || e.code === 'session-login-required')) break;
      }
    }
    if (errors.length && !changed) break;
  }

  state.updatedAt = new Date().toISOString();
  return { state, changed, fromCacheCount, errors };
}

async function swapSlotVideo(acc, state, {
  cfg,
  pointId,
  slot = 0,
  poolName = '',
  fetchCandidatesFn = defaultFetchCandidates,
} = {}) {
  const point = (state.points || []).find((p) => p && String(p.id) === String(pointId));
  if (!point) {
    const err = new Error('排班点位不存在');
    err.statusCode = 404;
    throw err;
  }
  const slotNum = Math.round(Number(slot));
  const sent = Math.max(0, Number(point.sent) || 0);
  const count = Math.max(1, Number(point.count) || 1);
  if (!Number.isInteger(slotNum) || slotNum < sent || slotNum >= count || point.status === 'done' || point.status === 'skipped') {
    const err = new Error('该条排班已发送或不可更换');
    err.statusCode = 409;
    throw err;
  }

  const existing = getSlotEntry(point, slotNum);
  const history = videoPicker.buildHistory(repos.listRecentSentVideos(acc.id, 30));
  const usedIds = collectUsedIds(state);
  if (existing && existing.awemeId) {
    addRejected(state, existing.awemeId);
    usedIds.add(String(existing.awemeId));
  }

  const picked = await acquireVideo(acc, cfg, state, {
    poolName,
    history,
    usedIds,
    fetchCandidatesFn,
  });

  let friend = (existing && existing.friend) || 'auto';
  let friendUid = (existing && existing.friendUid) || '';
  if (!friend || friend === 'auto') {
    const friendRows = Array.isArray(cfg.friendRows) && cfg.friendRows.length
      ? cfg.friendRows
      : repos.listFriends(acc.id).filter((f) => f.enabled).map((f) => ({ name: f.name, userid: f.userid || '' }));
    const counts = buildFriendCountMap(acc, state, state.day);
    const auto = pickNextFriend(friendRows, counts);
    friend = auto.name;
    friendUid = auto.userid;
  }

  const entry = toPlannedVideo(picked.video, {
    slot: slotNum,
    friend,
    friendUid,
    locked: false,
    status: 'pending',
  });
  setSlotEntry(point, slotNum, entry);
  state.updatedAt = new Date().toISOString();
  return { state, entry, fromCache: picked.fromCache };
}

function updateSlot(acc, state, {
  pointId,
  slot = 0,
  friend = undefined,
  locked = undefined,
  clear = false,
} = {}) {
  const point = (state.points || []).find((p) => p && String(p.id) === String(pointId));
  if (!point) {
    const err = new Error('排班点位不存在');
    err.statusCode = 404;
    throw err;
  }
  const slotNum = Math.round(Number(slot));
  const sent = Math.max(0, Number(point.sent) || 0);
  const count = Math.max(1, Number(point.count) || 1);
  if (!Number.isInteger(slotNum) || slotNum < sent || slotNum >= count || point.status === 'done' || point.status === 'skipped') {
    const err = new Error('该条排班已发送或不可编辑');
    err.statusCode = 409;
    throw err;
  }

  const existing = getSlotEntry(point, slotNum);
  if (clear) {
    if (existing && existing.friend && existing.friend !== 'auto') {
      setSlotEntry(point, slotNum, {
        slot: slotNum,
        status: 'pending',
        awemeId: '',
        friend: existing.friend,
        friendUid: existing.friendUid || '',
        locked: false,
      });
    } else {
      setSlotEntry(point, slotNum, null);
    }
    state.updatedAt = new Date().toISOString();
    return { state, entry: getSlotEntry(point, slotNum) };
  }

  let nextFriend = existing ? existing.friend || 'auto' : 'auto';
  let nextFriendUid = existing ? existing.friendUid || '' : '';
  if (friend !== undefined) {
    const raw = String(friend || '').trim();
    if (!raw || raw === 'auto') {
      nextFriend = 'auto';
      nextFriendUid = '';
    } else {
      const enabledFriends = repos.listFriends(acc.id).filter((f) => f.enabled);
      const hit = enabledFriends.find((f) => f.name === raw || (f.userid && String(f.userid) === raw));
      if (!hit) {
        const err = new Error(`好友「${raw}」未开启投递`);
        err.statusCode = 400;
        throw err;
      }
      nextFriend = hit.name;
      nextFriendUid = hit.userid || '';
    }
  }

  const nextLocked = locked !== undefined ? Boolean(locked) : Boolean(existing && existing.locked);
  const nextEntry = existing
    ? { ...existing, slot: slotNum, friend: nextFriend, friendUid: nextFriendUid, locked: nextLocked }
    : { slot: slotNum, status: 'pending', awemeId: '', friend: nextFriend, friendUid: nextFriendUid, locked: false };

  setSlotEntry(point, slotNum, nextEntry);
  state.updatedAt = new Date().toISOString();
  return { state, entry: nextEntry };
}

function getPlannedForExecution(point, slot) {
  const entry = getSlotEntry(point, slot);
  if (!entry) return { video: null, friend: null };
  const video = entry.awemeId ? entry : null;
  const friend = entry.friend && entry.friend !== 'auto'
    ? { name: entry.friend, userid: entry.friendUid || '' }
    : null;
  return { video, friend };
}

function markPlannedSlotSent(point, slot, sentInfo = {}) {
  const existing = getSlotEntry(point, slot);
  const entry = {
    ...(existing || { slot: Number(slot) || 0 }),
    slot: Number(slot) || 0,
    status: 'sent',
    locked: true,
    ...(sentInfo.awemeId ? { awemeId: String(sentInfo.awemeId), url: `https://www.douyin.com/video/${sentInfo.awemeId}` } : {}),
    ...(sentInfo.title ? { title: String(sentInfo.title) } : {}),
    ...(sentInfo.author ? { author: String(sentInfo.author) } : {}),
    ...(sentInfo.bucket ? { bucket: String(sentInfo.bucket) } : {}),
    ...(sentInfo.friend ? { friend: String(sentInfo.friend) } : {}),
    ...(sentInfo.likes != null ? { likes: Number(sentInfo.likes) || 0 } : {}),
  };
  setSlotEntry(point, slot, entry);
  return entry;
}

function buildQueueView(acc, state, { friends = null, pools = null } = {}) {
  const friendList = (friends || repos.listFriends(acc.id).filter((f) => f.enabled)).map((f) => ({
    name: f.name,
    userid: f.userid || '',
    shortUid: shortUid(f.userid),
  }));
  const poolList = (pools || repos.listAccountPools(acc.id).filter((p) => p.enabled).map((p) => p.name));

  let pendingTotal = 0;
  let prepared = 0;
  let sentTotal = 0;
  const friendCounts = {};

  const points = (Array.isArray(state && state.points) ? state.points : []).map((p) => {
    const count = Math.max(1, Number(p.count) || 1);
    const sent = Math.max(0, Number(p.sent) || 0);
    const resolvedTime = clockHm(p.startAt);
    const label = p.mode === 'random' && p.from && p.to ? `${p.from}–${p.to}` : (p.time || resolvedTime || '--:--');

    const slots = [];
    for (let slot = 0; slot < count; slot += 1) {
      const entry = getSlotEntry(p, slot);
      const isSent = slot < sent || p.status === 'done' || (entry && entry.status === 'sent');
      const isSkipped = !isSent && (p.status === 'skipped' || p.status === 'aborted');
      const status = isSent ? 'sent' : (isSkipped ? p.status : 'pending');
      const friend = (entry && entry.friend) || 'auto';
      const friendUid = (entry && entry.friendUid) || '';
      const hasVideo = Boolean(entry && entry.awemeId);

      if (status === 'pending') {
        pendingTotal += 1;
        if (hasVideo) prepared += 1;
      } else if (status === 'sent') {
        sentTotal += 1;
      }
      friendCounts[friend] = (friendCounts[friend] || 0) + 1;

      slots.push({
        slot,
        status,
        friend,
        friendUid,
        locked: Boolean(entry && entry.locked),
        video: hasVideo ? {
          awemeId: entry.awemeId,
          title: entry.title || '',
          author: entry.author || '',
          bucket: entry.bucket || '',
          source: entry.source || 'pool',
          likes: Number(entry.likes) || 0,
          comments: Number(entry.comments) || 0,
          durationMs: Number(entry.durationMs) || 0,
          createTime: Number(entry.createTime) || 0,
          coverUrl: (Array.isArray(entry.coverUrlList) && entry.coverUrlList[0]) || '',
          url: entry.url || `https://www.douyin.com/video/${entry.awemeId}`,
          pickedAt: entry.pickedAt || '',
        } : null,
      });
    }

    return {
      id: p.id,
      label,
      mode: p.mode || 'fixed',
      from: p.from || null,
      to: p.to || null,
      resolvedTime,
      status: p.status || 'pending',
      count,
      sent,
      slots,
    };
  });

  return {
    ok: true,
    account: acc.label,
    day: (state && state.day) || '',
    friends: friendList,
    pools: poolList,
    points,
    summary: {
      pendingTotal,
      prepared,
      sent: sentTotal,
      rejectedCount: Array.isArray(state && state.rejectedVideoIds) ? state.rejectedVideoIds.length : 0,
      cacheCount: countCache(acc.label, state),
      friendCounts,
    },
  };
}

module.exports = {
  isAllowedCoverUrl,
  clearCache,
  countCache,
  toPlannedVideo,
  prepareVideos,
  swapSlotVideo,
  updateSlot,
  getPlannedForExecution,
  markPlannedSlotSent,
  buildQueueView,
};
