/**
 * @file Pure scheduling core. One unified list of trigger points; each point is either a
 * fixed HH:MM or a random moment inside an HH:MM–HH:MM range, and carries its own share count.
 *
 * When a point triggers, videos are shared one at a time: the gap is drawn in [minSec, maxSec]
 * and is never shorter than the previous video's duration. Progress lives in a per-day state so
 * a restart resumes instead of replaying. No IO here — the scheduler persists the state.
 */
const planner = require('./planner');

const MAX_POINTS = 12;
const MAX_TODAY_POINTS = 240;
const DEFAULTS = {
  points: [{ mode: 'fixed', time: '12:00', count: 6 }],
  minSec: 10,
  maxSec: 50,
  floor: true,
  fallbackSec: 15,
  randomMode: 'independent',
};

// A trigger is a compact session: catching up hours later would look nothing like a person
// watching videos. Keep the catch-up small, per trigger.
const FIRST_START_GRACE_MS = 30 * 60 * 1000; // first share of a trigger: within 30 minutes
const RESUME_GRACE_MS = 10 * 60 * 1000; // later shares: within 10 minutes of nextAt
const MIN_GAP_MS = 250;

const STATUSES = ['pending', 'running', 'done', 'skipped', 'aborted'];

function intIn(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function boolOn(value, fallback = true) {
  if (value === undefined || value === null) return fallback;
  return !(value === false || value === 0 || value === '0' || value === 'false');
}

function clamp01(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(0.999999, Math.max(0, n)) : 0;
}

/**
 * One trigger point: `{mode:'fixed', time, count}` or `{mode:'random', from, to, count}`.
 * Returns null for an invalid point. A bare `{time,count}` (0.27 config) is a fixed point.
 */
function normalizePoint(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const count = intIn(raw.count, 1, 50, DEFAULTS.points[0].count);
  const random = raw.mode === 'random' || (raw.from != null && raw.to != null && raw.time == null);
  if (random) {
    const from = planner.toMin(raw.from);
    const to = planner.toMin(raw.to);
    if (from === null || to === null || from < 0 || to > 1439 || to <= from) return null;
    const out = { mode: 'random', from: planner.hm(from), to: planner.hm(to), count };
    if (raw.spread === true) out.spread = true;
    return out;
  }
  const time = planner.toMin(raw.time);
  if (time === null || time < 0 || time > 1439) return null;
  return { mode: 'fixed', time: planner.hm(time), count };
}

function pointKey(point) {
  return point && point.mode === 'random'
    ? `r:${point.from}-${point.to}`
    : `f:${point && point.time}`;
}

function pointStartMinute(point) {
  const value = point && point.mode === 'random' ? point.from : point && point.time;
  return planner.toMin(value) ?? Number.MAX_SAFE_INTEGER;
}

/** Validate, sort by start, drop duplicates and cap the list. */
function normalizePoints(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const byKey = new Map();
  for (const item of list) {
    const point = normalizePoint(item);
    if (!point) continue;
    const key = pointKey(point);
    if (!byKey.has(key)) byKey.set(key, point);
  }
  return [...byKey.values()]
    .sort((a, b) => pointStartMinute(a) - pointStartMinute(b))
    .slice(0, MAX_POINTS);
}

// Split a daily total across legacy bands in proportion to their duration.
function allocateByDuration(bands, total) {
  const target = Math.max(0, Math.min(200, Math.round(Number(total) || 0)));
  const base = bands.map(() => (target >= bands.length ? 1 : 0));
  const remaining = target - base.reduce((a, b) => a + b, 0);
  if (remaining <= 0) return base;
  const weights = bands.map((b) => Math.max(1, b.to - b.from));
  const sum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((w) => (w / sum) * remaining);
  const counts = exact.map((v) => Math.floor(v));
  let used = counts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; used < remaining && k < remaining * 2; k++) {
    counts[order[k % order.length].i] += 1;
    used++;
  }
  return bands.map((_, i) => base[i] + counts[i]);
}

/**
 * Convert settings written by 0.27 and earlier into the unified trigger list:
 * burst points -> fixed points; manual bands -> random points with the band count;
 * random bands + dailyTotal -> random points with the total split by band duration.
 */
function pointsFromLegacy({ burstPoints, burstStart, burstCount, bands, dailyTotal, mode } = {}) {
  const stored = normalizePoints(
    (Array.isArray(burstPoints) ? burstPoints : []).map((p) => ({ ...p, mode: 'fixed' }))
  );
  if (stored.length) return stored;

  const start = planner.toMin(burstStart);
  if (start !== null) {
    return [{ mode: 'fixed', time: planner.hm(start), count: intIn(burstCount, 1, 50, DEFAULTS.points[0].count) }];
  }

  const usable = (Array.isArray(bands) ? bands : [])
    .map((b) => ({
      from: Number(b && b.start_min),
      to: Number(b && b.end_min),
      min: Number(b && b.min_count) || 0,
    }))
    .filter((b) => b.from >= 0 && b.to > b.from && b.to <= 1440);
  if (!usable.length) return DEFAULTS.points.map((p) => ({ ...p }));

  const counts = mode === 'manual'
    ? usable.map((b) => Math.min(50, Math.max(0, b.min)))
    : allocateByDuration(usable, dailyTotal);
  const points = usable
    .map((b, i) => ({
      mode: 'random',
      from: planner.hm(b.from),
      to: planner.hm(b.to),
      count: Math.max(0, Math.min(50, counts[i] || 0)),
    }))
    .filter((p) => p.count > 0);
  return points.length ? points : DEFAULTS.points.map((p) => ({ ...p }));
}

