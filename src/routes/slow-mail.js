/**
 * @file Slow-mail and auto-read routes (`/api/slow/*`, `/api/auto-read*`).
 */
const repos = require('../repos');
const autoRead = require('../auto-read');

module.exports = async function handleSlowMailRoutes(req, res, u, ctx) {
  const { send, readJsonBody, currentAccount, accountFromInput, slowView, startSlowSession, stopSlowSession, autoReadView } = ctx;

  if (u.pathname === '/api/slow' && req.method === 'GET') {
    send(res, 200, { ok: true, ...slowView() });
    return true;
  }

  if (u.pathname === '/api/slow/start' && req.method === 'POST') {
    const input = await readJsonBody(req);
    send(res, 202, startSlowSession(input));
    return true;
  }

  if (u.pathname === '/api/slow/stop' && req.method === 'POST') {
    const input = await readJsonBody(req);
    send(res, 200, stopSlowSession(accountFromInput(input)));
    return true;
  }

  if (u.pathname === '/api/auto-read' && req.method === 'GET') {
    send(res, 200, autoReadView());
    return true;
  }

  if (u.pathname === '/api/auto-read' && req.method === 'POST') {
    const acc = currentAccount();
    const input = await readJsonBody(req);
    const previous = autoRead.config(acc);
    const enabled = input.enabled === undefined ? previous.enabled : input.enabled !== false;
    const rawFriends = input.friends === undefined ? previous.friends : input.friends;
    const seen = new Set();
    const friends = (Array.isArray(rawFriends) ? rawFriends : [])
      .map((f) => ({
        uid: String((f && (f.uid || f.userid)) || '').trim(),
        name: String((f && f.name) || '').trim(),
      }))
      .filter((f) => {
        if (!/^\d+$/.test(f.uid) || seen.has(f.uid)) return false;
        seen.add(f.uid);
        if (!f.name) f.name = f.uid;
        return true;
      });
    if (enabled && !friends.length) {
      send(res, 400, { ok: false, error: '开启自动已读前至少选择一位好友' });
      return true;
    }
    const clamp = (v, min, max, def) => {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n)) return def;
      return Math.min(max, Math.max(min, n));
    };
    const minSec = input.minSec !== undefined
      ? clamp(input.minSec, autoRead.MIN_SEC, autoRead.MAX_SEC, autoRead.DEFAULT_MIN_SEC)
      : clamp(input.minMin, autoRead.MIN_MIN_MIN, autoRead.MAX_MIN_MIN, autoRead.DEFAULT_MIN_MIN) * 60;
    const maxSec = input.maxSec !== undefined
      ? clamp(input.maxSec, minSec, autoRead.MAX_SEC, Math.max(minSec, autoRead.DEFAULT_MAX_SEC))
      : clamp(input.maxMin, Math.max(1, Math.round(minSec / 60)), autoRead.MAX_MIN_MIN, autoRead.DEFAULT_MAX_MIN) * 60;
    const safeMaxSec = Math.max(minSec, maxSec);
    const minMin = Math.max(1, Math.round(minSec / 60));
    const maxMin = Math.max(minMin, Math.round(safeMaxSec / 60));
    const time = (v, def) => (/^\d{1,2}:\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : def);
    const windowEnabled = input.windowEnabled === undefined ? previous.windowEnabled : !!input.windowEnabled;
    const windowStart = time(input.windowStart, previous.windowStart || autoRead.DEFAULT_WINDOW_START);
    const windowEnd = time(input.windowEnd, previous.windowEnd || autoRead.DEFAULT_WINDOW_END);
    const windowIntervalSec = input.windowIntervalSec !== undefined
      ? clamp(input.windowIntervalSec, autoRead.MIN_SEC, autoRead.MAX_SEC, autoRead.DEFAULT_WINDOW_INTERVAL_SEC)
      : clamp(input.windowIntervalMin, 1, autoRead.MAX_MIN_MIN, autoRead.DEFAULT_WINDOW_INTERVAL_MIN) * 60;
    const windowIntervalMin = Math.max(1, Math.round(windowIntervalSec / 60));
    const outside = String(input.outside || previous.outside || 'random') === 'pause' ? 'pause' : 'random';
    repos.setAccountSetting(acc.id, 'autoReadEnabled', !!enabled);
    repos.setAccountSetting(acc.id, 'autoReadFriends', friends);
    repos.setAccountSetting(acc.id, 'autoReadMinSec', minSec);
    repos.setAccountSetting(acc.id, 'autoReadMaxSec', safeMaxSec);
    repos.setAccountSetting(acc.id, 'autoReadMinMin', minMin);
    repos.setAccountSetting(acc.id, 'autoReadMaxMin', maxMin);
    repos.setAccountSetting(acc.id, 'autoReadWindowEnabled', !!windowEnabled);
    repos.setAccountSetting(acc.id, 'autoReadWindowStart', windowStart);
    repos.setAccountSetting(acc.id, 'autoReadWindowEnd', windowEnd);
    repos.setAccountSetting(acc.id, 'autoReadWindowIntervalSec', windowIntervalSec);
    repos.setAccountSetting(acc.id, 'autoReadWindowIntervalMin', windowIntervalMin);
    repos.setAccountSetting(acc.id, 'autoReadOutside', outside);
    autoRead.clearState(acc);
    repos.logEvent('auto-read-config', {
      account: acc.label,
      enabled: !!enabled,
      friends: friends.map((f) => f.name),
      friendUids: friends.map((f) => f.uid),
      minSec,
      maxSec: safeMaxSec,
      minMin,
      maxMin,
      windowEnabled: !!windowEnabled,
      windowStart,
      windowEnd,
      windowIntervalSec,
      windowIntervalMin,
      outside,
    });
    send(res, 200, autoReadView(acc));
    return true;
  }

  if (u.pathname === '/api/auto-read/now' && req.method === 'POST') {
    const acc = currentAccount();
    const result = await autoRead.tick(acc, { force: true });
    send(res, 200, { ...autoReadView(acc), ok: !!result.ok, error: result.error, result });
    return true;
  }

  return false;
};
