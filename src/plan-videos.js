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
const AUTO_COOLDOWN_MS = 2 * 60 * 1000;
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
// Key: accountLabel -> { running, promise, lastError, cooldownUntil, lastSuccessAt }
const autoPrepareJobs = new Map();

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
  skipManualCleared = false,
  minStartAt = null,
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
    if (minStartAt != null && Number(point.startAt) > 0 && Number(point.startAt) < Number(minStartAt)) continue;
    const sent = Math.max(0, Number(point.sent) || 0);
    const total = Math.max(1, Number(point.count) || 1);
    const pointFriend = String(point.friend || '').trim();
    const pointFriendUid = String(point.friendUid || '').trim();

    for (let slot = sent; slot < total; slot += 1) {
      const existing = getSlotEntry(point, slot);
      const useCustomFriend = Boolean(existing && existing.customFriend && existing.friend && existing.friend !== 'auto');
      const currentFriend = useCustomFriend
        ? existing.friend
        : (pointFriend || ((existing && existing.friend && existing.friend !== 'auto') ? existing.friend : 'auto'));
      if (replaceUnlocked) {
        if (existing && existing.locked) continue;
        if (friendFilter && friendFilter !== 'all' && currentFriend !== friendFilter) continue;
      } else {
        if (existing && existing.awemeId) continue;
        if (skipManualCleared && existing && existing.manualCleared) continue;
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
        let friendUid = useCustomFriend
          ? (existing.friendUid || '')
          : (pointFriend ? pointFriendUid : ((existing && existing.friend && existing.friend !== 'auto') ? (existing.friendUid || '') : ''));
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

  let friend = (existing && existing.friend && existing.friend !== 'auto')
    ? existing.friend
    : (point.friend || 'auto');
  let friendUid = (existing && existing.friend && existing.friend !== 'auto')
    ? (existing.friendUid || '')
    : (point.friend ? (point.friendUid || '') : '');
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
    const keepFriend = (existing && existing.friend && existing.friend !== 'auto')
      ? existing.friend
      : (point.friend || 'auto');
    const keepFriendUid = (existing && existing.friend && existing.friend !== 'auto')
      ? (existing.friendUid || '')
      : (point.friend ? (point.friendUid || '') : '');
    setSlotEntry(point, slotNum, {
      slot: slotNum,
      status: 'pending',
      awemeId: '',
      friend: keepFriend,
      friendUid: keepFriendUid,
      locked: false,
      manualCleared: true,
    });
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
  const nextCustomFriend = friend !== undefined
    ? Boolean(nextFriend && nextFriend !== 'auto' && nextFriend !== point.friend)
    : Boolean(existing && existing.customFriend);
  const nextEntry = existing
    ? { ...existing, slot: slotNum, friend: nextFriend, friendUid: nextFriendUid, locked: nextLocked, customFriend: nextCustomFriend }
    : { slot: slotNum, status: 'pending', awemeId: '', friend: nextFriend, friendUid: nextFriendUid, locked: false, customFriend: nextCustomFriend };

  setSlotEntry(point, slotNum, nextEntry);
  state.updatedAt = new Date().toISOString();
  return { state, entry: nextEntry };
}

function getPlannedForExecution(point, slot) {
  const entry = getSlotEntry(point, slot);
  const video = entry && entry.awemeId ? entry : null;
  let friend = null;
  if (entry && entry.customFriend && entry.friend && entry.friend !== 'auto') {
    friend = { name: entry.friend, userid: entry.friendUid || '' };
  } else if (point && point.friend) {
    friend = { name: point.friend, userid: point.friendUid || '' };
  } else if (entry && entry.friend && entry.friend !== 'auto') {
    friend = { name: entry.friend, userid: entry.friendUid || '' };
  }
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

function hasAutoFillableSlots(state, { minStartAt = null } = {}) {
  for (const p of Array.isArray(state && state.points) ? state.points : []) {
    if (!p || p.status === 'done' || p.status === 'skipped' || p.status === 'aborted') continue;
    if (minStartAt != null && Number(p.startAt) > 0 && Number(p.startAt) < Number(minStartAt)) continue;
    const sent = Math.max(0, Number(p.sent) || 0);
    const total = Math.max(1, Number(p.count) || 1);
    for (let slot = sent; slot < total; slot += 1) {
      const entry = getSlotEntry(p, slot);
      if (entry && entry.awemeId) continue;
      if (entry && entry.manualCleared) continue;
      return true;
    }
  }
  return false;
}

function getAutoPrepareStatus(accountLabel) {
  const job = autoPrepareJobs.get(accountLabel);
  return {
    running: Boolean(job && job.running),
    lastError: (job && job.lastError) || '',
    cooldownUntil: (job && job.cooldownUntil) || 0,
  };
}

function waitAutoPrepare(accountLabel) {
  const job = autoPrepareJobs.get(accountLabel);
  return (job && job.promise) ? job.promise : Promise.resolve(null);
}

function resetAutoPrepareState(accountLabel = null) {
  if (!accountLabel) {
    autoPrepareJobs.clear();
    return;
  }
  autoPrepareJobs.delete(accountLabel);
}

function mergePreparedIntoLatest(latest, preparedState) {
  if (!latest || !preparedState || latest.day !== preparedState.day || !Array.isArray(latest.points)) {
    return null;
  }
  const byId = new Map();
  for (const p of Array.isArray(preparedState.points) ? preparedState.points : []) {
    if (p && p.id) byId.set(String(p.id), p);
  }
  let mergedAny = false;
  for (const lp of latest.points) {
    if (!lp || lp.status === 'done' || lp.status === 'skipped' || lp.status === 'aborted') continue;
    const pp = byId.get(String(lp.id));
    if (!pp || !Array.isArray(pp.plannedVideos)) continue;
    const sent = Math.max(0, Number(lp.sent) || 0);
    const total = Math.max(1, Number(lp.count) || 1);
    for (const pv of pp.plannedVideos) {
      if (!pv || !pv.awemeId) continue;
      const s = Number(pv.slot);
      if (!Number.isInteger(s) || s < sent || s >= total) continue;
      const cur = getSlotEntry(lp, s);
      if (cur && (cur.awemeId || cur.locked || cur.manualCleared)) continue;
      setSlotEntry(lp, s, pv);
      mergedAny = true;
    }
  }
  if (!mergedAny) return null;
  latest.updatedAt = new Date().toISOString();
  return latest;
}

/**
 * Non-blocking single-flight auto-prepare for today's unpicked video slots.
 * Safe to invoke from dashboard reads, config/friend writes, and the scheduler loop.
 */
function ensureAutoPrepare(acc, {
  force = false,
  reason = 'auto',
  ensureStateFn = null,
  cfgFn = null,
  fetchCandidatesFn = null,
  minStartAt = null,
} = {}) {
  if (!acc || !acc.label) return { started: false, running: false, reason: 'no-account' };
  const label = acc.label;
  const existing = autoPrepareJobs.get(label) || { running: false, promise: null, lastError: '', cooldownUntil: 0, lastSuccessAt: 0 };
  if (existing.running) return { started: false, running: true, reason: 'in-flight' };
  const now = Date.now();
  if (!force && existing.cooldownUntil && now < existing.cooldownUntil) {
    return { started: false, running: false, cooldown: true, lastError: existing.lastError, reason: 'cooldown' };
  }

  const session = apiSession.load(label);
  const st = apiSession.status(session, null);
  if (!st.valid) {
    autoPrepareJobs.set(label, { ...existing, running: false, lastError: st.reason || '纯 API 会话未就绪' });
    return { started: false, running: false, reason: 'session-invalid', lastError: st.reason || '纯 API 会话未就绪' };
  }

  const initialState = ensureStateFn ? ensureStateFn(acc) : repos.getBurstState(acc.id);
  if (!hasAutoFillableSlots(initialState, { minStartAt })) {
    autoPrepareJobs.set(label, { ...existing, running: false, lastError: '' });
    return { started: false, running: false, reason: 'already-prepared' };
  }

  const job = { ...existing, running: true, lastError: '', promise: null };
  autoPrepareJobs.set(label, job);

  const run = (async () => {
    try {
      const scheduler = require('./scheduler');
      const cfg = cfgFn ? cfgFn(acc) : scheduler.runtimeConfig(label);
      const workingState = JSON.parse(JSON.stringify(initialState));
      const out = await prepareVideos(acc, workingState, {
        cfg,
        skipManualCleared: true,
        minStartAt,
        ...(fetchCandidatesFn ? { fetchCandidatesFn } : {}),
      });
      if (out.changed > 0) {
        const latest = repos.getBurstState(acc.id);
        const merged = mergePreparedIntoLatest(latest, out.state);
        if (merged) repos.saveBurstState(acc.id, merged);
        else if (!latest || latest.day === out.state.day) repos.saveBurstState(acc.id, out.state);
        repos.logEvent('plan-videos-auto-prepare', {
          account: label,
          reason,
          changed: out.changed,
          fromCacheCount: out.fromCacheCount,
        });
        job.lastSuccessAt = Date.now();
        job.lastError = out.errors.length ? out.errors[0] : '';
        job.cooldownUntil = out.errors.length ? Date.now() + AUTO_COOLDOWN_MS : 0;
      } else if (out.errors.length) {
        job.lastError = out.errors[0];
        job.cooldownUntil = Date.now() + AUTO_COOLDOWN_MS;
      } else {
        job.lastError = '';
        job.cooldownUntil = 0;
      }
      return out;
    } catch (e) {
      job.lastError = (e && e.message ? e.message : String(e)).split('\n')[0];
      job.cooldownUntil = Date.now() + AUTO_COOLDOWN_MS;
      return { changed: 0, errors: [job.lastError] };
    } finally {
      job.running = false;
      job.promise = null;
      autoPrepareJobs.set(label, job);
    }
  })();

  job.promise = run;
  return { started: true, running: true, promise: run };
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
    const pointFriend = String(p.friend || '').trim();
    const pointFriendUid = String(p.friendUid || '').trim();

    const slots = [];
    for (let slot = 0; slot < count; slot += 1) {
      const entry = getSlotEntry(p, slot);
      const isSent = slot < sent || p.status === 'done' || (entry && entry.status === 'sent');
      const isSkipped = !isSent && (p.status === 'skipped' || p.status === 'aborted');
      const status = isSent ? 'sent' : (isSkipped ? p.status : 'pending');
      const useCustomFriend = Boolean(entry && entry.customFriend && entry.friend && entry.friend !== 'auto');
      const friend = isSent
        ? ((entry && entry.friend && entry.friend !== 'auto') ? entry.friend : (pointFriend || 'auto'))
        : (useCustomFriend ? entry.friend : (pointFriend || ((entry && entry.friend && entry.friend !== 'auto') ? entry.friend : 'auto')));
      const friendUid = isSent
        ? ((entry && entry.friend && entry.friend !== 'auto') ? (entry.friendUid || '') : (pointFriend ? pointFriendUid : ''))
        : (useCustomFriend ? (entry.friendUid || '') : (pointFriend ? pointFriendUid : ((entry && entry.friend && entry.friend !== 'auto') ? (entry.friendUid || '') : '')));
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
        manualCleared: Boolean(entry && entry.manualCleared),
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
      groupId: p.groupId || '',
      spread: !!p.spread,
      origin: p.origin || (p.mode === 'random' ? 'random' : 'fixed'),
      manual: !!p.manual,
      skippedByUser: !!(p.skippedByUser || p.lastError === 'manual-skip'),
      friend: pointFriend,
      friendUid: pointFriendUid,
      label,
      mode: p.mode || 'fixed',
      time: p.time || '',
      origTime: p.origTime || '',
      from: p.from || null,
      to: p.to || null,
      startAt: Number(p.startAt) || null,
      timeHm: resolvedTime || p.time || '',
      resolvedTime,
      status: p.status || 'pending',
      count,
      sent,
      slots,
    };
  });

  const autoStatus = getAutoPrepareStatus(acc.label);

  return {
    ok: true,
    account: acc.label,
    day: (state && state.day) || '',
    weekendMode: Boolean(state && state.weekendMode),
    friends: friendList,
    pools: poolList,
    points,
    autoPreparing: autoStatus.running,
    autoPrepareError: autoStatus.lastError,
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
  hasAutoFillableSlots,
  getAutoPrepareStatus,
  waitAutoPrepare,
  resetAutoPrepareState,
  ensureAutoPrepare,
  buildQueueView,
};