function normalizeFriends(rawFriends) {
  if (!Array.isArray(rawFriends) || !rawFriends.length) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawFriends) {
    const name = typeof item === 'string' ? item.trim() : String((item && item.name) || '').trim();
    const userid = typeof item === 'string' ? '' : String((item && (item.userid || item.uid)) || '').trim();
    if (!name && !userid) continue;
    const key = userid ? `uid:${userid}` : `name:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: name || userid, userid });
  }
  return out;
}

function friendScopeKey(friend) {
  if (!friend) return '';
  const uid = String(friend.userid || friend.friendUid || '').trim();
  if (uid) return `uid:${uid}`;
  const name = String(friend.name || friend.friend || '').trim();
  return name ? `name:${name}` : '';
}

function friendsFingerprint(rawFriends) {
  const list = normalizeFriends(rawFriends);
  if (!list.length) return '';
  return list.map(friendScopeKey).sort().join(',');
}

function scopedPointKey(point) {
  const base = pointKey(point);
  const fk = friendScopeKey(point);
  return fk ? `${base}@${fk}` : base;
}

function pointMatchesEnabledFriends(point, friendList) {
  if (!point) return false;
  const uid = String(point.friendUid || '').trim();
  const name = String(point.friend || '').trim();
  if (!Array.isArray(friendList) || !friendList.length) return !uid && !name;
  if (!uid && !name) return false;
  return friendList.some((f) => (uid && f.userid && f.userid === uid) || (name && f.name === name));
}

/**
 * Clamp a raw schedule config. `points` wins; a legacy single `start`/`count` is accepted for
 * databases written by 0.26, and a missing/empty list falls back to the default trigger.
 */
function normalizeConfig(src = {}) {
  const raw = src && typeof src === 'object' ? src : {};
  let points = normalizePoints(raw.points);
  if (!points.length) {
    const start = planner.toMin(raw.start) ?? planner.toMin(DEFAULTS.points[0].time);
    points = [{ mode: 'fixed', time: planner.hm(start), count: intIn(raw.count, 1, 50, DEFAULTS.points[0].count) }];
  }
  const minSec = intIn(raw.minSec, 1, 600, DEFAULTS.minSec);
  const randomMode = raw.randomMode === 'shared' ? 'shared' : 'independent';
  return {
    points,
    pointCount: points.length,
    totalCount: points.reduce((n, p) => n + p.count, 0),
    minSec,
    maxSec: intIn(raw.maxSec, minSec, 600, Math.max(minSec, DEFAULTS.maxSec)),
    floor: boolOn(raw.floor, DEFAULTS.floor),
    fallbackSec: intIn(raw.fallbackSec, 0, 600, DEFAULTS.fallbackSec),
    weekendRandom: raw.weekendRandom === true,
    randomMode,
  };
}

/** True when `day` ('YYYY-MM-DD') falls on Saturday or Sunday in local time. */
function isWeekendDay(day) {
  const parts = String(day || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return false;
  const weekday = new Date(parts[0], parts[1] - 1, parts[2]).getDay();
  return weekday === 0 || weekday === 6;
}

const WEEKEND_CORE_BANDS = [
  { from: 10 * 60 + 15, to: 12 * 60 + 30 },
  { from: 14 * 60, to: 17 * 60 + 15 },
  { from: 19 * 60 + 45, to: 22 * 60 + 45 },
];

const WEEKEND_DENSE_BANDS = [
  { from: 10 * 60, to: 12 * 60 },
  { from: 13 * 60 + 30, to: 15 * 60 + 45 },
  { from: 16 * 60 + 30, to: 18 * 60 + 45 },
  { from: 20 * 60, to: 22 * 60 + 45 },
];

/** Local minute-of-day (0–1439) if `nowMs` falls on `day`, otherwise null. */
function localMinOnDay(day, nowMs) {
  const bounds = dayBounds(day);
  const t = Number(nowMs);
  if (!bounds || !Number.isFinite(t) || t < bounds.minMs || t > bounds.maxMs) return null;
  const d = new Date(t);
  return d.getHours() * 60 + d.getMinutes();
}

/**
 * Generate weekend trigger windows concentrated into 1–4 randomized leisure clusters
 * instead of following the fixed weekday schedule, while keeping the daily share total.
 * When `minStartMin` is provided (e.g. mid-day refresh), past bands are skipped/clipped so
 * new pending clusters are only scheduled in the future and avoid overlapping `avoidMins`.
 */
function weekendClusters(burst, random = Math.random, { minStartMin = null, avoidMins = null } = {}) {
  const b = coerce(burst);
  const total = Math.max(1, Math.min(200, b.totalCount || b.points.reduce((n, p) => n + p.count, 0) || DEFAULTS.points[0].count));
  let poolBands;
  let desiredClusters;
  if (total <= 1) {
    poolBands = WEEKEND_CORE_BANDS;
    desiredClusters = 1;
  } else if (total <= 4) {
    poolBands = WEEKEND_CORE_BANDS;
    desiredClusters = 2;
  } else if (total <= 9) {
    poolBands = WEEKEND_CORE_BANDS;
    desiredClusters = 3;
  } else {
    poolBands = WEEKEND_DENSE_BANDS;
    desiredClusters = 4;
  }
  const hasMinStart = Number.isFinite(minStartMin) && minStartMin > 0;
  let candidateBands = poolBands.map((band) => ({ from: band.from, to: band.to }));
  if (hasMinStart) {
    const floorMin = Math.min(1439, Math.max(0, Math.round(minStartMin)));
    candidateBands = candidateBands
      .map((band) => ({ from: Math.max(band.from, floorMin), to: band.to }))
      .filter((band) => band.to - band.from >= 15);
    if (!candidateBands.length) {
      if (floorMin > 23 * 60 + 40) return [];
      candidateBands = [{ from: floorMin, to: Math.min(23 * 60 + 55, floorMin + 30) }];
    }
  }
  const indices = candidateBands.map((_, i) => i);
  const targetClusters = Math.min(desiredClusters, indices.length);
  while (indices.length > targetClusters) {
    indices.splice(Math.floor(clamp01(random()) * indices.length), 1);
  }
  indices.sort((a, bIdx) => a - bIdx);
  const baseCount = Math.floor(total / indices.length);
  const countsPerCluster = indices.map(() => baseCount);
  const order = indices.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(clamp01(random()) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (let r = 0; r < total % indices.length; r++) {
    countsPerCluster[order[r]] += 1;
  }
  const avoid = Array.isArray(avoidMins) ? avoidMins.filter((m) => Number.isFinite(m)) : [];
  return indices.map((bandIdx, pos) => {
    const band = candidateBands[bandIdx];
    const spanMin = Math.min(40, Math.max(10, band.to - band.from));
    const maxOffset = Math.max(1, band.to - band.from - spanMin);
    let bestStart = band.from + Math.floor(clamp01(random()) * maxOffset);
    if (avoid.length && maxOffset > 1) {
      let bestDist = Math.min(...avoid.map((a) => Math.abs((bestStart + spanMin / 2) - a)));
      for (let attempt = 0; attempt < 8 && bestDist < 35; attempt++) {
        const cand = band.from + Math.floor(clamp01(random()) * maxOffset);
        const dist = Math.min(...avoid.map((a) => Math.abs((cand + spanMin / 2) - a)));
        if (dist > bestDist) {
          bestStart = cand;
          bestDist = dist;
        }
      }
    }
    const endMin = Math.min(1439, bestStart + spanMin);
    return {
      mode: 'random',
      from: planner.hm(bestStart),
      to: planner.hm(endMin),
      count: Math.min(50, Math.max(1, countsPerCluster[pos])),
    };
  });
}

/** Active trigger list for `day`: weekend clusters on Sat/Sun when enabled, else `burst.points`. */
function resolveDayPoints(day, burst, random = Math.random) {
  const b = coerce(burst);
  if (b.weekendRandom && isWeekendDay(day)) return weekendClusters(b, random);
  return b.points.map((p) => ({ ...p }));
}

/** Local epoch ms of a fixed time on `day` ('YYYY-MM-DD'). */
function startAt(day, timeHm) {
  const minute = planner.toMin(timeHm);
  const parts = String(day || '').split('-').map(Number);
  if (minute === null || minute < 0 || minute > 1439 || parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return new Date(parts[0], parts[1] - 1, parts[2], Math.floor(minute / 60), minute % 60, 0, 0).getTime();
}

/** The actual moment a trigger fires: the fixed time, or a random second inside the range. */
function resolveTriggerAt(day, point, random = Math.random) {
  if (!point || point.mode !== 'random') return startAt(day, point && point.time);
  const from = startAt(day, point.from);
  const to = startAt(day, point.to);
  if (from === null || to === null) return null;
  return from + Math.round(clamp01(random()) * Math.max(0, to - from));
}

/** Earliest possible moment of a trigger (used by the reset button). */
function earliestTriggerAt(day, point) {
  if (point && point.mode === 'random') return startAt(day, point.from);
  return startAt(day, point && point.time);
}

function pointsFingerprint(burst, day = null, friends = null) {
  const b = burst || {};
  const points = Array.isArray(b.points) ? b.points : [];
  const list = points
    .map((p) => (p.mode === 'random' ? `r:${p.from}-${p.to}x${p.count}${p.spread ? ':s' : ''}` : `f:${p.time}x${p.count}`))
    .join(',');
  const parts = [list];
  if (b.weekendRandom) parts.push(`w:${day && isWeekendDay(day) ? 1 : 0}`);
  const fKey = friendsFingerprint(friends);
  if (fKey) parts.push(`fr:${fKey}`);
  if (b.randomMode === 'shared') parts.push('rm:shared');
  return parts.join('|');
}

function fingerprint(burst, day = null, friends = null) {
  const b = burst || {};
  const base = [pointsFingerprint(b, day, friends), b.minSec, b.maxSec, b.floor ? 1 : 0, b.fallbackSec];
  return base.join('|');
}

/**
 * Gap before the next share:
 * - draw uniformly in [minSec, maxSec];
 * - when the floor is on, never shorter than the previous video's duration plus `bufferSec`
 *   (the "慢递" mode uses a 5s buffer so the recipient can finish the clip);
 * - an unknown duration falls back to `fallbackSec` (0 disables the floor for that round).
 * `floored` tells the caller the video length overrode the configured range (for logs/UI).
 */
function gapMs({ minSec = DEFAULTS.minSec, maxSec = DEFAULTS.maxSec, fallbackSec = DEFAULTS.fallbackSec, bufferSec = 0, floor = true, prevDurationMs = 0, random = Math.random } = {}) {
  const lo = Math.max(1, Math.round(Number(minSec) || DEFAULTS.minSec));
  const hi = Math.max(lo, Math.round(Number(maxSec) || lo));
  const pick = clamp01(random());
  const baseMs = Math.round((lo + pick * (hi - lo)) * 1000);
  const measured = Math.max(0, Math.round(Number(prevDurationMs) || 0));
  const bufferMs = Math.round(Math.max(0, Math.min(600, Number(bufferSec) || 0)) * 1000);
  const referenceMs = (measured > 0 ? measured : Math.round(Math.max(0, Number(fallbackSec) || 0) * 1000)) + bufferMs;
  const applied = floor ? Math.max(baseMs, referenceMs) : baseMs;
  return {
    gapMs: Math.max(MIN_GAP_MS, applied),
    baseMs,
    referenceMs,
    durationMs: measured,
    bufferMs,
    floored: !!floor && referenceMs > baseMs,
  };
}

// Derived fields: active = first unsettled trigger (points.length when the day is over).
function settleState(state) {
  const points = Array.isArray(state.points) ? state.points : [];
  const active = points.findIndex((p) => p && (p.status === 'pending' || p.status === 'running'));
  state.active = active < 0 ? points.length : active;
  state.sent = points.reduce((n, p) => n + (Number(p && p.sent) || 0), 0);
  if (state.active >= points.length) state.status = 'done';
  else if (state.sent > 0) state.status = 'running';
  else state.status = 'pending';
  return state;
}

function clockHm(ms) {
  const d = new Date(Number(ms));
  if (!Number.isFinite(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function clockHms(ms) {
  const d = new Date(Number(ms));
  if (!Number.isFinite(d.getTime())) return '';
  return `${clockHm(ms)}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function dayBounds(day) {
  const minMs = startAt(day, '00:00');
  const endMinMs = startAt(day, '23:59');
  if (minMs === null || endMinMs === null) return null;
  return { minMs, maxMs: endMinMs + 59999 };
}

function pointOrigin(cfgPoint, weekendMode = false) {
  if (cfgPoint && ['fixed', 'random', 'weekend', 'temp'].includes(cfgPoint.origin)) return cfgPoint.origin;
  if (weekendMode) return 'weekend';
  return cfgPoint && cfgPoint.mode === 'random' ? 'random' : 'fixed';
}

function spreadMinutesInRange(fromHm, toHm, count, random = Math.random) {
  const lo = planner.toMin(fromHm);
  const hi = planner.toMin(toHm);
  const n = Math.max(1, Math.min(50, Math.round(Number(count) || 1)));
  if (lo === null || hi === null || hi <= lo) return [];
  const span = hi - lo;
  if (n === 1) return [lo + Math.floor(clamp01(random()) * (span + 1))];
  if (span < n) return Array.from({ length: n }, (_, i) => Math.min(1439, lo + i));
  const maxMinGap = Math.floor(span / (n + 1));
  const gap = Math.max(1, Math.min(8, maxMinGap));
  const slack = span - (n - 1) * gap;
  const cuts = Array.from({ length: n }, () => Math.floor(clamp01(random()) * (slack + 1))).sort((a, b) => a - b);
  const out = [];
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const delta = cuts[i] - prev;
    prev = cuts[i];
    const base = i === 0 ? lo + delta : out[i - 1] + gap + delta;
    out.push(Math.min(hi, base));
  }
  return out;
}

