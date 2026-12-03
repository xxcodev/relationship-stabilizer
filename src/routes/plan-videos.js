/**
 * @file Today's planned video queue routes (`/api/today/videos*`, `/api/video-cover`).
 */
const repos = require('../repos');
const planVideos = require('../plan-videos');
const deviceProfile = require('../device-profile');

const MAX_COVER_BYTES = 4 * 1024 * 1024;

module.exports = async function handlePlanVideoRoutes(req, res, u, ctx) {
  const { send, readJsonBody, accountFromInput, ensureTodayPlan, triggerAutoPrepareToday } = ctx;

  if (u.pathname === '/api/video-cover' && req.method === 'GET') {
    const rawUrl = String(u.searchParams.get('url') || '').trim();
    if (!planVideos.isAllowedCoverUrl(rawUrl)) {
      send(res, 400, { ok: false, error: '不支持的封面地址' });
      return true;
    }
    try {
      const upstream = await fetch(rawUrl, {
        headers: {
          'user-agent': deviceProfile.userAgent(),
          referer: 'https://www.douyin.com/',
          accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (!upstream.ok) {
        send(res, 502, { ok: false, error: `封面读取失败（HTTP ${upstream.status}）` });
        return true;
      }
      const ctype = String(upstream.headers.get('content-type') || '').toLowerCase();
      if (!ctype.startsWith('image/')) {
        send(res, 502, { ok: false, error: '封面响应不是图片' });
        return true;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > MAX_COVER_BYTES) {
        send(res, 502, { ok: false, error: '封面图片过大' });
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', ctype.split(';')[0]);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.end(buf);
    } catch (e) {
      send(res, 502, { ok: false, error: '封面加载失败' });
    }
    return true;
  }

  if (u.pathname === '/api/today/videos' && req.method === 'GET') {
    const acc = accountFromInput({ account: u.searchParams.get('account') || '' });
    const ensured = ensureTodayPlan(acc);
    if (u.searchParams.get('noAuto') !== '1' && typeof triggerAutoPrepareToday === 'function') {
      triggerAutoPrepareToday(acc, { reason: 'view' });
    }
    send(res, 200, planVideos.buildQueueView(acc, ensured.state));
    return true;
  }

  if (u.pathname === '/api/today/videos/prepare' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    const scheduler = require('../scheduler');
    const cfg = scheduler.runtimeConfig(acc.label);
    const ensured = ensureTodayPlan(acc);
    const out = await planVideos.prepareVideos(acc, ensured.state, {
      cfg,
      pointId: input.pointId || null,
      poolName: String(input.pool || '').trim(),
      replaceUnlocked: Boolean(input.replaceUnlocked),
      friendFilter: String(input.friendFilter || 'all').trim() || 'all',
    });
    repos.saveBurstState(acc.id, out.state);
    repos.logEvent('plan-videos-prepare', {
      account: acc.label,
      changed: out.changed,
      fromCacheCount: out.fromCacheCount,
      replaceUnlocked: Boolean(input.replaceUnlocked),
      pool: String(input.pool || '').trim() || undefined,
    });
    const view = planVideos.buildQueueView(acc, out.state);
    if (!out.changed && out.errors.length) {
      send(res, 502, { ...view, ok: false, error: out.errors[0], changed: 0, errors: out.errors });
      return true;
    }
    send(res, 200, { ...view, changed: out.changed, fromCacheCount: out.fromCacheCount, errors: out.errors });
    return true;
  }

  if (u.pathname === '/api/today/videos/swap' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    if (!input.pointId) {
      send(res, 400, { ok: false, error: '缺少排班点位标识' });
      return true;
    }
    const scheduler = require('../scheduler');
    const cfg = scheduler.runtimeConfig(acc.label);
    const ensured = ensureTodayPlan(acc);
    try {
      const out = await planVideos.swapSlotVideo(acc, ensured.state, {
        cfg,
        pointId: input.pointId,
        slot: input.slot ?? 0,
        poolName: String(input.pool || '').trim(),
      });
      repos.saveBurstState(acc.id, out.state);
      repos.logEvent('plan-videos-swap', {
        account: acc.label,
        pointId: input.pointId,
        slot: Number(input.slot) || 0,
        awemeId: out.entry && out.entry.awemeId,
        fromCache: out.fromCache,
      });
      send(res, 200, { ...planVideos.buildQueueView(acc, out.state), fromCache: out.fromCache });
    } catch (e) {
      const code = (e && e.statusCode) || 502;
      send(res, code, { ok: false, error: (e && e.message ? e.message : String(e)).split('\n')[0] });
    }
    return true;
  }

  if (u.pathname === '/api/today/videos' && req.method === 'PATCH') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    if (!input.pointId) {
      send(res, 400, { ok: false, error: '缺少排班点位标识' });
      return true;
    }
    const ensured = ensureTodayPlan(acc);
    const out = planVideos.updateSlot(acc, ensured.state, {
      pointId: input.pointId,
      slot: input.slot ?? 0,
      friend: input.friend,
      locked: input.locked,
      clear: Boolean(input.clear),
    });
    repos.saveBurstState(acc.id, out.state);
    send(res, 200, planVideos.buildQueueView(acc, out.state));
    return true;
  }

  return false;
};
