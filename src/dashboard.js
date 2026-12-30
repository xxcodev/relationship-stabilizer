/**
 * @file HTTP control panel: renders the UI and exposes the /api endpoints backed by SQLite.
 */
// Dashboard backed by SQLite. Same UI as the prototype, but every value comes from the DB.
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const env = require('./env');
const repos = require('./repos');
const burstPlanner = require('./burst');
const slowMail = require('./slow-mail');
const autoRead = require('./auto-read');
const scheduleConfig = require('./schedule');
const { chooseKeyword } = require('./pools');
const service = require('./service');
const apiSession = require('./api-session');
const deviceProfile = require('./device-profile');
const videoPicker = require('./video-picker');
const aiRanker = require('./ai/ranker');
const dbConfig = require('./db-config');
const planVideos = require('./plan-videos');
const { ROUTE_HANDLERS } = require('./routes');

const apiRefreshJobs = new Map();

function lastErrorLine(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  const errLine = [...lines].reverse().find((l) => /^error:/i.test(l));
  return (errLine || lines[lines.length - 1]).replace(/^error:\s*/i, '');
}

function settingOn(key, dflt = '1') {
  const value = repos.getSetting(key, dflt);
  return !(value === 0 || value === '0' || value === false);
}

const SHOTS_DIR = path.resolve(env.ROOT, process.env.SHOTS_DIR || path.join('data', 'shots'));

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });

// Read helpers for the preloaded settings map (repos.listEffectiveAccountSettings). Remote
// databases charge a round trip per query, so every config/data view builds its settings once.
const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const pickSetting = (settings, key, dflt) => (hasOwn(settings, key) ? settings[key] : dflt);
const flagSetting = (settings, key, dflt = true) => {
  const v = pickSetting(settings, key, dflt);
  return !(v === false || v === 0 || v === '0' || v === 'false');
};
const trueSetting = (settings, key, dflt = false) => {
  const v = pickSetting(settings, key, dflt);
  return v === true || v === 1 || v === '1' || v === 'true';
};
const objectSetting = (settings, key) => {
  const v = pickSetting(settings, key, null);
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
};


const ACCOUNT_LABEL = process.env.ACCOUNT || null;
const activeLabel = () => repos.getSetting('activeAccount', ACCOUNT_LABEL);

function hasAccounts() {
  return repos.listAccounts().length > 0;
}

function currentAccount() {
  // Self-heal a cleared/stale pointer: deleting every account clears activeAccount, and the next
  // account added (QR login, manual add, Docker login) becomes active again without extra steps.
  const label = activeLabel();
  const acc = repos.getAccount(label) || repos.getAccount(null);
  if (!acc) {
    throw Object.assign(new Error('还没有账户，请先在「账户」页添加账户'), { statusCode: 409, code: 'no-account' });
  }
  if (acc.label !== label) repos.setSetting('activeAccount', acc.label);
  return acc;
}

// New accounts must not steal the panel from a running account; they only take over when the
// panel has no usable active account (e.g. every account was deleted first).
function adoptAccountIfActiveMissing(acc) {
  if (!acc) return;
  const setting = repos.getSetting('activeAccount', ACCOUNT_LABEL);
  if (!setting || !repos.getAccount(setting)) repos.setSetting('activeAccount', acc.label);
}

// Endpoints that still work while no account exists (panel bootstrap, account admin, DB settings).
const NO_ACCOUNT_API = new Set([
  '/api/accounts',
  '/api/accounts/add',
  '/api/accounts/add-qr',
  '/api/accounts/qr-status',
  '/api/accounts/rename',
  '/api/accounts/enable',
  '/api/accounts/detect-name',
  '/api/status',
  '/api/events',
  '/api/database',
  '/api/database/test',
]);

// A config write must target the account the user was looking at, not "whatever is active
// when the request lands" (two tabs / slow requests used to write the wrong account).
function databaseRestartRequired(configured = dbConfig.load()) {
  try {
    const dbMod = require('./db');
    if (typeof dbMod.getActiveConfig === 'function' && typeof dbConfig.sameTarget === 'function') {
      return !dbConfig.sameTarget(configured, dbMod.getActiveConfig());
    }
    return configured.driver !== dbMod.dialect;
  } catch (e) {
    return false;
  }
}

function buildDatabasePatch(input, current) {
  const patch = {};
  for (const key of ['driver', 'sqliteFile', 'host', 'database', 'user', 'password', 'url']) {
    if (input[key] != null) patch[key] = input[key];
  }
  if (input.port != null && input.port !== '') patch.port = Number(input.port);
  if (input.ssl != null) patch.ssl = !!input.ssl;
  if (input.clearUrl) {
    patch.url = '';
  } else if (patch.url === '' && current && current.url) {
    const hasFields = Boolean(String(input.database || '').trim() && String(input.user || '').trim());
    if (!hasFields) delete patch.url;
  }
  return patch;
}

function accountFromInput(input) {
  const label = input && typeof input === 'object' ? String(input.account || '').trim() : '';
  if (!label) return currentAccount();
  const acc = repos.getAccount(label);
  if (!acc) {
    const err = new Error(`账户不存在: ${label}`);
    err.statusCode = 404;
    throw err;
  }
  return acc;
}

function scheduleFromAccount(acc) {
  return scheduleConfig.fromAccount(acc);
}

function enabledFriendRows(acc, preloadedRows = null) {
  const list = (preloadedRows || repos.listFriends(acc.id))
    .filter((f) => f.enabled)
    .map((f) => ({ name: f.name, userid: f.userid || '' }));
  if (!list.length && acc && acc.friend) return [{ name: acc.friend, userid: '' }];
  return list;
}

const clockLabel = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
const mapTriggerStatus = (status, reason) => {
  if (status === 'skipped' && reason === 'slow-mail') return 'deferred';
  if (status === 'done') return 'done';
  if (status === 'skipped' || status === 'aborted') return 'failed';
  return 'pending';
};
const triggerKey = (point) => (point && point.mode === 'random'
  ? `r:${point.from}-${point.to}`
  : `f:${point && point.time}`);

function triggerText(point, statePoint) {
  if (point.mode !== 'random') return point.time;
  const at = statePoint ? Number(statePoint.startAt) : 0;
  return at > 0 ? clockLabel(at) : `${point.from}–${point.to}`;
}