function freshPoint(day, cfgPoint, random, opts = {}) {
  const at = opts.at != null ? opts.at : resolveTriggerAt(day, cfgPoint, random);
  const idx = opts.index != null ? opts.index : 0;
  const origin = pointOrigin(cfgPoint, !!opts.weekendMode);
  const friendName = String((opts.friend && opts.friend.name) || (cfgPoint && cfgPoint.friend) || '').trim();
  const friendUid = String((opts.friend && opts.friend.userid) || (cfgPoint && cfgPoint.friendUid) || '').trim();
  const out = {
    id: (cfgPoint && cfgPoint.id) || opts.id || `${pointKey(cfgPoint)}#${idx}`,
    mode: cfgPoint.mode,
    origin,
    manual: !!(cfgPoint && cfgPoint.manual),
    time: cfgPoint.time,
    from: cfgPoint.from,
    to: cfgPoint.to,
    origTime: (cfgPoint && cfgPoint.origTime) || (cfgPoint.mode === 'fixed' ? cfgPoint.time : undefined),
    count: cfgPoint.count,
    sent: 0,
    status: 'pending',
    startAt: at,
    nextAt: at,
    lastAt: null,
    lastDurationMs: 0,
    lastTitle: '',
    lastError: '',
  };
  if (friendName) {
    out.friend = friendName;
    if (friendUid) out.friendUid = friendUid;
  }
  if (cfgPoint && cfgPoint.groupId) out.groupId = String(cfgPoint.groupId);
  if (cfgPoint && cfgPoint.spread) out.spread = true;
  return out;
}

function expandCfgPoints(day, dayPoints, random, { weekendMode = false, usedIds = new Set(), friends = null, randomMode = 'independent' } = {}) {
  const friendList = normalizeFriends(friends);
  const lanes = friendList.length ? friendList : [null];
  const shared = randomMode === 'shared';
  const out = [];

  dayPoints.forEach((cfgPoint, index) => {
    const baseKey = pointKey(cfgPoint);
    const isSpread = Boolean(cfgPoint && cfgPoint.mode === 'random' && cfgPoint.spread === true);
    const sharedMins = isSpread && shared ? spreadMinutesInRange(cfgPoint.from, cfgPoint.to, cfgPoint.count, random) : null;
    const sharedAt = !isSpread && shared && cfgPoint.mode === 'random' ? resolveTriggerAt(day, cfgPoint, random) : null;

    lanes.forEach((friendObj, fIdx) => {
      const fk = friendObj ? friendScopeKey(friendObj) : '';
      const keyPrefix = fk ? `${baseKey}@${fk}` : baseKey;
      const groupId = fk ? `${baseKey}@${fk}` : baseKey;
      if (isSpread) {
        const mins = sharedMins || spreadMinutesInRange(cfgPoint.from, cfgPoint.to, cfgPoint.count, random);
        mins.forEach((m, subIdx) => {
          let id = `${keyPrefix}#${index}_${subIdx}`;
          while (usedIds.has(id)) id += '_n';
          usedIds.add(id);
          const at = startAt(day, planner.hm(m));
          out.push(freshPoint(day, {
            ...cfgPoint,
            count: 1,
            groupId,
            spread: true,
          }, random, { id, index: out.length, weekendMode, at, friend: friendObj }));
        });
        return;
      }
      let id = `${keyPrefix}#${index}${friendObj ? '_' + fIdx : ''}`;
      while (usedIds.has(id)) id += '_n';
      usedIds.add(id);
      const at = sharedAt != null ? sharedAt : undefined;
      out.push(freshPoint(day, cfgPoint, random, { id, index, weekendMode, at, friend: friendObj }));
    });
  });
  return sortPointsByStart(out).slice(0, MAX_TODAY_POINTS);
}

/** Fresh day state: every configured trigger waiting for its moment. */
function freshState({ day, burst, nowMs, random = Math.random, friends = null }) {
  const b = coerce(burst);
  const weekendMode = !!(b && b.weekendRandom && isWeekendDay(day));
  const dayPoints = resolveDayPoints(day, b, random);
  return settleState({
    day,
    mode: 'schedule',
    weekendMode,
    customized: false,
    configKey: fingerprint(b, day, friends),
    pointsConfigKey: pointsFingerprint(b, day, friends),
    points: expandCfgPoints(day, dayPoints, random, { weekendMode, friends, randomMode: b.randomMode }),
    active: 0,
    status: 'pending',
    sent: 0,
    lastAt: null,
    lastDurationMs: 0,
    lastTitle: '',
    lastError: '',
    updatedAt: new Date(nowMs).toISOString(),
  });
}

/** Explicit "重新开始今天": clear the day; if the first trigger already started, start it now. */
function resetPlan({ day, burst, nowMs, random = Math.random, friends = null }) {
  const state = freshState({ day, burst, nowMs, random, friends });
  const first = state.points[0];
  const earliest = first ? earliestTriggerAt(day, first) : null;
  if (first && earliest !== null && nowMs >= earliest) {
    first.startAt = nowMs;
    first.nextAt = nowMs;
  }
  return state;
}

/**
 * 0.26 stored a flat single-point state ({start, count, sent, nextAt, status}) with no
 * `points` list. Converting it keeps the day's progress instead of resetting to a fresh plan,
 * which would replay a finished schedule.
 */
function migrateLegacyState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state.points)) return state;
  if (state.mode !== 'burst' && state.mode !== 'schedule') return state;
  if (!state.day) return state;
  const time = typeof state.start === 'string' ? state.start : null;
  if (!time) return state;
  const sent = Math.max(0, Math.round(Number(state.sent) || 0));
  const count = Math.max(1, Math.round(Number(state.count) || 1));
  const oldStatus = String(state.status || 'pending');
  let status = 'pending';
  if (oldStatus === 'done') status = 'done';
  else if (oldStatus === 'skipped') status = 'skipped';
  else if (oldStatus === 'aborted') status = 'aborted';
  else if (sent > 0) status = 'running';
  const point = {
    mode: 'fixed',
    time,
    count,
    sent,
    status,
    startAt: Number(state.startAt) > 0 ? Number(state.startAt) : null,
    nextAt: Number(state.nextAt) > 0 ? Number(state.nextAt) : null,
    lastAt: state.lastAt == null ? null : Number(state.lastAt),
    lastDurationMs: Math.max(0, Math.round(Number(state.lastDurationMs) || 0)),
    lastTitle: String(state.lastTitle || ''),
    lastError: String(state.lastError || ''),
  };
  return {
    day: state.day,
    mode: 'schedule',
    configKey: '',
    points: [point],
    active: 0,
    status: 'pending',
    sent,
    lastAt: point.lastAt,
    lastDurationMs: point.lastDurationMs,
    lastTitle: point.lastTitle,
    lastError: point.lastError,
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : new Date(0).toISOString(),
  };
}

function samePoints(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch (e) {
    return false;
  }
}

function sortPointsByStart(points) {
  return [...points].sort((a, b) => {
    const ta = Number(a && a.startAt) || 0;
    const tb = Number(b && b.startAt) || 0;
    if (ta !== tb) return ta - tb;
    const da = a && a.status === 'done' ? 0 : 1;
    const db = b && b.status === 'done' ? 0 : 1;
    return da - db;
  });
}

function reconcileRunningPoint(prev, burst, nowMs, rekeyed) {
  const point = { ...prev };
  const sent = Math.max(0, Math.round(Number(point.sent) || 0));
  point.sent = sent;
  point.count = Math.max(1, Math.round(Number(point.count) || 1));
  if (point.status === 'done') {
    point.count = Math.max(sent, point.count);
    point.nextAt = null;
    return point;
  }
  if (sent >= point.count) {
    point.status = 'done';
    point.count = Math.max(sent, point.count);
    point.nextAt = null;
    return point;
  }
  if (point.status !== 'pending' && point.status !== 'running') {
    point.nextAt = null;
    return point;
  }
  if (point.status === 'pending' && sent === 0) {
    point.nextAt = point.startAt;
    return point;
  }
  point.status = 'running';
  if (rekeyed) {
    const gap = gapMs({
      minSec: burst.minSec, maxSec: burst.maxSec, floor: burst.floor,
      fallbackSec: burst.fallbackSec, prevDurationMs: point.lastDurationMs,
    });
    const anchor = Number(point.lastAt) > 0 ? Number(point.lastAt) : nowMs;
    point.nextAt = Math.max(Math.round(anchor + gap.gapMs), nowMs);
  }
  if (!(Number(point.nextAt) > 0)) point.nextAt = Math.max(point.startAt, nowMs);
  return point;
}

function pointMatchesLane(point, friendObj) {
  if (!point || typeof point !== 'object') return false;
  if (!friendObj) return !point.friend && !point.friendUid;
  const uid = String(point.friendUid || '').trim();
  const name = String(point.friend || '').trim();
  if (uid && friendObj.userid) return uid === String(friendObj.userid).trim();
  return Boolean(name && name === String(friendObj.name || '').trim());
}

/**
 * Rebuild today's pending points from a newly saved config while keeping triggers that
 * already ran (done / running / aborted / system-skipped) intact.
 */