function seededRandom(seedStr) {
  const hex = crypto.createHash('sha1').update(String(seedStr || '')).digest('hex').slice(0, 8);
  let s = (parseInt(hex, 16) >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function ensureTodayPlan(acc, { refreshPending = false, planOverride = null, stateOverride, friendsOverride = null } = {}) {
  const day = today();
  const nowMs = Date.now();
  const plan = planOverride || scheduleFromAccount(acc);
  const friends = friendsOverride || enabledFriendRows(acc);
  const stored = stateOverride !== undefined ? stateOverride : repos.getBurstState(acc.id);
  const next = refreshPending && stored && stored.day === day
    ? burstPlanner.refreshPendingPlan(stored, { day, burst: plan, nowMs, friends })
    : burstPlanner.reconcileState(stored, { day, burst: plan, nowMs, friends });
  if (!stored || stored.day !== day || stored.updatedAt !== next.updatedAt || !Array.isArray(stored.points)) {
    repos.saveBurstState(acc.id, next);
  }
  return { day, nowMs, plan, state: next, friends };
}

function triggerAutoPrepareToday(acc, { force = false, reason = 'dashboard' } = {}) {
  if (!acc || !acc.label) return { started: false, running: false };
  return planVideos.ensureAutoPrepare(acc, {
    force,
    reason,
    ensureStateFn: (a) => ensureTodayPlan(a).state,
  });
}

function formatTodayPlanView(acc, { day, nowMs, plan, state }) {
  const perSec = burstPlanner.avgPerSec(plan);
  const points = (Array.isArray(state.points) ? state.points : []).map((p, idx) => {
    const exp = burstPlanner.expandPointPreview(p, plan, day);
    const origin = p.origin || (state.weekendMode ? 'weekend' : (p.mode === 'random' ? 'random' : 'fixed'));
    const rangeLabel = p.from && p.to ? `${p.from}–${p.to}` : (p.origTime || p.time || '');
    return {
      id: p.id || `pt_${idx}`,
      groupId: p.groupId || '',
      spread: !!p.spread,
      mode: p.mode,
      origin,
      manual: !!p.manual,
      friend: p.friend || '',
      friendUid: p.friendUid || '',
      time: p.time || '',
      from: p.from || '',
      to: p.to || '',
      origTime: p.origTime || '',
      rangeLabel,
      timeHm: exp.startHm,
      endHm: exp.endHm,
      startAt: Number(p.startAt) || exp.startAt,
      nextAt: p.nextAt ? Number(p.nextAt) : null,
      count: Math.max(1, Number(p.count) || 1),
      sent: Math.max(0, Number(p.sent) || 0),
      status: String(p.status || 'pending'),
      skippedByUser: !!(p.skippedByUser || p.lastError === 'manual-skip'),
      lastError: String(p.lastError || ''),
      perSec: exp.perSec,
      items: exp.items,
    };
  });
  return {
    ok: true,
    account: acc.label,
    day,
    nowMs,
    customized: !!state.customized,
    weekendMode: !!state.weekendMode,
    perSec,
    points,
    state,
  };
}

// Today's schedule progress for the home page. Stale state from another day is ignored here;
// the scheduler replaces it with a fresh day state.
function scheduleRuntime(acc, day, plan, sends = [], preloadedState, friends = null) {
  const friendList = burstPlanner.normalizeFriends(friends || enabledFriendRows(acc));
  const state = preloadedState !== undefined ? preloadedState : repos.getBurstState(acc.id);
  const live = state && state.day === day && Array.isArray(state.points) ? state : null;
  const weekendActive = Boolean((live && live.weekendMode) || (plan.weekendRandom && burstPlanner.isWeekendDay(day)));
  const byKey = new Map();
  for (const p of live ? live.points : []) {
    if (!p) continue;
    const key = p.mode === 'random' && p.from && p.to ? `r:${p.from}-${p.to}` : `f:${p.time}`;
    if (!byKey.has(key)) byKey.set(key, p);
  }
  const sourcePoints = live && Array.isArray(live.points) && live.points.length
    ? live.points
    : burstPlanner.freshState({
      day,
      burst: plan,
      nowMs: Date.now(),
      random: seededRandom(`${day}:${acc.id}:${plan.totalCount}`),
      friends: friendList,
    }).points;
  const points = sourcePoints.map((p, idx) => {
    const sp = live ? p : (byKey.get(triggerKey(p)) || p);
    const normalizedSp = sp && sp.status ? sp : null;
    const startAtVal = normalizedSp ? Number(normalizedSp.startAt) || null : null;
    const timeHm = startAtVal ? burstPlanner.clockHm(startAtVal) : (p.time || '');
    const exp = startAtVal ? burstPlanner.expandPointPreview({ ...p, startAt: startAtVal, count: (normalizedSp && normalizedSp.count) || p.count }, plan, day) : null;
    return {
      id: (normalizedSp && normalizedSp.id) || p.id || `pt_${idx}`,
      mode: p.mode,
      origin: (normalizedSp && normalizedSp.origin) || p.origin || (weekendActive ? 'weekend' : (p.mode === 'random' ? 'random' : 'fixed')),
      manual: Boolean(normalizedSp && normalizedSp.manual),
      friend: (normalizedSp && normalizedSp.friend) || p.friend || '',
      friendUid: (normalizedSp && normalizedSp.friendUid) || p.friendUid || '',
      time: p.time,
      from: p.from,
      to: p.to,
      timeHm,
      endHm: exp ? exp.endHm : '',
      label: triggerText(p, normalizedSp),
      count: Math.max(1, Number((normalizedSp && normalizedSp.count) || p.count) || 1),
      sent: normalizedSp ? Math.max(0, Number(normalizedSp.sent) || 0) : 0,
      status: normalizedSp ? String(normalizedSp.status || 'pending') : 'pending',
      startAt: startAtVal,
      nextAt: normalizedSp ? Number(normalizedSp.nextAt) || null : null,
      lastError: normalizedSp ? String(normalizedSp.lastError || '') : '',
    };
  });
  const total = points.reduce((n, p) => n + p.count, 0);
  const sent = points.reduce((n, p) => n + p.sent, 0);
  const status = live ? String(live.status || 'pending') : 'pending';
  const activeIndex = live
    ? Number(live.active)
    : points.findIndex((p) => p.status === 'pending' || p.status === 'running');
  const active = activeIndex >= 0 && activeIndex < points.length ? points[activeIndex] : null;
  const open = status === 'pending' || status === 'running';
  let nextAt = null;
  let nextAtMs = null;
  if (open && active) {
    if (active.status === 'running' && active.nextAt) {
      nextAt = clockLabel(active.nextAt);
      nextAtMs = Number(active.nextAt) || null;
    } else if (active.mode === 'fixed') {
      nextAt = active.time;
      nextAtMs = burstPlanner.startAt(day, active.time);
    } else if (active.startAt) {
      nextAt = clockLabel(active.startAt);
      nextAtMs = Number(active.startAt) || null;
    } else {
      nextAt = `${active.from}–${active.to}`;
    }
  } else if (open) {
    const nowMs = Date.now();
    const upcoming = sourcePoints
      .map((p) => ({
        p,
        at: p.mode === 'fixed' ? burstPlanner.startAt(day, p.time) : burstPlanner.startAt(day, p.from),
      }))
      .filter((x) => x.at !== null && x.at >= nowMs)
      .sort((a, b) => a.at - b.at)[0];
    if (upcoming) {
      nextAt = upcoming.p.mode === 'fixed' ? upcoming.p.time : `${upcoming.p.from}–${upcoming.p.to}`;
      if (upcoming.p.mode === 'fixed') nextAtMs = upcoming.at;
    }
  }
  const timeline = points.map((p) => ({
    id: p.id,
    groupId: p.groupId || '',
    spread: !!p.spread,
    friend: p.friend || '',
    friendUid: p.friendUid || '',
    time: p.status === 'running' && p.nextAt ? clockLabel(p.nextAt) : (p.timeHm ? `${p.timeHm} ×${p.count}` : p.label),
    timeHm: p.timeHm || p.time || '',
    count: p.count,
    manual: !!p.manual,
    origin: p.origin,
    status: mapTriggerStatus(p.status, p.lastError),
    reason: p.lastError || '',
  }));
  return {
    points,
    pointCount: points.length,
    friendCount: Math.max(1, friendList.length),
    perFriendTotal: plan.totalCount,
    count: total,
    sent,
    status,
    active: activeIndex,
    nextAt,
    nextAtMs,
    weekendActive,
    minSec: plan.minSec,
    maxSec: plan.maxSec,
    floor: plan.floor,
    fallbackSec: plan.fallbackSec,
    lastDurationMs: live ? Math.max(0, Math.round(Number(live.lastDurationMs) || 0)) : 0,
    lastTitle: live ? String(live.lastTitle || '') : '',
    lastError: live ? String(live.lastError || '') : '',
    timeline,
  };
}

// ---------- 慢递 (ad-hoc slow-mail session) ----------
// Config is per account (slowMail*); runtime state is one JSON blob (slowMailState). The
// scheduler child owns sending; the dashboard only writes pending/stopped and renders progress.

function slowError(status, message) {
  const e = new Error(message);
  e.statusCode = status;
  return e;
}

function schedulerLockUp(label) {
  try {
    const info = JSON.parse(fs.readFileSync(env.schedulerLockFile(label), 'utf8'));
    const pid = Number(info.pid);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function slowConfigFromDb(acc, settings = null, friendRows = null) {
  const cfg = slowMail.normalizeConfig({
    durationMin: pickSetting(settings, 'slowMailDurationMin', slowMail.DEFAULTS.durationMin),
    minGapSec: pickSetting(settings, 'slowMailMinGapSec', slowMail.DEFAULTS.minGapSec),
    maxGapSec: pickSetting(settings, 'slowMailMaxGapSec', slowMail.DEFAULTS.maxGapSec),
    bufferSec: pickSetting(settings, 'slowMailBufferSec', slowMail.DEFAULTS.bufferSec),
    fallbackSec: pickSetting(settings, 'slowMailFallbackSec', slowMail.DEFAULTS.fallbackSec),
    maxSends: pickSetting(settings, 'slowMailMaxSends', slowMail.DEFAULTS.maxSends),
    friend: pickSetting(settings, 'slowMailFriend', ''),
    friendUid: pickSetting(settings, 'slowMailFriendUid', ''),
    readEnabled: pickSetting(settings, 'slowMailReadEnabled', '1') !== '0',
  });
  const rows = (friendRows || repos.listFriends(acc.id)).filter((f) => f.enabled);
  const byUid = cfg.friendUid ? rows.find((f) => String(f.userid || '') === cfg.friendUid) : null;
  const byName = cfg.friend ? rows.find((f) => f.name === cfg.friend) : null;
  const friend = byUid || byName || rows[0] || null;
  cfg.friend = friend ? friend.name : '';
  cfg.friendUid = friend ? String(friend.userid || cfg.friendUid || '') : '';
  return cfg;
}

function slowFriendsState(acc, friendRows = null) {
  const session = apiSession.load(acc.label);
  const api = apiSession.status(session, null);
  const allFriends = friendRows || repos.listFriends(acc.id);
  const enabled = allFriends.filter((f) => f.enabled);
  const friends = enabled.map((f) => ({
    name: f.name,
    uid: String(f.userid || ''),
    userid: f.userid || '',
    apiCapable: !!f.userid || (api.valid && apiSession.canSendTo(session, f.name)),
    source: 'friend',
  }));
  // The slow-mail recipient list is the union of enabled send friends and every mutual friend
  // from the last sync. Selecting a mutual-only entry adds/enables just that friend at start.
  const cache = repos.getSetting(`mutualFriends:${acc.label}`, null);
  const mutual = Array.isArray(cache && cache.mutual) ? cache.mutual : [];
  const seenUids = new Set(friends.map((f) => f.uid).filter(Boolean));
  const seenNames = new Set(friends.map((f) => f.name));
  const extra = [];
  for (const p of mutual) {
    const uid = String((p && p.uid) || '').trim();
    const name = String((p && p.name) || '').trim();
    if (!uid || !name || seenUids.has(uid) || seenNames.has(name)) continue;
    seenUids.add(uid);
    seenNames.add(name);
    extra.push({ name, uid, userid: uid, apiCapable: true, source: 'mutual' });
  }
  return {
    api,
    friends: [...friends, ...extra],
    present: !!session,
    counts: {
      enabled: enabled.length,
      disabled: allFriends.filter((f) => !f.enabled).length,
      mutual: mutual.length,
      extra: extra.length,
    },
  };
}

function slowStateView(state, now = Date.now()) {
  if (!state) return null;
  return {
    id: state.id,
    status: state.status,
    friend: state.friend,
    friendUid: state.friendUid || '',
    startedAt: state.startedAt,
    endsAt: state.endsAt,
    remainingMs: slowMail.remainingMs(state, now),
    nextAt: state.nextAt || null,
    nextInMs: slowMail.nextInMs(state, now),
    sent: state.sent || 0,
    failed: state.failed || 0,
    maxSends: state.maxSends || 0,
    minGapSec: state.minGapSec,
    maxGapSec: state.maxGapSec,
    bufferSec: state.bufferSec,
    lastAt: state.lastAt || null,
    lastDurationMs: state.lastDurationMs || 0,
    lastTitle: state.lastTitle || '',
    lastError: state.lastError || '',
    doneReason: state.doneReason || '',
    readEnabled: state.readEnabled !== false,
    conversationId: state.conversationId || '',
    conversationShortId: state.conversationShortId || '',
    lastReadAt: state.lastReadAt || null,
    lastReadOk: state.lastReadOk === undefined ? null : state.lastReadOk,
    readError: state.readError || '',
    pausedAt: state.pausedAt || null,
    pausedMs: state.pausedMs || 0,
    stoppedAt: state.stoppedAt || null,
    updatedAt: state.updatedAt || '',
  };
}

function slowView(acc = currentAccount(), { settings = null, friendRows = null } = {}) {
  const config = slowConfigFromDb(acc, settings, friendRows);
  const state = repos.getSlowMailState(acc.id);
  const { api, friends, present, counts } = slowFriendsState(acc, friendRows);
  return {
    config,
    state: slowStateView(state),
    live: slowMail.isLive(state),
    estimate: slowMail.estimate(config),
    friends,
    counts,
    accountEnabled: !!acc.enabled,
    schedulerUp: schedulerLockUp(acc.label),
    api: { present, valid: !!api.valid, reason: api.reason || '', ageHours: api.ageHours },
    videoSource: pickSetting(settings, 'videoSource', 'pool') === 'recommend' ? 'recommend' : 'pool',
    sendMode: 'api',
  };
}

function startSlowSession(input = {}) {
  input = input && typeof input === 'object' ? input : {};
  const acc = accountFromInput(input);
  if (!acc.enabled) throw slowError(409, '账户已暂停，先点顶部「继续」');
  if (sendJob.status === 'running') throw slowError(409, '手动发送进行中，稍后再开始慢递');
  const existing = repos.getSlowMailState(acc.id);
  if (slowMail.isLive(existing)) throw slowError(409, `已经有一条慢递在跑（发给 ${existing.friend}）`);
  if (!schedulerLockUp(acc.label)) throw slowError(409, '后台调度未运行，慢递不会开始；先启动或重启调度');

  const base = slowConfigFromDb(acc);
  const pick = (key) => (input[key] === undefined || input[key] === null || input[key] === ''
    ? base[key]
    : Number(input[key]));
  const inputFriend = String(input.friend || '').trim();
  const inputUid = String(input.friendUid || input.userid || '').trim();
  const readEnabled = input.readEnabled === undefined || input.readEnabled === null
    ? base.readEnabled !== false
    : (input.readEnabled === true || input.readEnabled === 1 || input.readEnabled === '1' || input.readEnabled === 'true');
  const raw = {
    durationMin: pick('durationMin'),
    minGapSec: pick('minGapSec'),
    maxGapSec: pick('maxGapSec'),
    bufferSec: pick('bufferSec'),
    fallbackSec: pick('fallbackSec'),
    maxSends: pick('maxSends'),
    friend: inputFriend || base.friend || '',
    friendUid: inputUid || (inputFriend ? '' : (base.friendUid || '')),
    readEnabled,
  };
  const limits = [
    ['durationMin', 15, 480, '时长'],
    ['minGapSec', 10, 3600, '间隔下限'],
    ['maxGapSec', 10, 3600, '间隔上限'],
    ['bufferSec', 0, 60, '视频时长让路'],
    ['fallbackSec', 0, 300, '未知时长兜底'],
    ['maxSends', 1, 200, '条数上限'],
  ];
  for (const [key, min, max, label] of limits) {
    const n = Number(raw[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw slowError(400, `${label}需要在 ${min}–${max} 之间`);
  }
  if (Number(raw.maxGapSec) < Number(raw.minGapSec)) throw slowError(400, '间隔上限不能小于下限');

  let friend = (() => {
    const enabled = repos.listFriends(acc.id).filter((f) => f.enabled);
    if (raw.friendUid) {
      const byUid = enabled.find((f) => String(f.userid || '') === raw.friendUid);
      if (byUid) return byUid;
    }
    return enabled.find((f) => f.name === raw.friend) || null;
  })();
  if (!friend && raw.friendUid) {
    const cache = repos.getSetting(`mutualFriends:${acc.label}`, null);
    const mutual = Array.isArray(cache && cache.mutual) ? cache.mutual : [];
    const picked = mutual.find((p) => String((p && p.uid) || '') === raw.friendUid);
    if (picked && picked.uid) {
      try {
        repos.upsertFriendByUid(acc.id, picked.name, String(picked.uid));
        let row = repos.listFriends(acc.id).find((f) => String(f.userid || '') === raw.friendUid);
        if (row && !row.enabled) {
          repos.setFriendEnabled(acc.id, row.id, true);
          row = repos.listFriends(acc.id).find((f) => String(f.userid || '') === raw.friendUid);
        }
        friend = row || null;
        if (friend) {
          repos.logEvent('slow-friend-add', {
            account: acc.label, friend: friend.name, friendUid: friend.userid, source: 'mutual',
          });
        }
      } catch (e) {
        throw slowError(409, `加入互关好友失败：${e.message}`);
      }
    }
  }
  if (!friend) throw slowError(400, '请选择一位发送好友或互关好友');
  if (raw.friendUid && friend.userid && String(friend.userid) !== raw.friendUid) {
    throw slowError(409, '收件人的 UID 与好友记录不一致，请刷新互关后再试');
  }
  if (raw.friendUid && !friend.userid) {
    // Legacy name-only row: attach the UID now so the session can survive a later rename.
    repos.setFriendUserid(acc.id, friend.id, raw.friendUid);
    friend.userid = raw.friendUid;
  }
  raw.friend = friend.name;
  raw.friendUid = raw.friendUid || String(friend.userid || '');
  if (repos.getAccountSetting(acc.id, 'videoSource', 'pool') === 'recommend') {
    if (repos.getAccountSetting(acc.id, 'sendMode', 'auto') === 'browser') {
      throw slowError(400, '推荐源需要把发送模式切到「纯 API 优先」');
    }
    const session = apiSession.load(acc.label);
    const st = apiSession.status(session, null);
    if (!st.valid) throw slowError(400, `默认推荐需要可用的纯 API 会话：${st.reason || '不可用'}`);
    if (!friend.userid && !apiSession.canSendTo(session, friend.name)) {
      throw slowError(400, `好友「${friend.name}」不在纯 API 会话里，也没有 userid；请先刷新会话或换好友`);
    }
  }

  const cfg = slowMail.normalizeConfig({ ...raw, friend: friend.name });
  const state = slowMail.createState({ cfg: { ...cfg, account: acc.label }, nowMs: Date.now() });
  const defaults = {
    slowMailDurationMin: cfg.durationMin,
    slowMailMinGapSec: cfg.minGapSec,
    slowMailMaxGapSec: cfg.maxGapSec,
    slowMailBufferSec: cfg.bufferSec,
    slowMailFallbackSec: cfg.fallbackSec,
    slowMailMaxSends: cfg.maxSends,
    slowMailFriend: cfg.friend,
    slowMailFriendUid: cfg.friendUid,
    slowMailReadEnabled: cfg.readEnabled ? '1' : '0',
  };
  for (const [key, value] of Object.entries(defaults)) repos.setAccountSetting(acc.id, key, value);
  repos.saveSlowMailState(acc.id, state);
  repos.logEvent('slow-request', {
    account: acc.label, sessionId: state.id, friend: state.friend, friendUid: state.friendUid,
    durationMin: cfg.durationMin, minGapSec: cfg.minGapSec, maxGapSec: cfg.maxGapSec,
    maxSends: cfg.maxSends, readEnabled: cfg.readEnabled, endsAt: new Date(state.endsAt).toISOString(),
  });
  return { ok: true, state: slowStateView(state), config: cfg, estimate: slowMail.estimate(cfg) };
}

function stopSlowSession(acc = currentAccount()) {
  const state = repos.getSlowMailState(acc.id);
  if (!state) throw slowError(404, '还没有慢递记录');
  if (!slowMail.isLive(state)) return { ok: true, already: true, state: slowStateView(state) };
  const next = slowMail.stop(state, Date.now());
  repos.saveSlowMailState(acc.id, next);
  repos.logEvent('slow-stop-request', { account: acc.label, sessionId: next.id, sent: next.sent, by: 'panel' });
  return { ok: true, already: false, state: slowStateView(next) };
}

// Clear today's progress. If the first trigger's earliest moment already passed, it starts now
// instead of being skipped as late; later triggers keep their configured/resolved moments.
function resetSchedule(acc) {
  const plan = scheduleFromAccount(acc);
  const friends = enabledFriendRows(acc);
  const day = today();
  const now = Date.now();
  const next = burstPlanner.resetPlan({ day, burst: plan, nowMs: now, friends });
  repos.saveBurstState(acc.id, next);
  const first = plan.points[0];
  const earliest = first ? burstPlanner.earliestTriggerAt(day, first) : null;
  return { forceNow: earliest !== null && now >= earliest, plan, day };
}

function configFromDb(acc = currentAccount()) {
  const settings = repos.listEffectiveAccountSettings(acc.id);
  const plan = scheduleConfig.fromAccount(acc, settings);
  const pools = {};
  for (const p of repos.listAccountPools(acc.id)) pools[p.name] = !!p.enabled;
  const videoSource = pickSetting(settings, 'videoSource', 'pool');
  const metricFilters = videoPicker.normalizeMetricFilters({
    minLikes: pickSetting(settings, 'filterMinLikes', 0),
    minComments: pickSetting(settings, 'filterMinComments', 0),
    minFavorites: pickSetting(settings, 'filterMinFavorites', 0),
    minShares: pickSetting(settings, 'filterMinShares', 0),
  });
  const metricSwitches = videoPicker.normalizeFilterSwitches({
    likesEnabled: pickSetting(settings, 'filterLikesEnabled', null),
    commentsEnabled: pickSetting(settings, 'filterCommentsEnabled', null),
    favoritesEnabled: pickSetting(settings, 'filterFavoritesEnabled', null),
    sharesEnabled: pickSetting(settings, 'filterSharesEnabled', null),
  }, metricFilters);
  const enabledFriends = repos.listEnabledFriendNames(acc.id);
  return {
    account: acc.label,
    accountName: acc.display_name || acc.label,
    enabled: !!acc.enabled,
    friend: enabledFriends[0] || acc.friend,
    friendCount: enabledFriends.length,
    schedulePoints: plan.points,
    scheduleTotal: plan.totalCount,
    scheduleGrandTotal: plan.totalCount * Math.max(1, enabledFriends.length),
    scheduleRandomMode: plan.randomMode,
    burstMinSec: plan.minSec,
    burstMaxSec: plan.maxSec,
    burstDurationFloor: plan.floor,
    burstFallbackSec: plan.fallbackSec,
    scheduleState: objectSetting(settings, 'burstState'),
    poolDelayMs: pickSetting(settings, 'poolDelayMs', 2500),
    maxVideoAgeDays: Number(pickSetting(settings, 'maxVideoAgeDays', 7)),
    recommendMaxAgeDays: Number(pickSetting(settings, 'recommendMaxAgeDays', 30)),
    naturalShare: trueSetting(settings, 'naturalShare'),
    naturalText: flagSetting(settings, 'naturalText'),
    dailyReadEnabled: flagSetting(settings, 'dailyReadEnabled', '1'),
    weekendRandomEnabled: flagSetting(settings, 'weekendRandomEnabled'),
    sendMode: 'api',
    videoSource: videoSource === 'recommend' ? 'recommend' : 'pool',
    aiMode: pickSetting(settings, 'aiMode', 'off'),
    filterAgeEnabled: flagSetting(settings, 'filterAgeEnabled'),
    filterMinLikes: metricFilters.minLikes,
    filterMinComments: metricFilters.minComments,
    filterMinFavorites: metricFilters.minFavorites,
    filterMinShares: metricFilters.minShares,
    filterLikesEnabled: metricSwitches.likes,
    filterCommentsEnabled: metricSwitches.comments,
    filterFavoritesEnabled: metricSwitches.favorites,
    filterSharesEnabled: metricSwitches.shares,
    pools,
    banWords: pickSetting(settings, 'banWords', []),
  };
}

function formatSendRow(s) {
  return {
    ts: s.ts,
    local: new Date(s.ts).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }),
    bucket: s.bucket,
    source: s.source || 'pool',
    title: s.title,
    author: s.author,
    friend: s.friend,
    likes: s.likes,
    ok: s.ok,
    toast: s.toast,
    shot: s.shot,
  };
}

function resolveNextSend({ enabled, slow, schedule }) {
  if (!enabled) return { text: '已暂停', label: '已暂停', source: 'paused', at: null };
  if (slow && slow.live && slow.state) {
    const st = slow.state;
    if (st.status === 'paused') {
      return { text: '慢递暂停中', label: '慢递暂停中', source: 'slow-paused', at: null };
    }
    if (st.status === 'pending') {
      const t = st.nextAt ? clockLabel(st.nextAt) : '准备中';
      return { text: t, label: '慢递 · ' + t, source: 'slow', at: Number(st.nextAt) || null };
    }
    if (st.nextAt) {
      const t = clockLabel(st.nextAt);
      return { text: t, label: '慢递 · ' + t, source: 'slow', at: Number(st.nextAt) || null };
    }
    return { text: '准备下一条', label: '慢递 · 准备下一条', source: 'slow', at: null };
  }
  if (schedule && schedule.nextAt) {
    const tag = schedule.weekendActive ? '周末随机' : '排班';
    return {
      text: schedule.nextAt,
      label: tag + ' · ' + schedule.nextAt,
      source: schedule.weekendActive ? 'weekend' : 'schedule',
      at: Number(schedule.nextAtMs) || null,
    };
  }
  if (schedule && schedule.status === 'done') {
    return { text: '今日已完成', label: '今日已完成', source: 'done', at: null };
  }
  return { text: '—', label: '—', source: 'none', at: null };
}

function dataFromDb() {
  const acc = currentAccount();
  const day = today();
  const settings = repos.listEffectiveAccountSettings(acc.id);
  const plan = scheduleConfig.fromAccount(acc, settings);
  const friendRows = repos.listFriends(acc.id);
  const enabledFriends = friendRows.filter((f) => f.enabled).map((f) => f.name);
  const sends = repos.listSends({ accountId: acc.id, limit: 200 });
  const totalSends = repos.countSends({ accountId: acc.id });
  const totalOkSends = repos.countSends({ accountId: acc.id, ok: true });
  const enabledRows = enabledFriendRows(acc, friendRows);
  const schedule = scheduleRuntime(acc, day, plan, sends, objectSetting(settings, 'burstState'), enabledRows);
  const slow = slowView(acc, { settings, friendRows });
  const nextSend = resolveNextSend({ enabled: !!acc.enabled, slow, schedule });
  return {
    account: acc.label,
    accountName: acc.display_name || acc.label,
    enabled: !!acc.enabled,
    friend: enabledFriends[0] || acc.friend,
    friends: enabledFriends,
    schedule,
    slow,
    todayPlan: schedule.count,
    perFriendPlan: plan.totalCount,
    scheduleRandomMode: plan.randomMode,
    todayDone: repos.countSendsByDay(day, acc.id),
    todayTimeline: schedule.timeline,
    nextTime: nextSend.label || nextSend.text,
    nextSend,
    totalSends,
    totalOkSends,
    bucketStats: Object.fromEntries(repos.bucketStats(acc.id).map((r) => [r.bucket || '-', r.n])),
    sends: sends.map(formatSendRow),
    generatedAt: new Date().toISOString(),
  };
}

// one ad-hoc send at a time; the browser profile cannot serve two senders
const sendJob = {
  id: null,
  startedAt: null,
  status: 'idle',
  result: null,
  dry: false,
  account: null,
  total: 0,
  completed: 0,
  sentCount: 0,
  failedCount: 0,
  currentFriend: '',
  results: [],
};
const MANUAL_MULTI_GAP_MIN_MS = 3000;
const MANUAL_MULTI_GAP_MAX_MS = 7000;
const MANUAL_ABORT_CODES = new Set(['session', 'session-search-unavailable', 'captcha']);

// Only one manual send may run at a time; there is no post-send time cooldown.
function manualSendBlocked(acc, dry = false) {
  if (dry) return null;
  if (sendJob.status === 'running') return { status: 409, error: '已经有一条在发送中' };
  return null;
}

function defaultManualGapMs() {
  return MANUAL_MULTI_GAP_MIN_MS + Math.floor(Math.random() * (MANUAL_MULTI_GAP_MAX_MS - MANUAL_MULTI_GAP_MIN_MS + 1));
}

function manualSendTargets(cfg) {
  const raw = (Array.isArray(cfg.friendRows) && cfg.friendRows.length)
    ? cfg.friendRows
    : (Array.isArray(cfg.friends) ? cfg.friends : []).map((name) => ({ name, userid: '' }));
  const seen = new Set();
  const out = [];
  for (const row of raw) {
    const name = String((row && row.name) || '').trim();
    const userid = String((row && (row.userid || row.uid)) || '').trim();
    if (!name) continue;
    const key = userid ? `uid:${userid}` : `name:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, userid });
  }
  return out;
}

async function runSendJob({
  dry = false,
  accountLabel = null,
  sendOneFn = null,
  gapMsFn = defaultManualGapMs,
} = {}) {
  const scheduler = require('./scheduler');
  const sendOne = sendOneFn || scheduler.sendOne;
  const cfg = accountLabel ? scheduler.runtimeConfig(accountLabel) : scheduler.runtimeConfig();
  const targets = manualSendTargets(cfg);

  sendJob.id = `job-${Date.now()}`;
  sendJob.startedAt = new Date().toISOString();
  sendJob.status = 'running';
  sendJob.result = null;
  sendJob.dry = dry;
  sendJob.account = cfg.accountLabel;
  sendJob.total = targets.length;
  sendJob.completed = 0;
  sendJob.sentCount = 0;
  sendJob.failedCount = 0;
  sendJob.currentFriend = targets[0] ? targets[0].name : '';
  sendJob.results = [];

  try {
    if (!targets.length) {
      sendJob.result = { ok: false, error: '没有已开启投递的好友', code: 'no-friend', total: 0, sentCount: 0, failedCount: 0, results: [] };
      sendJob.status = 'failed';
      repos.logEvent('manual-send', { account: sendJob.account, dry, status: sendJob.status, result: sendJob.result });
      return sendJob;
    }

    let singleRaw = null;
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      if (i > 0) {
        const gapMs = Math.max(0, Number(gapMsFn(i, target)) || 0);
        if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
      sendJob.currentFriend = target.name;
      // Each enabled friend receives exactly one fresh video; turning naturalShare off here
      // keeps each target to 1 send instead of multi-video natural batches.
      const perFriendCfg = {
        ...cfg,
        naturalShare: false,
        friend: target.name,
        friendUserId: target.userid || '',
        friends: [target.name],
        friendRows: [target],
      };
      const res = await sendOne(perFriendCfg, { dryRun: dry }).catch((e) => ({ ok: false, error: e.message }));
      if (targets.length === 1) singleRaw = res;
      const ok = Boolean(res && res.ok);
      const entry = {
        friend: target.name,
        userid: target.userid || '',
        ok,
        title: (res && (res.title || (res.video && res.video.title))) || '',
        toast: (res && res.toast) || '',
        error: ok ? '' : ((res && (res.error || res.reason)) || '发送失败'),
        code: (res && res.code) || '',
      };
      sendJob.results.push(entry);
      sendJob.completed += 1;
      if (ok) sendJob.sentCount += 1;
      else sendJob.failedCount += 1;

      const fatal = !ok && (MANUAL_ABORT_CODES.has(entry.code) || entry.error === 'captcha');
      if (fatal && i + 1 < targets.length) {
        for (const rest of targets.slice(i + 1)) {
          sendJob.results.push({
            friend: rest.name,
            userid: rest.userid || '',
            ok: false,
            title: '',
            toast: '',
            error: entry.error,
            code: entry.code,
          });
          sendJob.completed += 1;
          sendJob.failedCount += 1;
        }
        break;
      }
    }

    sendJob.currentFriend = '';
    const sentNames = sendJob.results.filter((r) => r.ok).map((r) => r.friend);
    const failedItems = sendJob.results.filter((r) => !r.ok);
    const failSummary = failedItems.map((r) => `${r.friend}：${r.error}`).join('；');

    if (targets.length === 1) {
      sendJob.result = {
        ...(singleRaw || {}),
        ok: sendJob.sentCount === 1,
        target: (singleRaw && singleRaw.target) || { name: targets[0].name },
        total: 1,
        sentCount: sendJob.sentCount,
        failedCount: sendJob.failedCount,
        results: sendJob.results,
      };
      sendJob.status = sendJob.sentCount === 1 ? 'done' : 'failed';
    } else {
      const allOk = sendJob.sentCount === targets.length;
      const partial = sendJob.sentCount > 0 && sendJob.failedCount > 0;
      sendJob.result = {
        ok: sendJob.sentCount > 0,
        partial,
        total: targets.length,
        sentCount: sendJob.sentCount,
        failedCount: sendJob.failedCount,
        target: { name: sentNames.join('、') || targets.map((t) => t.name).join('、') },
        toast: allOk
          ? `共 ${targets.length} 位好友全部成功`
          : (partial ? `成功 ${sendJob.sentCount}/${targets.length}，失败 ${sendJob.failedCount}` : '全部发送失败'),
        error: failSummary || undefined,
        results: sendJob.results,
      };
      sendJob.status = sendJob.sentCount > 0 ? 'done' : 'failed';
    }
  } catch (e) {
    sendJob.currentFriend = '';
    sendJob.result = { ok: false, error: e.message.split('\n')[0], total: targets.length, sentCount: sendJob.sentCount, failedCount: sendJob.failedCount, results: sendJob.results };
    sendJob.status = 'failed';
  }
  repos.logEvent('manual-send', {
    account: sendJob.account,
    dry,
    status: sendJob.status,
    total: sendJob.total,
    sentCount: sendJob.sentCount,
    failedCount: sendJob.failedCount,
    result: sendJob.result,
  });
  return sendJob;
}

async function ensureAccountBrowser(acc, waitMs = 20000) {
  let state = await service.browserStatus(acc.port);
  if (state.up) return state;
  try { startBrowserFor(acc); } catch (e) { return { up: false, error: e.message }; }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    state = await service.browserStatus(acc.port);
    if (state.up) return state;
  }
  return state;
}

const mutualCacheKey = (label) => `mutualFriends:${label}`;

function readMutualCache(label) {
  const cache = repos.getSetting(mutualCacheKey(label), null);
  return cache && typeof cache === 'object' && Array.isArray(cache.mutual) ? cache : null;
}

function saveMutualCache(label, out) {
  const cache = { ...out, label, fetchedAt: new Date().toISOString() };
  repos.setSetting(mutualCacheKey(label), cache);
  return cache;
}

function mutualUserFor(acc, name, uid = '') {
  const cache = readMutualCache(acc.label);
  if (!cache) return null;
  const wanted = String(uid || '').trim();
  if (wanted) {
    const byUid = cache.mutual.find((u) => String(u.uid || '').trim() === wanted);
    if (byUid) return byUid;
  }
  return cache.mutual.find((u) => u.name === name) || null;
}

function sessionCookieHeader(session) {
  const cookies = Array.isArray(session && session.cookies) ? session.cookies : [];
  return cookies.filter((c) => c && c.name).map((c) => `${c.name}=${c.value == null ? '' : c.value}`).join('; ');
}

async function fetchDouyinWebJson(session, apiPath, { baseUrl = process.env.DOUYIN_API_BASE || 'https://www.douyin.com', timeoutMs = 15000 } = {}) {
  const cookie = sessionCookieHeader(session);
  if (!cookie) throw new Error('纯 API 会话缺少 cookies，请先导入或刷新会话');
  const url = baseUrl.replace(/\/$/, '') + apiPath;
  const res = await fetch(url, {
    headers: {
      accept: 'application/json, text/plain, */*',
      cookie,
      referer: 'https://www.douyin.com/',
      'user-agent': deviceProfile.userAgent(),
      ...deviceProfile.clientHintHeaders(),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!text || !text.trim()) throw new Error(`接口返回空响应（HTTP ${res.status}），会话可能已过期`);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`接口返回非 JSON（HTTP ${res.status}）`);
  }
}

async function fetchMutualFriends(acc, opts = {}) {
  const session = apiSession.load(acc.label);
  if (!session || !Array.isArray(session.cookies) || !session.cookies.length) {
    throw new Error('没有可用的纯 API 会话，请先在「配置 → 05 高级与维护」导入或刷新会话');
  }
  const common = 'device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1&source_type=1&count=50';
  const get = (p) => fetchDouyinWebJson(session, p, opts).catch((e) => ({ error: e.message }));
  const prof = await get('/aweme/v1/web/user/profile/self/?' + common);
  if (!prof || !prof.user || !prof.user.sec_uid) {
    throw new Error((prof && (prof.status_msg || prof.error)) || '纯 API 会话未登录或已过期');
  }
  const sec = encodeURIComponent(prof.user.sec_uid);
  const errors = [];
  const collect = async (kind) => {
    const apiPath = kind === 'following' ? '/aweme/v1/web/user/following/list/' : '/aweme/v1/web/user/follower/list/';
    const field = kind === 'following' ? 'followings' : 'followers';
    const out = [];
    const seen = new Set();
    let maxTime = 0;
    let page = 0;
    let scanned = 0;
    let complete = true;
    while (page < 30) {
      const p = apiPath + '?' + common + '&sec_user_id=' + sec + '&max_time=' + maxTime + '&min_time=0&offset=0';
      const j = await get(p);
      if (!j || j.status_code !== 0) {
        errors.push(kind + '：' + String((j && (j.status_msg || j.error)) || '接口失败'));
        complete = false;
        break;
      }
      const list = j[field] || [];
      for (const u of list) {
        const uid = String(u.uid || '');
        const id = uid || String(u.sec_uid || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        scanned++;
        out.push({
          name: u.nickname || '',
          uid,
          sec_uid: u.sec_uid || '',
          unique_id: u.unique_id || '',
          follow_status: u.follow_status,
          relation_label: u.relation_label || '',
        });
      }
      if (!j.has_more) break;
      const nextMaxTime = Number(j.min_time) || 0;
      if (!nextMaxTime || (maxTime && nextMaxTime >= maxTime)) {
        errors.push(kind + '：分页游标没有进展');
        complete = false;
        break;
      }
      maxTime = nextMaxTime;
      page++;
    }
    return { out, scanned, complete };
  };
  const following = await collect('following');
  const followers = await collect('follower');
  const followingByUid = new Map();
  for (const u of following.out) if (u.uid) followingByUid.set(u.uid, u);
  const followerByUid = new Map();
  for (const u of followers.out) if (u.uid) followerByUid.set(u.uid, u);
  const mutual = [];
  const mutualSeen = new Set();
  for (const u of following.out) {
    if (!u.uid || mutualSeen.has(u.uid)) continue;
    if (followerByUid.has(u.uid) || u.follow_status === 2 || (u.relation_label && String(u.relation_label).includes('好友'))) {
      mutualSeen.add(u.uid);
      mutual.push(u);
    }
  }
  const followingOnly = following.out.filter((u) => u.uid && !followerByUid.has(u.uid));
  const followerOnly = followers.out.filter((u) => u.uid && !followingByUid.has(u.uid));
  const followingTotal = Number(prof.user.following_count) || following.scanned;
  const followersTotal = Number(prof.user.follower_count) || followers.scanned;
  return {
    ok: true,
    self: { nickname: prof.user.nickname, uid: String(prof.user.uid || ''), sec_uid: prof.user.sec_uid },
    mutual,
    followingList: following.out,
    followerList: followers.out,
    following: following.scanned,
    followingTotal,
    followers: followers.scanned,
    followersTotal,
    complete: {
      following: following.complete && following.scanned >= followingTotal,
      followers: followers.complete && followers.scanned >= followersTotal,
    },
    analysis: {
      mutual: mutual.length,
      following: following.scanned,
      followers: followers.scanned,
      followingOnly: followingOnly.length,
      followerOnly: followerOnly.length,
      mutualRate: following.scanned ? Math.round((mutual.length / following.scanned) * 1000) / 10 : null,
    },
    errors,
  };
}

/**
 * Keep existing friend rows current by UID. A rename updates the display name; a name-only
 * legacy row gets its UID attached. New mutuals are never auto-added or auto-enabled.
 */
function syncFriendNamesFromMutual(acc, mutual) {
  const rows = repos.listFriends(acc.id);
  const byUid = new Map(rows.filter((r) => String(r.userid || '').trim()).map((r) => [String(r.userid), r]));
  const byName = new Map(rows.map((r) => [r.name, r]));
  const list = Array.isArray(mutual) ? mutual : [];
  const nameUids = new Map();
  for (const u of list) {
    const uid = String((u && u.uid) || '').trim();
    const name = String((u && u.name) || '').trim();
    if (!uid || !name) continue;
    if (!nameUids.has(name)) nameUids.set(name, new Set());
    nameUids.get(name).add(uid);
  }
  let renamed = 0;
  let linked = 0;
  let conflicts = 0;
  for (const u of list) {
    const uid = String((u && u.uid) || '').trim();
    const name = String((u && u.name) || '').trim();
    if (!uid || !name) continue;
    const row = byUid.get(uid);
    if (row) {
      if (row.name === name) continue;
      const clash = byName.get(name);
      if (clash && clash.id !== row.id) { conflicts++; continue; }
      try {
        repos.updateFriendName(acc.id, row.id, name);
        byName.delete(row.name);
        byName.set(name, { ...row, name });
        row.name = name;
        renamed++;
      } catch (e) {
        conflicts++;
      }
      continue;
    }
    const sameName = byName.get(name);
    if (!sameName) continue;
    // A nickname shared by two different UIDs is not enough to attach a UID: that could link
    // the wrong person. The same person appearing in both lists (same UID) is fine.
    if ((nameUids.get(name) ? nameUids.get(name).size : 0) !== 1) { conflicts++; continue; }
    const oldUid = String(sameName.userid || '').trim();
    if (!oldUid) {
      try {
        repos.setFriendUserid(acc.id, sameName.id, uid);
        byUid.set(uid, { ...sameName, userid: uid });
        linked++;
      } catch (e) {
        conflicts++;
      }
    } else if (oldUid !== uid) {
      conflicts++;
    }
  }
  if (renamed || linked) repos.syncAccountFriend(acc.id);
  return { renamed, linked, conflicts };
}

const MUTUAL_SYNC_DEFAULT_HOURS = 6;
const MUTUAL_SYNC_BACKOFF_MS = [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
let mutualSyncTimer = null;
const mutualSyncJobs = new Map();

function mutualSyncJob(label) {
  return mutualSyncJobs.get(label) || { running: false, lastError: '', lastTriedAt: 0, retryAt: 0, failures: 0 };
}

function hasMutualSession(acc) {
  if (!acc) return false;
  const session = apiSession.load(acc.label);
  return !!(session && Array.isArray(session.cookies) && session.cookies.length);
}

function mutualSyncHours() {
  const n = Number(repos.getSetting('mutualSyncHours', MUTUAL_SYNC_DEFAULT_HOURS));
  return Number.isFinite(n) && n >= 1 ? Math.min(168, Math.round(n)) : MUTUAL_SYNC_DEFAULT_HOURS;
}

function mutualSyncOn() {
  const v = repos.getSetting('mutualSyncEnabled', true);
  return !(v === false || v === 0 || v === '0' || v === 'false');
}

function mutualSyncDue(acc, now = Date.now()) {
  const cache = readMutualCache(acc.label);
  if (!cache || !cache.fetchedAt) return true;
  const at = Date.parse(cache.fetchedAt);
  if (!Number.isFinite(at)) return true;
  return now - at >= mutualSyncHours() * 3600 * 1000;
}

async function syncMutualFriends(acc, { reason = 'manual', baseUrl } = {}) {
  const out = await fetchMutualFriends(acc, baseUrl ? { baseUrl } : {});
  const cache = saveMutualCache(acc.label, out);
  const people = [...(out.followingList || []), ...(out.followerList || [])];
  const touched = syncFriendNamesFromMutual(acc, people);
  repos.logEvent('mutual-sync', {
    account: acc.label, reason,
    mutual: out.mutual.length, following: out.following, followers: out.followers,
    renamed: touched.renamed, linked: touched.linked, conflicts: touched.conflicts,
    errors: out.errors || [],
  });
  return { ...cache, ok: true, touched };
}

/**
 * Trigger a background mutual/following/follower sync for an account when due.
 * Deduped per-account; respects progressive backoff unless force=true (e.g. fresh login/session).
 */
function ensureMutualAutoSync(acc, { reason = 'auto', force = false, baseUrl } = {}) {
  if (!acc || !mutualSyncOn() || !hasMutualSession(acc)) return false;
  const prev = mutualSyncJob(acc.label);
  if (prev.running) return false;
  if (!force) {
    if (!mutualSyncDue(acc)) return false;
    if (prev.retryAt && Date.now() < prev.retryAt) return false;
  }
  const job = { ...prev, running: true, lastTriedAt: Date.now(), lastError: '' };
  mutualSyncJobs.set(acc.label, job);
  syncMutualFriends(acc, { reason, baseUrl })
    .then(() => {
      mutualSyncJobs.set(acc.label, { running: false, lastError: '', lastTriedAt: Date.now(), retryAt: 0, failures: 0 });
    })
    .catch((e) => {
      const failures = (prev.failures || 0) + 1;
      const idx = Math.min(failures - 1, MUTUAL_SYNC_BACKOFF_MS.length - 1);
      const delay = MUTUAL_SYNC_BACKOFF_MS[idx];
      const msg = (e && e.message ? e.message : String(e)).split('\n')[0];
      mutualSyncJobs.set(acc.label, {
        running: false,
        lastError: msg,
        lastTriedAt: Date.now(),
        retryAt: Date.now() + delay,
        failures,
      });
      repos.logEvent('mutual-sync-error', { account: acc.label, reason, error: msg });
    });
  return true;
}

/**
 * Periodic sync: walk all due enabled accounts (active first) sequentially; skip while sending.
 */
async function runMutualSyncTick() {
  if (!mutualSyncOn()) return;
  if (sendJob.status === 'running') return;
  const accounts = repos.listAccounts().filter((a) => a.enabled);
  if (!accounts.length) return;
  const active = activeLabel();
  accounts.sort((a, b) => (a.label === active ? -1 : 0) - (b.label === active ? -1 : 0));
  for (const acc of accounts) {
    if (!hasMutualSession(acc)) continue;
    if (!mutualSyncDue(acc)) continue;
    const job = mutualSyncJob(acc.label);
    if (job.running || (job.retryAt && Date.now() < job.retryAt)) continue;
    if (slowMail.isLive(repos.getSlowMailState(acc.id))) continue;
    mutualSyncJobs.set(acc.label, { ...job, running: true, lastTriedAt: Date.now(), lastError: '' });
    try {
      await syncMutualFriends(acc, { reason: 'auto' });
      mutualSyncJobs.set(acc.label, { running: false, lastError: '', lastTriedAt: Date.now(), retryAt: 0, failures: 0 });
    } catch (e) {
      const failures = (job.failures || 0) + 1;
      const idx = Math.min(failures - 1, MUTUAL_SYNC_BACKOFF_MS.length - 1);
      const msg = (e && e.message ? e.message : String(e)).split('\n')[0];
      mutualSyncJobs.set(acc.label, {
        running: false,
        lastError: msg,
        lastTriedAt: Date.now(),
        retryAt: Date.now() + MUTUAL_SYNC_BACKOFF_MS[idx],
        failures,
      });
      repos.logEvent('mutual-sync-error', { account: acc.label, reason: 'auto', error: msg });
    }
  }
}

function startMutualSync() {
  if (mutualSyncTimer) return;
  mutualSyncTimer = setInterval(() => { runMutualSyncTick().catch(() => {}); }, 15 * 60 * 1000);
  if (mutualSyncTimer.unref) mutualSyncTimer.unref();
  const first = setTimeout(() => { runMutualSyncTick().catch(() => {}); }, 5000);
  if (first.unref) first.unref();
}

function profileDirFor(label) {
  const slug = String(label || 'account').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 16) || 'account';
  const hash = crypto.createHash('sha1').update(String(label)).digest('hex').slice(0, 6);
  return path.join(env.DATA_DIR, `profile-${slug}-${hash}`);
}

function startBrowserFor(acc) {
  const child = spawn(
    process.execPath,
    [path.join(env.ROOT, 'src', 'browser-server.js'), '--profile', env.browserProfileDir(acc.profile_dir), '--port', String(acc.port)],
    { cwd: env.ROOT, env: process.env, detached: true, stdio: 'ignore', windowsHide: true }
  );
  child.unref();
  return true;
}

async function statusFromDb() {
  const sched = service.schedulerStatus();
  const acc = repos.getAccount(activeLabel()) || repos.getAccount(null);
  if (!acc) {
    // No accounts at all: the panel still needs a readable status so it can render its empty state.
    return {
      scheduler: sched,
      mode: 'api',
      api: { present: false, valid: false, reason: null, ageHours: null },
      browser: { up: false, disabled: true },
      account: null,
      accountName: '',
      enabled: false,
      noAccount: true,
    };
  }
  const session = apiSession.load(acc.label);
  const api = apiSession.status(session, null);
  return {
    scheduler: sched,
    mode: 'api',
    api: { present: !!session, valid: !!api.valid, reason: api.reason || null, ageHours: api.ageHours },
    browser: { up: false, disabled: true },
    account: acc.label,
    accountName: acc.display_name || acc.label,
    enabled: !!acc.enabled,
  };
}

function sanitize(input) {
  const src = input && typeof input === 'object' ? input : {};
  const plan = burstPlanner.normalizeConfig({
    points: src.schedulePoints ?? src.burstPoints,
    minSec: src.burstMinSec ?? src.burst_min_sec,
    maxSec: src.burstMaxSec ?? src.burst_max_sec,
    floor: src.burstDurationFloor ?? src.burst_duration_floor,
    fallbackSec: src.burstFallbackSec ?? src.burst_fallback_sec,
    randomMode: src.scheduleRandomMode,
  });
  const metrics = videoPicker.normalizeMetricFilters({
    minLikes: src.filterMinLikes,
    minComments: src.filterMinComments,
    minFavorites: src.filterMinFavorites,
    minShares: src.filterMinShares,
  });
  const switches = videoPicker.normalizeFilterSwitches({
    likesEnabled: src.filterLikesEnabled,
    commentsEnabled: src.filterCommentsEnabled,
    favoritesEnabled: src.filterFavoritesEnabled,
    sharesEnabled: src.filterSharesEnabled,
  }, metrics);
  const ageRaw = src.filterAgeEnabled;
  const ageEnabled = ageRaw === undefined ? true : !(ageRaw === false || ageRaw === 0 || ageRaw === '0' || ageRaw === 'false');
  return {
    enabled: src.enabled !== false,
    friend: String(src.friend || '').trim(),
    schedulePoints: plan.points,
    scheduleRandomMode: plan.randomMode,
    burstMinSec: plan.minSec,
    burstMaxSec: plan.maxSec,
    burstDurationFloor: plan.floor,
    burstFallbackSec: plan.fallbackSec,
    poolDelayMs: Math.min(30000, Math.max(0, Math.round(Number(src.poolDelayMs ?? 2500)))),
    maxVideoAgeDays: Math.min(30, Math.max(1, Math.round(Number(src.maxVideoAgeDays ?? 7)) || 7)),
    recommendMaxAgeDays: Math.min(365, Math.max(0, Math.round(Number(src.recommendMaxAgeDays ?? 30)) || 0)),
    naturalShare: src.naturalShare === true,
    naturalText: src.naturalText !== false,
    dailyReadEnabled: src.dailyReadEnabled !== false,
    weekendRandomEnabled: src.weekendRandomEnabled !== false,
    videoSource: src.videoSource === 'recommend' ? 'recommend' : 'pool',
    filterAgeEnabled: ageEnabled,
    filterMinLikes: metrics.minLikes,
    filterMinComments: metrics.minComments,
    filterMinFavorites: metrics.minFavorites,
    filterMinShares: metrics.minShares,
    filterLikesEnabled: switches.likes,
    filterCommentsEnabled: switches.comments,
    filterFavoritesEnabled: switches.favorites,
    filterSharesEnabled: switches.shares,
    pools: src.pools && typeof src.pools === 'object' ? src.pools : {},
    banWords: (Array.isArray(src.banWords) ? src.banWords : [])
      .map((w) => String(w).trim())
      .filter(Boolean)
      .slice(0, 200),
  };
}

function persist(cfg, acc = currentAccount()) {
  const conn = require('./db').open();
  const pools = repos.listPools();
  conn.exec('BEGIN');
  try {
    conn.prepare('UPDATE accounts SET enabled = ? WHERE id = ?').run(cfg.enabled ? 1 : 0, acc.id);
    repos.syncAccountFriend(acc.id);
    // One batched upsert for every key (and one for the pool switches): the dashboard often runs
    // against a remote MySQL, where each statement costs a network round trip.
    repos.setAccountSettings(acc.id, {
      schedulePoints: cfg.schedulePoints,
      scheduleRandomMode: cfg.scheduleRandomMode || 'independent',
      burstMinSec: cfg.burstMinSec,
      burstMaxSec: cfg.burstMaxSec,
      burstDurationFloor: !!cfg.burstDurationFloor,
      burstFallbackSec: cfg.burstFallbackSec,
      poolDelayMs: cfg.poolDelayMs,
      maxVideoAgeDays: cfg.maxVideoAgeDays,
      recommendMaxAgeDays: cfg.recommendMaxAgeDays,
      naturalShare: !!cfg.naturalShare,
      naturalText: cfg.naturalText !== false,
      dailyReadEnabled: cfg.dailyReadEnabled !== false,
      weekendRandomEnabled: cfg.weekendRandomEnabled !== false,
      videoSource: cfg.videoSource,
      filterAgeEnabled: cfg.filterAgeEnabled !== false,
      filterMinLikes: cfg.filterMinLikes,
      filterMinComments: cfg.filterMinComments,
      filterMinFavorites: cfg.filterMinFavorites,
      filterMinShares: cfg.filterMinShares,
      filterLikesEnabled: cfg.filterLikesEnabled !== false,
      filterCommentsEnabled: cfg.filterCommentsEnabled !== false,
      filterFavoritesEnabled: cfg.filterFavoritesEnabled !== false,
      filterSharesEnabled: cfg.filterSharesEnabled !== false,
      banWords: cfg.banWords,
    });
    const poolEntries = {};
    for (const p of pools) {
      if (hasOwn(cfg.pools, p.name)) poolEntries[p.name] = cfg.pools[p.name] !== false;
    }
    repos.setAccountPoolsEnabled(acc.id, poolEntries, pools);
    conn.exec('COMMIT');
  } catch (e) {
    conn.exec('ROLLBACK');
    throw e;
  }
  return configFromDb(acc);
}

// "重排今日" in the unified model means "start today's schedule over".
function regenerateToday(acc) {
  const { forceNow, plan } = resetSchedule(acc);
  repos.logEvent('schedule-reset', { account: acc.label, reason: 'regenerate', forceNow, points: plan.pointCount });
  return { count: plan.totalCount, schedule: true, times: [], notes: ['已重置今天的发送计划'] };
}

function autoReadView(acc = currentAccount()) {
  const slow = slowFriendsState(acc);
  return autoRead.view(acc, { friends: slow.friends, api: slow.api });
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const LEGACY_PAGE_FILE = path.join(__dirname, 'page.html');
const APP_VERSION = require('../package.json').version;
const STATIC_MIME = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

function readFrontendHtml(name) {
  const built = path.join(PUBLIC_DIR, name);
  if (fs.existsSync(built)) return fs.readFileSync(built, 'utf8');
  if (name === 'index.html' && fs.existsSync(LEGACY_PAGE_FILE)) {
    return fs.readFileSync(LEGACY_PAGE_FILE, 'utf8');
  }
  return null;
}

function serveHtml(req, res, html) {
  const etag = '"' + crypto.createHash('sha1').update(html).digest('hex').slice(0, 16) + '"';
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'no-cache');
  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    return res.end();
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (String(req.headers['accept-encoding'] || '').includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    return res.end(zlib.gzipSync(Buffer.from(html, 'utf8')));
  }
  return res.end(html);
}

function tryServePublicAsset(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method) || !pathname.startsWith('/assets/')) return false;
  const rel = pathname.slice('/assets/'.length);
  if (!rel || rel.includes('\0') || rel.split('/').some((part) => !part || part === '.' || part === '..')) return false;
  const assetsRoot = path.resolve(PUBLIC_DIR, 'assets');
  const full = path.resolve(assetsRoot, rel);
  if (!full.startsWith(assetsRoot + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
  const ext = path.extname(full).toLowerCase();
  res.setHeader('Content-Type', STATIC_MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  if (req.method === 'HEAD') {
    res.statusCode = 200;
    res.end();
    return true;
  }
  const buf = fs.readFileSync(full);
  if (['.js', '.mjs', '.css', '.svg', '.json'].includes(ext) && String(req.headers['accept-encoding'] || '').includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.end(zlib.gzipSync(buf));
    return true;
  }
  res.end(buf);
  return true;
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(obj));
}

const DEFAULT_BODY_LIMIT = 1024 * 1024;
const LOGIN_BODY_LIMIT = 16384;
const SESSION_IMPORT_BODY_LIMIT = 2 * 1024 * 1024;

async function readJsonBody(req, limit = DEFAULT_BODY_LIMIT) {
  const declared = Number(req.headers && req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    throw Object.assign(new Error('请求内容过大'), { statusCode: 413 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > limit) {
      throw Object.assign(new Error('请求内容过大'), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  const text = size ? Buffer.concat(chunks, size).toString('utf8').trim() : '';
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw Object.assign(new Error('请求格式不正确'), { statusCode: 400 });
  }
}

const readLoginRequest = (req, limit = LOGIN_BODY_LIMIT) => readJsonBody(req, limit);

function startServer({ host = env.dashboard.host, port = env.dashboard.port, tls } = {}) {
  const tlsOptions = tls === false ? null : (tls || env.resolveDashboardTls());
  const protocol = tlsOptions ? 'https' : 'http';
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const httpAuth = require('./http-auth');
  const mcp = require('./mcp');
  const { startApiSessionRefresh } = require('./routes/api-session');
  const dockerWeb = process.env.DF_DOCKER === '1' ? require('./docker-web') : null;
  const loginWorkspace = dockerWeb ? require('./docker-login').createDockerLogin({
    onUpdated: (acc) => {
      ensureMutualAutoSync(acc, { reason: 'session-update', force: true });
      triggerAutoPrepareToday(acc, { force: true, reason: 'session-update' });
    },
  }) : null;
  const loginAccess = loginWorkspace && { canView: loginWorkspace.canView };
  dockerWeb?.loadCredentials();
  const optionalAuth = dockerWeb ? null : httpAuth.createAuth({ required: false });
  if (!dockerWeb && !optionalAuth && !httpAuth.isLoopbackHost(host)) {
    console.warn(`[dashboard] warning: listening on non-loopback host ${host} without DASH_PASSWORD authentication`);
  }
  const routeCtx = {
    send,
    readJsonBody,
    readLoginRequest,
    SESSION_IMPORT_BODY_LIMIT,
    currentAccount,
    accountFromInput,
    activeLabel,
    today,
    formatSendRow,
    settingOn,
    loginWorkspace,
    apiRefreshJobs,
    lastErrorLine,
    buildDatabasePatch,
    databaseRestartRequired,
    dataFromDb,
    statusFromDb,
    configFromDb,
    sanitize,
    persist,
    scheduleFromAccount,
    enabledFriendRows,
    ensureTodayPlan,
    triggerAutoPrepareToday,
    formatTodayPlanView,
    resetSchedule,
    regenerateToday,
    slowView,
    startSlowSession,
    stopSlowSession,
    autoReadView,
    manualSendBlocked,
    runSendJob,
    getSendJob: () => sendJob,
    startBrowserFor,
    profileDirFor,
    adoptAccountIfActiveMissing,
    readMutualCache,
    mutualSyncHours,
    mutualSyncOn,
    hasMutualSession,
    ensureMutualAutoSync,
    mutualSyncJob,
    mutualSyncJobs,
    syncMutualFriends,
    fetchDouyinWebJson,
    SHOTS_DIR,
  };
  routeCtx.startApiSessionRefresh = (acc) => startApiSessionRefresh(acc, routeCtx);
  const activeAuth = dockerWeb ? dockerWeb.getAuth() : optionalAuth;
  const handleRequest = async (req, res) => {
    const u = new URL(req.url, `${protocol}://${urlHost}`);
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (u.pathname === '/mcp' && mcp.isEnabled()) {
        await mcp.handleHttpRequest(req, res, { ...routeCtx, activeAuth, appVersion: APP_VERSION });
        return;
      }
      if (dockerWeb && (!dockerWeb.authorize(req, res) || dockerWeb.handle(req, res, loginAccess))) return;
      if (optionalAuth && !optionalAuth.authorize(req, res)) return;
      if (u.pathname === '/api/auth/me' && req.method === 'GET') {
        return send(res, 200, {
          ok: true,
          authEnabled: Boolean(activeAuth),
          authenticated: activeAuth ? activeAuth.authenticated(req) : true,
          username: activeAuth && activeAuth.authenticated(req) ? activeAuth.username : '',
          version: APP_VERSION,
        });
      }
      if (u.pathname === '/api/auth/login' && req.method === 'POST') {
        if (!activeAuth) return send(res, 200, { ok: true, authEnabled: false, username: '' });
        if (activeAuth.isRateLimited(req)) {
          return send(res, 429, { ok: false, error: '尝试次数过多，请 15 分钟后再试' });
        }
        const input = await readLoginRequest(req);
        const user = String(input.username || '').trim();
        const pass = String(input.password || '');
        if (!activeAuth.verifyCredentials(user, pass)) {
          activeAuth.recordFailure(req);
          return send(res, 401, { ok: false, error: '账号或密码不正确' });
        }
        activeAuth.clearFailures(req);
        activeAuth.setSessionCookie(req, res, { remember: Boolean(input.remember) });
        return send(res, 200, { ok: true, authEnabled: true, username: activeAuth.username });
      }
      if (u.pathname === '/api/auth/logout' && req.method === 'POST') {
        if (activeAuth) activeAuth.clearSessionCookie(req, res);
        return send(res, 200, { ok: true });
      }
      if ((u.pathname === '/login' || u.pathname === '/login/') && ['GET', 'HEAD'].includes(req.method)) {
        if (activeAuth && activeAuth.authenticated(req)) {
          res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }).end();
          return;
        }
        const rawLogin = readFrontendHtml('login.html');
        if (rawLogin) {
          return serveHtml(req, res, rawLogin.replaceAll('__APP_VERSION__', APP_VERSION));
        }
        return send(res, 404, { error: 'login page not built' });
      }
      if (loginWorkspace && u.pathname.startsWith('/api/login-workspace/')) {
        if (u.pathname === '/api/login-workspace/status' && req.method === 'GET') {
          return send(res, 200, await loginWorkspace.status(u.searchParams.get('id')));
        }
        if (u.pathname === '/api/login-workspace/qr' && req.method === 'GET') {
          const image = await loginWorkspace.qr(u.searchParams.get('id'));
          res.setHeader('Content-Type', 'image/png');
          return res.end(image);
        }
        if (u.pathname === '/api/login-workspace/export-screen' && req.method === 'GET') {
          const image = await loginWorkspace.exportScreen(u.searchParams.get('id'));
          res.setHeader('Content-Type', 'image/jpeg');
          return res.end(image);
        }
        if (req.method === 'POST') {
          const input = await readLoginRequest(req);
          if (u.pathname === '/api/login-workspace/start') {
            if (databaseRestartRequired()) return send(res, 409, { ok: false, error: '数据库后端配置已变更，请先重启应用' });
            return send(res, 202, loginWorkspace.start(input));
          }
          if (u.pathname === '/api/login-workspace/finish') {
            return send(res, 202, await loginWorkspace.finish(input.id, input.confirmUid));
          }
          if (u.pathname === '/api/login-workspace/cancel') {
            return send(res, 200, await loginWorkspace.cancel(input.id));
          }
        }
        return send(res, 404, { ok: false, error: '登录工作区接口不存在' });
      }
      if (loginWorkspace && ['/api/browser/start', '/api/screen', '/api/click', '/api/window', '/api/accounts/add-qr'].includes(u.pathname)) {
        return send(res, 409, { ok: false, error: 'Docker 部署请通过账户页的登录工作区打开浏览器' });
      }
      if (u.pathname.startsWith('/assets/dsh-pet/')) {
        const map = {
          'idle.webm': ['video/webm', 'idle.webm'],
          'look.webm': ['video/webm', 'look.webm'],
          'think.webm': ['video/webm', 'think.webm'],
          'cheer.webm': ['video/webm', 'cheer.webm'],
          'happy.webm': ['video/webm', 'happy.webm'],
          'sleep-start.webm': ['video/webm', 'sleep-start.webm'],
          'sleep-loop.webm': ['video/webm', 'sleep-loop.webm'],
          'sleep-wake.webm': ['video/webm', 'sleep-wake.webm'],
          'surprised.webm': ['video/webm', 'surprised.webm'],
          'stretch.webm': ['video/webm', 'stretch.webm'],
          'character.png': ['image/png', 'character.png'],
          'character-transparent.png': ['image/png', 'character-transparent.png'],
        };
        const hit = map[u.pathname.slice('/assets/dsh-pet/'.length)];
        if (hit) {
          const file = path.join(__dirname, 'assets', 'dsh-pet', hit[1]);
          if (!fs.existsSync(file)) return send(res, 404, { error: 'asset not found' });
          res.setHeader('Content-Type', hit[0]);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          return res.end(fs.readFileSync(file));
        }
      }
      if (tryServePublicAsset(req, res, u.pathname)) return;
      if (u.pathname === '/') {
        const pools = repos.listPools().map((p) => p.name);
        const raw = readFrontendHtml('index.html');
        if (!raw) return send(res, 500, { error: 'dashboard page not available' });
        const html = raw.replace('__POOL_NAMES__', JSON.stringify(pools)).replaceAll('__APP_VERSION__', APP_VERSION);
        return serveHtml(req, res, html);
      }
      // Every account can be deleted (the last one too). Until a new account is added the panel
      // and account-admin endpoints keep working; account-scoped data endpoints answer 409 so the
      // UI can show its empty state instead of a stack trace.
      if (u.pathname.startsWith('/api/') && !hasAccounts() && !NO_ACCOUNT_API.has(u.pathname)) {
        return send(res, 409, { ok: false, code: 'no-account', error: '还没有账户，请先在「账户」页添加账户' });
      }
      for (const handleRoute of ROUTE_HANDLERS) {
        if (await handleRoute(req, res, u, routeCtx)) return;
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      const status = e && e.statusCode ? e.statusCode : 500;
      // Discard the remaining upload without buffering it or resetting the socket before the 413 arrives.
      if (status === 413) req.resume();
      return send(res, status, { ok: false, error: e.message.split('\n')[0], ...e.detail });
    }
  };
  const server = tlsOptions ? https.createServer(tlsOptions, handleRequest) : http.createServer(handleRequest);
  if (dockerWeb) {
    dockerWeb.attach(server, loginAccess);
    server.on('close', () => loginWorkspace.stop());
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const actual = server.address().port;
      startMutualSync();
      loginWorkspace?.startTimer();
      resolve({ server, url: `${protocol}://${urlHost}:${actual}`, port: actual, protocol });
    });
  });
}

module.exports = {
  startServer, configFromDb, dataFromDb, persist, sanitize, runSendJob,
  syncFriendNamesFromMutual, syncMutualFriends, runMutualSyncTick, ensureMutualAutoSync,
};