function refreshPendingPlan(existingState, { day, burst, nowMs, random = Math.random, friends = null } = {}) {
  const b = coerce(burst);
  const base = migrateLegacyState(existingState);
  if (!base || typeof base !== 'object' || base.day !== day || !Array.isArray(base.points)) {
    return freshState({ day, burst: b, nowMs, random, friends });
  }
  const weekendActive = !!(b.weekendRandom && isWeekendDay(day));
  const friendList = normalizeFriends(friends);
  const lanes = friendList.length ? friendList : [null];
  const preserved = base.points
    .filter((p) => p
      && pointMatchesEnabledFriends(p, friendList)
      && (p.status === 'done'
        || p.status === 'running'
        || p.status === 'aborted'
        || (!weekendActive && p.status === 'skipped' && !p.skippedByUser)
        || (weekendActive && p.status === 'skipped' && Number(p.sent) > 0)))
    .map((p) => reconcileRunningPoint(p, b, nowMs, true));
  const usedIds = new Set(preserved.map((p) => p.id).filter(Boolean));
  const preservedNonSpreadKeys = new Set(
    preserved.filter((p) => !p.spread).map((p) => scopedPointKey(p))
  );
  const preservedSpreadCounts = new Map();
  preserved.forEach((p) => {
    if (!p.spread) return;
    const gk = scopedPointKey(p);
    preservedSpreadCounts.set(gk, (preservedSpreadCounts.get(gk) || 0) + 1);
  });
  const freshPoints = [];
  if (weekendActive) {
    // Only generate future weekend clusters for the remaining daily quota per lane so saving config
    // mid-day never stacks clusters in the past or on top of already-settled clusters.
    const nowMin = localMinOnDay(day, nowMs);
    const minStartMin = nowMin !== null ? Math.min(23 * 60 + 45, nowMin + 5) : null;
    const shared = b.randomMode === 'shared';
    const sharedByQuota = new Map();
    lanes.forEach((friendObj, fIdx) => {
      const lanePreserved = preserved.filter((p) => pointMatchesLane(p, friendObj));
      const usedCount = lanePreserved.reduce((n, p) => n + Math.max(0, Number(p.count) || 0), 0);
      const remaining = Math.max(0, b.totalCount - usedCount);
      if (remaining <= 0) return;
      const avoidMins = lanePreserved
        .map((p) => localMinOnDay(day, p.startAt))
        .filter((m) => m !== null);
      let laneClusters;
      if (shared) {
        if (!sharedByQuota.has(remaining)) {
          const clusters = weekendClusters({ ...b, totalCount: remaining }, random, { minStartMin, avoidMins });
          sharedByQuota.set(remaining, clusters.map((cfg) => ({
            cfg,
            at: resolveTriggerAt(day, cfg, random),
          })));
        }
        laneClusters = sharedByQuota.get(remaining);
      } else {
        laneClusters = weekendClusters({ ...b, totalCount: remaining }, random, { minStartMin, avoidMins }).map((cfg) => ({
          cfg,
          at: undefined,
        }));
      }
      const fk = friendObj ? friendScopeKey(friendObj) : '';
      laneClusters.forEach(({ cfg, at }, index) => {
        const sk = fk ? `${pointKey(cfg)}@${fk}` : pointKey(cfg);
        let id = `${sk}#${index}${friendObj ? '_' + fIdx : ''}`;
        while (usedIds.has(id)) id += '_n';
        usedIds.add(id);
        freshPoints.push(freshPoint(day, cfg, random, {
          id, index, weekendMode: true, at, friend: friendObj,
        }));
      });
    });
  } else {
    const dayPoints = resolveDayPoints(day, b, random);
    dayPoints.forEach((cfgPoint) => {
      const baseKey = pointKey(cfgPoint);
      const shared = b.randomMode === 'shared';
      const isSpread = Boolean(cfgPoint.mode === 'random' && cfgPoint.spread);
      const sharedMins = isSpread && shared ? spreadMinutesInRange(cfgPoint.from, cfgPoint.to, cfgPoint.count, random) : null;
      const sharedAt = !isSpread && shared && cfgPoint.mode === 'random' ? resolveTriggerAt(day, cfgPoint, random) : null;
      lanes.forEach((friendObj) => {
        const fk = friendObj ? friendScopeKey(friendObj) : '';
        const sk = fk ? `${baseKey}@${fk}` : baseKey;
        if (isSpread) {
          const have = preservedSpreadCounts.get(sk) || 0;
          const need = Math.max(0, cfgPoint.count - have);
          if (need > 0) {
            if (sharedMins) {
              sharedMins.slice(0, need).forEach((m, subIdx) => {
                let id = `${sk}#${have + subIdx}`;
                while (usedIds.has(id)) id += '_n';
                usedIds.add(id);
                freshPoints.push(freshPoint(day, { ...cfgPoint, count: 1, groupId: sk, spread: true }, random, {
                  id, weekendMode: false, at: startAt(day, planner.hm(m)), friend: friendObj,
                }));
              });
            } else {
              freshPoints.push(...expandCfgPoints(day, [{ ...cfgPoint, count: need }], random, {
                weekendMode: false, usedIds, friends: friendObj ? [friendObj] : null, randomMode: b.randomMode,
              }));
            }
          }
          return;
        }
        if (preservedNonSpreadKeys.has(sk)) return;
        if (sharedAt != null) {
          let id = `${sk}#0`;
          while (usedIds.has(id)) id += '_n';
          usedIds.add(id);
          freshPoints.push(freshPoint(day, cfgPoint, random, {
            id, weekendMode: false, at: sharedAt, friend: friendObj,
          }));
        } else {
          freshPoints.push(...expandCfgPoints(day, [cfgPoint], random, {
            weekendMode: false, usedIds, friends: friendObj ? [friendObj] : null, randomMode: b.randomMode,
          }));
        }
      });
    });
  }
  const merged = sortPointsByStart([...preserved, ...freshPoints]).slice(0, MAX_TODAY_POINTS);
  const next = settleState({
    ...base,
    day,
    mode: 'schedule',
    weekendMode: weekendActive,
    customized: false,
    configKey: fingerprint(b, day, friends),
    pointsConfigKey: pointsFingerprint(b, day, friends),
    points: merged,
    updatedAt: new Date(nowMs).toISOString(),
  });
  return next;
}

/**
 * Merge stored state with the current config.
 * - new day / missing state / old flat state -> fresh plan
 * - customized today plans (user dragged/adjusted points) stay locked unless long-term points or friends changed
 * - triggers match by fixed time or random range (scoped per friend when enabled friends exist)
 * - a random trigger keeps the moment chosen earlier today; only new triggers roll again
 * - settled triggers (done/skipped/aborted) stay settled; the reset button replays the day
 * - when nothing changed the stored revision (updatedAt) is preserved so the scheduler can
 *   detect an external reset
 */
function reconcileState(state, { day, burst, nowMs, random = Math.random, friends = null }) {
  const b = coerce(burst);
  state = migrateLegacyState(state);
  if (!state || typeof state !== 'object' || state.day !== day || !Array.isArray(state.points)) {
    return freshState({ day, burst: b, nowMs, random, friends });
  }
  const key = fingerprint(b, day, friends);
  const pKey = pointsFingerprint(b, day, friends);
  const rekeyed = state.configKey !== key;
  const weekendActive = !!(b && b.weekendRandom && isWeekendDay(day));
  const friendList = normalizeFriends(friends);
  const lanes = friendList.length ? friendList : [null];
  const laneCount = lanes.length;

  if (state.customized) {
    const basePKey = pointsFingerprint(b, day, null);
    const legacyCustomMatch = friendList.length <= 1 && state.pointsConfigKey === basePKey;
    if (state.pointsConfigKey && state.pointsConfigKey !== pKey && !legacyCustomMatch) {
      return refreshPendingPlan(state, { day, burst: b, nowMs, random, friends });
    }
    const kept = friendList.length
      ? state.points.filter((p) => !p || (!p.friend && !p.friendUid) || pointMatchesEnabledFriends(p, friendList))
      : state.points.filter((p) => !p || (!p.friend && !p.friendUid));
    const points = kept.map((p) => reconcileRunningPoint(p, b, nowMs, rekeyed));
    const next = {
      ...state,
      mode: 'schedule',
      weekendMode: weekendActive,
      customized: true,
      configKey: key,
      pointsConfigKey: pKey,
      points,
      updatedAt: new Date(nowMs).toISOString(),
    };
    settleState(next);
    if (!rekeyed
      && samePoints(state.points, points)
      && state.active === next.active
      && state.status === next.status
      && state.sent === next.sent) {
      next.updatedAt = state.updatedAt;
    }
    return next;
  }

  if (weekendActive) {
    if (!state.weekendMode || (state.pointsConfigKey && state.pointsConfigKey !== pKey)) {
      return refreshPendingPlan(state, { day, burst: b, nowMs, random, friends });
    }
    const kept = [];
    for (const prev of state.points) {
      if (!prev || typeof prev !== 'object') continue;
      const isLegacy = !prev.friend && !prev.friendUid;
      if (friendList.length) {
        if (!isLegacy && !pointMatchesEnabledFriends(prev, friendList)) continue;
      } else if (!isLegacy) {
        continue;
      }
      let point = reconcileRunningPoint(prev, b, nowMs, rekeyed);
      if (friendList.length && isLegacy) {
        const firstFriend = friendList[0];
        point = {
          ...point,
          friend: firstFriend.name,
          ...(firstFriend.userid ? { friendUid: firstFriend.userid } : {}),
        };
        if (Array.isArray(point.plannedVideos)) {
          point.plannedVideos = point.plannedVideos.map((v) => (
            v && Number(v.slot) >= point.sent && v.status !== 'sent'
              ? { ...v, friend: firstFriend.name, friendUid: firstFriend.userid || '' }
              : v
          ));
        }
      }
      kept.push(point);
    }
    const needsRebuild = !kept.length || lanes.some((friendObj) => {
      const lanePts = kept.filter((p) => pointMatchesLane(p, friendObj));
      if (!lanePts.length) return true;
      const laneTotal = lanePts.reduce((n, p) => n + Math.max(0, Number(p.count) || 0), 0);
      const pendingPts = lanePts.filter((p) => p.status === 'pending');
      if (laneTotal > b.totalCount && pendingPts.length) return true;
      // Self-heal overlapping past-time pending + skipped weekend ghosts left over from earlier builds.
      const skippedPts = lanePts.filter((p) => p.status === 'skipped' && Number(p.sent) === 0);
      if (pendingPts.length && skippedPts.length) {
        return pendingPts.some((pp) => skippedPts.some((sp) => (
          Number(pp.startAt) > 0 && Number(sp.startAt) > 0 && Math.abs(Number(pp.startAt) - Number(sp.startAt)) <= 30 * 60 * 1000
        )));
      }
      return false;
    });
    if (needsRebuild) {
      return refreshPendingPlan({ ...state, points: kept }, { day, burst: b, nowMs, random, friends });
    }
    const sortedPoints = sortPointsByStart(kept).slice(0, MAX_TODAY_POINTS);
    const next = {
      ...state,
      mode: 'schedule',
      weekendMode: true,
      configKey: key,
      pointsConfigKey: pKey,
      points: sortedPoints,
      updatedAt: new Date(nowMs).toISOString(),
    };
    settleState(next);
    if (!rekeyed
      && samePoints(state.points, sortedPoints)
      && state.active === next.active
      && state.status === next.status
      && state.sent === next.sent) {
      next.updatedAt = state.updatedAt;
    }
    return next;
  }

  const byScopedKey = new Map();
  const byBaseKey = new Map();
  for (const point of state.points) {
    if (!point || typeof point !== 'object') continue;
    const sk = scopedPointKey(point);
    const bk = pointKey(point);
    if (!byScopedKey.has(sk)) byScopedKey.set(sk, []);
    byScopedKey.get(sk).push(point);
    if (!point.friend && !point.friendUid) {
      if (!byBaseKey.has(bk)) byBaseKey.set(bk, []);
      byBaseKey.get(bk).push(point);
    }
  }
  const targetPoints = b.points;
  const usedIds = new Set();
  const points = [];
  const shared = b.randomMode === 'shared';

  targetPoints.forEach((cfgPoint, index) => {
    const bk = pointKey(cfgPoint);
    const isSpread = Boolean(cfgPoint.mode === 'random' && cfgPoint.spread);
    const sharedMins = isSpread && shared ? spreadMinutesInRange(cfgPoint.from, cfgPoint.to, cfgPoint.count, random) : null;
    const sharedAt = !isSpread && shared && cfgPoint.mode === 'random' ? resolveTriggerAt(day, cfgPoint, random) : null;

    lanes.forEach((friendObj, fIdx) => {
      const fk = friendObj ? friendScopeKey(friendObj) : '';
      const sk = fk ? `${bk}@${fk}` : bk;
      // Legacy pre-swimlane state (points with no friend) can be adopted by the first lane on upgrade.
      const list = (byScopedKey.get(sk) && byScopedKey.get(sk).length)
        ? byScopedKey.get(sk)
        : (fIdx === 0 && byBaseKey.get(bk) ? byBaseKey.get(bk) : []);

      if (isSpread) {
        const groupId = `${sk}#${index}`;
        const matched = [];
        while (list.length && matched.length < cfgPoint.count) {
          matched.push(list.shift());
        }
        const extraImmutable = [];
        while (list.length) {
          const extra = list.shift();
          if (extra && (extra.status === 'done' || extra.status === 'running' || extra.status === 'aborted')) {
            extraImmutable.push(extra);
          }
        }
        const keep = [...matched, ...extraImmutable];
        keep.forEach((prev) => {
          const sent = Math.max(0, Math.round(Number(prev.sent) || 0));
          const prevCount = Math.max(1, Math.round(Number(prev.count) || 0));
          let id = prev.id || `${sk}#${index}`;
          while (usedIds.has(id)) id += '_n';
          usedIds.add(id);
          const point = {
            ...prev,
            id,
            groupId: prev.groupId || groupId,
            spread: true,
            mode: cfgPoint.mode,
            origin: prev.origin || pointOrigin(cfgPoint, weekendActive),
            manual: !!prev.manual,
            time: cfgPoint.time,
            from: cfgPoint.from,
            to: cfgPoint.to,
            count: prev.status === 'done' ? Math.max(sent, prevCount) : 1,
            sent,
            startAt: Number(prev.startAt) > 0 ? Number(prev.startAt) : resolveTriggerAt(day, cfgPoint, random),
            nextAt: Number(prev.nextAt) > 0 ? Number(prev.nextAt) : 0,
            lastDurationMs: Math.max(0, Math.round(Number(prev.lastDurationMs) || 0)),
            lastError: String(prev.lastError || ''),
          };
          if (friendObj) {
            const adoptingLegacy = !prev.friend;
            point.friend = friendObj.name;
            if (friendObj.userid) point.friendUid = friendObj.userid;
            if (adoptingLegacy && Array.isArray(point.plannedVideos)) {
              point.plannedVideos = point.plannedVideos.map((v) => (
                v && Number(v.slot) >= sent && v.status !== 'sent'
                  ? { ...v, friend: friendObj.name, friendUid: friendObj.userid || '' }
                  : v
              ));
            }
          }
          points.push(reconcileRunningPoint(point, b, nowMs, rekeyed));
        });
        const need = Math.max(0, cfgPoint.count - keep.length);
        if (need > 0) {
          const mins = sharedMins
            ? sharedMins.slice(keep.length, keep.length + need)
            : spreadMinutesInRange(cfgPoint.from, cfgPoint.to, need, random);
          mins.forEach((m, subIdx) => {
            const at = startAt(day, planner.hm(m));
            let id = `${sk}#${index}_${keep.length + subIdx}`;
            while (usedIds.has(id)) id += '_n';
            usedIds.add(id);
            points.push(freshPoint(day, { ...cfgPoint, count: 1, groupId, spread: true }, random, {
              id,
              at: at !== null ? at : resolveTriggerAt(day, cfgPoint, random),
              index,
              weekendMode: weekendActive,
              friend: friendObj,
            }));
          });
        }
        return;
      }

      const prev = list.shift();
      if (!prev) {
        let id = `${sk}#${index}${friendObj ? '_' + fIdx : ''}`;
        while (usedIds.has(id)) id += '_n';
        usedIds.add(id);
        points.push(freshPoint(day, cfgPoint, random, {
          id, index, weekendMode: weekendActive, at: sharedAt != null ? sharedAt : undefined, friend: friendObj,
        }));
        return;
      }
      const sent = Math.max(0, Math.round(Number(prev.sent) || 0));
      const prevCount = Math.max(1, Math.round(Number(prev.count) || 0));
      let id = prev.id || `${sk}#${index}`;
      while (usedIds.has(id)) id += '_n';
      usedIds.add(id);
      const point = {
        ...prev,
        id,
        mode: cfgPoint.mode,
        origin: prev.origin || pointOrigin(cfgPoint, weekendActive),
        manual: !!prev.manual,
        time: cfgPoint.time,
        from: cfgPoint.from,
        to: cfgPoint.to,
        count: prev.status === 'done' ? Math.max(sent, prevCount) : cfgPoint.count,
        sent,
        startAt: Number(prev.startAt) > 0 ? Number(prev.startAt) : resolveTriggerAt(day, cfgPoint, random),
        nextAt: Number(prev.nextAt) > 0 ? Number(prev.nextAt) : 0,
        lastDurationMs: Math.max(0, Math.round(Number(prev.lastDurationMs) || 0)),
        lastError: String(prev.lastError || ''),
      };
      if (friendObj) {
        const adoptingLegacy = !prev.friend;
        point.friend = friendObj.name;
        if (friendObj.userid) point.friendUid = friendObj.userid;
        if (adoptingLegacy && Array.isArray(point.plannedVideos)) {
          point.plannedVideos = point.plannedVideos.map((v) => (
            v && Number(v.slot) >= sent && v.status !== 'sent'
              ? { ...v, friend: friendObj.name, friendUid: friendObj.userid || '' }
              : v
          ));
        }
      }
      points.push(reconcileRunningPoint(point, b, nowMs, rekeyed));
    });
  });

  // Preserve settled (done/running/aborted) points from edited rules only for still-enabled friends;
  // disabled friends have their swimlane cleaned up completely (send logs remain in history).
  for (const leftoverList of byScopedKey.values()) {
    for (const extra of leftoverList) {
      if (!extra || (extra.status !== 'done' && extra.status !== 'running' && extra.status !== 'aborted')) continue;
      if (!pointMatchesEnabledFriends(extra, friendList)) continue;
      if (extra.id && usedIds.has(extra.id)) continue;
      if (extra.id) usedIds.add(extra.id);
      points.push(reconcileRunningPoint(extra, b, nowMs, rekeyed));
    }
  }

  const sortedPoints = sortPointsByStart(points).slice(0, MAX_TODAY_POINTS);
  const next = {
    ...state,
    mode: 'schedule',
    weekendMode: weekendActive,
    configKey: key,
    pointsConfigKey: pKey,
    points: sortedPoints,
    updatedAt: new Date(nowMs).toISOString(),
  };
  settleState(next);
  if (!rekeyed
    && samePoints(state.points, sortedPoints)
    && state.active === next.active
    && state.status === next.status
    && state.sent === next.sent) {
    next.updatedAt = state.updatedAt;
  }
  return next;
}

/**
 * Re-roll random/weekend pending points for today. Preserves points adjusted manually by
 * the user unless `includeManual` is true or `targetId` specifically targets one point.
 */
function rerollTodayPlan(state, { day, burst, nowMs = Date.now(), includeManual = false, targetId = null, groupId = null, random = Math.random, friends = null } = {}) {
  const b = coerce(burst);
  const base = reconcileState(state, { day, burst: b, nowMs, random, friends });
  let changed = 0;

  // First pre-compute evenly jittered timestamps for grouped spread random points
  const spreadGroups = new Map();
  base.points.forEach((p, idx) => {
    if (!p || p.status !== 'pending' || !p.spread || !(p.from && p.to)) return;
    if (targetId) return;
    const isRange = (p.mode === 'random' || p.origin === 'random' || p.origin === 'weekend');
    if (!isRange) return;
    const fk = friendScopeKey(p);
    const gk = p.groupId || (fk ? `r:${p.from}-${p.to}@${fk}` : `r:${p.from}-${p.to}`);
    if (groupId && gk !== groupId && `r:${p.from}-${p.to}` !== groupId) return;
    if (!includeManual && p.manual) return;
    if (!spreadGroups.has(gk)) spreadGroups.set(gk, { from: p.from, to: p.to, indices: [] });
    spreadGroups.get(gk).indices.push(idx);
  });

  const spreadNewAt = new Map();
  for (const grp of spreadGroups.values()) {
    const mins = spreadMinutesInRange(grp.from, grp.to, grp.indices.length, random);
    grp.indices.forEach((ptIdx, k) => {
      const m = mins[k];
      if (m === undefined) return;
      const at = startAt(day, planner.hm(m));
      if (at !== null) spreadNewAt.set(ptIdx, at);
    });
  }

  const points = base.points.map((p, idx) => {
    if (!p || p.status !== 'pending') return p;
    const isRange = !!(p.from && p.to && (p.mode === 'random' || p.origin === 'random' || p.origin === 'weekend'));
    if (!isRange) return p;
    if (spreadNewAt.has(idx)) {
      const at = spreadNewAt.get(idx);
      changed += 1;
      return {
        ...p,
        mode: 'random',
        manual: false,
        startAt: at,
        nextAt: at,
      };
    }
    if (targetId && p.id !== targetId) return p;
    if (groupId && (p.groupId || scopedPointKey(p)) !== groupId && `r:${p.from}-${p.to}` !== groupId) return p;
    if (!targetId && !includeManual && p.manual) return p;
    if (p.spread && !targetId) return p;
    const at = resolveTriggerAt(day, { mode: 'random', from: p.from, to: p.to }, random);
    if (at === null) return p;
    changed += 1;
    return {
      ...p,
      mode: 'random',
      manual: false,
      startAt: at,
      nextAt: at,
    };
  });
  const sorted = sortPointsByStart(points);
  const next = settleState({
    ...base,
    customized: Boolean(base.customized || changed > 0),
    configKey: fingerprint(b, day, friends),
    pointsConfigKey: pointsFingerprint(b, day, friends),
    points: sorted,
    updatedAt: new Date(nowMs).toISOString(),
  });
  return { state: next, changed };
}

/**
 * Persist user-adjusted today triggers (time changes, range drags, splits, temp points, skips)
 * while keeping already running/done/aborted points protected from overwrite.
 */
function applyCustomTodayPlan(existingState, incomingPoints, { day, burst, nowMs = Date.now(), friends = null } = {}) {
  const b = coerce(burst);
  const bounds = dayBounds(day);
  if (!bounds) throw new Error('无效日期');
  const base = migrateLegacyState(existingState);
  const sameDay = base && typeof base === 'object' && base.day === day && Array.isArray(base.points);
  const prevPoints = sameDay ? base.points : [];
  const prevById = new Map();
  prevPoints.forEach((p) => { if (p && p.id) prevById.set(String(p.id), p); });

  const immutable = [];
  const handledPrevIds = new Set();
  prevPoints.forEach((p) => {
    if (p && (p.status === 'done' || p.status === 'running' || p.status === 'aborted')) {
      immutable.push(reconcileRunningPoint(p, b, nowMs, false));
      if (p.id) handledPrevIds.add(String(p.id));
    }
  });

  const editable = [];
  const usedIds = new Set(immutable.map((p) => p.id).filter(Boolean));
  const rawList = Array.isArray(incomingPoints) ? incomingPoints : [];
  rawList.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const rawId = item.id ? String(item.id) : '';
    if (rawId && handledPrevIds.has(rawId)) return;
    const prev = rawId ? prevById.get(rawId) : null;

    let at = Number(item.startAt);
    const hmInput = item.timeHm || (item.mode !== 'random' ? item.time : '') || '';
    const hmMin = planner.toMin(hmInput);
    const hmNormalized = hmMin !== null ? planner.hm(hmMin) : '';
    const atValid = Number.isFinite(at) && at >= bounds.minMs && at <= bounds.maxMs;
    if (hmNormalized && (!atValid || clockHm(at) !== hmNormalized)) {
      const parsed = startAt(day, hmNormalized);
      if (parsed !== null) at = parsed;
    } else if (!atValid) {
      const fallbackHm = prev ? clockHm(prev.startAt) : '';
      const parsed = fallbackHm ? startAt(day, fallbackHm) : null;
      at = parsed !== null ? parsed : bounds.minMs;
    }
    at = Math.max(bounds.minMs, Math.min(bounds.maxMs, Math.round(at)));

    const from = planner.toMin(item.from) !== null ? planner.hm(planner.toMin(item.from)) : (prev && prev.from) || undefined;
    const to = planner.toMin(item.to) !== null ? planner.hm(planner.toMin(item.to)) : (prev && prev.to) || undefined;
    const hasRange = !!(from && to && planner.toMin(to) > planner.toMin(from));
    const origin = ['fixed', 'random', 'weekend', 'temp'].includes(item.origin)
      ? item.origin
      : (prev && prev.origin) || (hasRange ? 'random' : 'fixed');
    const mode = hasRange && origin !== 'fixed' && origin !== 'temp' ? 'random' : 'fixed';
    const time = mode === 'fixed' ? clockHm(at) : undefined;
    const origTime = item.origTime || (prev && prev.origTime) || (origin === 'fixed' ? (item.time || clockHm(at)) : undefined);
    const count = intIn(item.count, 1, 50, prev ? prev.count : DEFAULTS.points[0].count);
    const skipped = item.status === 'skipped' || item.skippedByUser === true;
    const skippedByUser = skipped && (item.skippedByUser === true || item.lastError === 'manual-skip' || !prev || prev.status !== 'skipped' || !!prev.skippedByUser);
    const lastError = skipped
      ? (skippedByUser ? 'manual-skip' : String((prev && prev.lastError) || item.lastError || 'manual-skip'))
      : '';
    const manual = Boolean(
      item.manual
      || origin === 'temp'
      || (prev && prev.manual)
      || (prev && Math.abs((Number(prev.startAt) || 0) - at) >= 60000)
    );

    const spread = Boolean(mode === 'random' && (item.spread || (prev && prev.spread)));
    const groupId = item.groupId
      ? String(item.groupId)
      : (prev && prev.groupId ? prev.groupId : (hasRange && spread ? `r:${from}-${to}` : undefined));

    let id = rawId || `pt_${index}_${at}`;
    while (usedIds.has(id)) id += '_n';
    usedIds.add(id);

    const prevPlanned = prev && Array.isArray(prev.plannedVideos)
      ? prev.plannedVideos.filter((v) => v && Number.isInteger(Number(v.slot)) && Number(v.slot) >= 0 && Number(v.slot) < count)
      : undefined;
    const friendName = String(item.friend || (prev && prev.friend) || '').trim();
    const friendUid = String(item.friendUid || (prev && prev.friendUid) || '').trim();

    editable.push({
      id,
      groupId,
      spread,
      mode,
      origin,
      manual,
      time,
      from: hasRange ? from : undefined,
      to: hasRange ? to : undefined,
      origTime,
      count,
      sent: 0,
      status: skipped ? 'skipped' : 'pending',
      skippedByUser,
      startAt: at,
      nextAt: skipped ? null : at,
      lastAt: null,
      lastDurationMs: 0,
      lastTitle: '',
      lastError,
      ...(friendName ? { friend: friendName, ...(friendUid ? { friendUid } : {}) } : {}),
      ...(prevPlanned && prevPlanned.length ? { plannedVideos: prevPlanned } : {}),
    });
  });

  const combined = sortPointsByStart([...immutable, ...editable]).slice(0, MAX_TODAY_POINTS);
  const weekendMode = sameDay ? !!base.weekendMode : !!(b.weekendRandom && isWeekendDay(day));
  return settleState({
    ...(sameDay ? base : {}),
    day,
    mode: 'schedule',
    weekendMode,
    customized: true,
    configKey: fingerprint(b, day, friends),
    pointsConfigKey: pointsFingerprint(b, day, friends),
    points: combined,
    updatedAt: new Date(nowMs).toISOString(),
  });
}

function avgPerSec(burst) {
  const b = coerce(burst);
  const avg = Math.round((b.minSec + b.maxSec) / 2);
  return Math.max(1, b.floor ? Math.max(avg, b.fallbackSec) : avg);
}

function expandPointPreview(point, burst, day) {
  const perSec = avgPerSec(burst);
  const count = Math.max(1, Math.min(50, Math.round(Number(point && point.count) || 1)));
  const fallbackMs = day ? (earliestTriggerAt(day, point) || Date.now()) : Date.now();
  const baseAt = Number(point && point.startAt) > 0 ? Number(point.startAt) : fallbackMs;
  const items = Array.from({ length: count }, (_, idx) => {
    const atMs = baseAt + idx * perSec * 1000;
    return {
      index: idx + 1,
      atMs,
      hm: clockHms(atMs),
      exact: idx === 0,
    };
  });
  const endAt = baseAt + count * perSec * 1000;
  return {
    perSec,
    startAt: baseAt,
    endAt,
    startHm: clockHm(baseAt),
    endHm: clockHm(endAt),
    items,
  };
}

/** Counts used by results, logs and the dashboard hint. */
function counts(state) {
  const points = state && Array.isArray(state.points) ? state.points : [];
  const total = points.reduce((n, p) => n + (Number(p && p.count) || 0), 0);
  const sent = points.reduce((n, p) => n + (Number(p && p.sent) || 0), 0);
  const statuses = points.reduce((acc, p) => {
    const status = p && STATUSES.includes(p.status) ? p.status : 'pending';
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, {});
  return {
    points: points.length,
    total,
    sent,
    done: statuses.done || 0,
    skipped: statuses.skipped || 0,
    aborted: statuses.aborted || 0,
    unsettled: (statuses.pending || 0) + (statuses.running || 0),
  };
}

// Accept either a raw config or an already normalized one.
function coerce(burst) {
  const b = burst && typeof burst === 'object' ? burst : {};
  return Array.isArray(b.points) ? b : normalizeConfig(b);
}

function triggerLabel(point) {
  if (!point) return '';
  return point.mode === 'random' ? `${point.from}–${point.to} 随机` : point.time;
}

/** Human readable one-liner shared by the dashboard preview, logs and the AI snapshot. */
function summary(burst) {
  const b = coerce(burst);
  const points = b.points.map((p) => `${triggerLabel(p)}×${p.count}`).join('、');
  const floor = b.floor ? '，且不短于上一条视频时长' : '';
  return `每天 ${b.points.length} 个触发点（${points}），间隔 ${b.minSec}–${b.maxSec} 秒${floor}`;
}

function addMinutesHm(timeHm, minutes) {
  const start = planner.toMin(timeHm);
  if (start === null) return '';
  const value = (start + Math.max(0, Math.round(Number(minutes) || 0))) % 1440;
  return planner.hm(value);
}

/** Rough duration per trigger, assuming the fallback length when the floor is on. */
function estimate(burst) {
  const b = coerce(burst);
  const avgSec = Math.round((b.minSec + b.maxSec) / 2);
  const perSec = Math.max(1, b.floor ? Math.max(avgSec, b.fallbackSec) : avgSec);
  const points = b.points.map((p) => {
    const minutes = Math.ceil((p.count * perSec) / 60);
    return {
      mode: p.mode,
      time: p.time,
      from: p.from,
      to: p.to,
      label: triggerLabel(p),
      count: p.count,
      minutes,
      // For a random trigger this is the latest possible end (range end + duration).
      end: addMinutesHm(p.mode === 'random' ? p.to : p.time, minutes),
    };
  });
  const totalCount = b.points.reduce((n, p) => n + p.count, 0);
  const totalMinutes = points.reduce((n, p) => n + p.minutes, 0);
  return { perSec, totalCount, totalMinutes, points };
}

module.exports = {
  DEFAULTS,
  MAX_POINTS,
  MAX_TODAY_POINTS,
  FIRST_START_GRACE_MS,
  RESUME_GRACE_MS,
  MIN_GAP_MS,
  STATUSES,
  normalizePoint,
  normalizePoints,
  normalizeFriends,
  friendScopeKey,
  friendsFingerprint,
  pointsFromLegacy,
  normalizeConfig,
  startAt,
  resolveTriggerAt,
  earliestTriggerAt,
  spreadMinutesInRange,
  pointsFingerprint,
  fingerprint,
  gapMs,
  settleState,
  freshState,
  migrateLegacyState,
  resetPlan,
  refreshPendingPlan,
  reconcileState,
  rerollTodayPlan,
  applyCustomTodayPlan,
  expandPointPreview,
  avgPerSec,
  clockHm,
  clockHms,
  counts,
  summary,
  estimate,
  triggerLabel,
  addMinutesHm,
  isWeekendDay,
  weekendClusters,
  resolveDayPoints,
};
