/**
 * @file Core panel data, schedule/config, control, manual send, browser proxy, and media routes.
 */
const fs = require('fs');
const path = require('path');
const env = require('../env');
const repos = require('../repos');
const service = require('../service');
const burstPlanner = require('../burst');
const slowMail = require('../slow-mail');

module.exports = async function handleConfigAndRuntimeRoutes(req, res, u, ctx) {
  const {
    send, readJsonBody, currentAccount, accountFromInput, today,
    dataFromDb, statusFromDb, configFromDb, sanitize, persist,
    scheduleFromAccount, enabledFriendRows, ensureTodayPlan, triggerAutoPrepareToday, formatTodayPlanView,
    resetSchedule, regenerateToday, databaseRestartRequired,
    manualSendBlocked, runSendJob, getSendJob, startBrowserFor, SHOTS_DIR,
  } = ctx;

  if (u.pathname === '/viewer' || u.pathname === '/viewer.html') {
    const file = path.join(env.ROOT, 'app', 'viewer.html');
    if (!fs.existsSync(file)) { send(res, 404, { error: 'viewer not found' }); return true; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fs.readFileSync(file));
    return true;
  }

  if (u.pathname === '/api/data') {
    send(res, 200, dataFromDb());
    return true;
  }

  if (u.pathname === '/api/status') {
    send(res, 200, await statusFromDb());
    return true;
  }

  if (u.pathname === '/api/events') {
    const limit = Math.min(200, Number(u.searchParams.get('limit')) || 40);
    send(res, 200, { events: repos.listEvents(limit) });
    return true;
  }

  if (u.pathname === '/api/send-now' && req.method === 'GET') {
    send(res, 200, { job: getSendJob() });
    return true;
  }

  if (u.pathname === '/api/send-now' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const dry = !!input.dry;
    const acc = currentAccount();
    if (slowMail.isLive(repos.getSlowMailState(acc.id))) {
      send(res, 409, { ok: false, error: '慢递进行中，先收束再手动发送' });
      return true;
    }
    const blocked = manualSendBlocked(acc, dry);
    if (blocked) { send(res, blocked.status, { ok: false, error: blocked.error }); return true; }
    runSendJob({ dry, accountLabel: acc.label }).catch(() => {});
    send(res, 202, { ok: true, job: getSendJob() });
    return true;
  }

  if (u.pathname === '/api/browser/start' && req.method === 'POST') {
    const acc = currentAccount();
    const state = await service.browserStatus(acc.port);
    if (state.up) { send(res, 200, { ok: true, already: true, url: state.url || null }); return true; }
    try {
      startBrowserFor(acc);
      repos.logEvent('browser-start', { account: acc.label });
      send(res, 200, { ok: true, started: true });
    } catch (e) {
      send(res, 500, { ok: false, error: e.message.split('\n')[0] });
    }
    return true;
  }

  if (u.pathname === '/api/screen') {
    const acc = currentAccount();
    try {
      const r = await fetch(`http://127.0.0.1:${acc.port}/screen`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) { send(res, 502, { ok: false, error: 'browser not ready' }); return true; }
      const buf = Buffer.from(await r.arrayBuffer());
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.end(buf);
    } catch (e) {
      send(res, 502, { ok: false, error: 'browser not running' });
    }
    return true;
  }

  if (u.pathname === '/api/click' && req.method === 'POST') {
    const acc = currentAccount();
    const { x, y } = await readJsonBody(req);
    try {
      const out = await fetch(`http://127.0.0.1:${acc.port}/click`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x: Math.round(x), y: Math.round(y) }),
        signal: AbortSignal.timeout(10000),
      }).then((r) => r.json());
      send(res, 200, out);
    } catch (e) {
      send(res, 502, { ok: false, error: 'browser not running' });
    }
    return true;
  }

  if (u.pathname === '/api/window' && req.method === 'POST') {
    const acc = currentAccount();
    const input = await readJsonBody(req);
    try {
      const out = await fetch(`http://127.0.0.1:${acc.port}/window`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ show: !!input.show, minimized: !!input.minimized }),
        signal: AbortSignal.timeout(10000),
      }).then((r) => r.json());
      send(res, 200, out);
    } catch (e) {
      send(res, 502, { ok: false, error: 'browser not running' });
    }
    return true;
  }

  if (u.pathname === '/api/control' && req.method === 'POST') {
    const { action } = await readJsonBody(req);
    const acc = currentAccount();
    const conn = require('../db').open();
    if (action === 'pause') {
      conn.prepare('UPDATE accounts SET enabled = 0 WHERE id = ?').run(acc.id);
      repos.logEvent('manual-pause', { account: acc.label });
    } else if (action === 'resume') {
      conn.prepare('UPDATE accounts SET enabled = 1 WHERE id = ?').run(acc.id);
      repos.logEvent('manual-resume', { account: acc.label });
    } else if (action !== 'restart') {
      send(res, 400, { ok: false, error: 'unknown action' });
      return true;
    }
    if (action === 'restart' && databaseRestartRequired()) {
      send(res, 409, { ok: false, error: '数据库后端配置已变更，请重启整个应用（不是只重启调度）' });
      return true;
    }
    const restarted = action === 'restart' ? service.restartScheduler() : { ok: true, kind: 'next-loop' };
    send(res, 200, { ok: true, action, restarted });
    return true;
  }

  if (u.pathname === '/api/config' && req.method === 'GET') {
    send(res, 200, configFromDb());
    return true;
  }

  if (u.pathname === '/api/config/copy' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const fromLabel = String(input.fromAccount || '').trim();
    if (!fromLabel) { send(res, 400, { ok: false, error: '请选择来源账户' }); return true; }
    const fromAcc = repos.getAccount(fromLabel);
    if (!fromAcc) { send(res, 404, { ok: false, error: `来源账户不存在: ${fromLabel}` }); return true; }
    const toAcc = accountFromInput({ account: input.toAccount || input.account });
    if (fromAcc.id === toAcc.id) { send(res, 400, { ok: false, error: '不能从当前账户复制到自己' }); return true; }
    const stats = repos.copyAccountConfig(fromAcc.id, toAcc.id);
    repos.logEvent('config-copy', { from: fromAcc.label, to: toAcc.label, ...stats });
    send(res, 200, { ok: true, ...stats, config: configFromDb(toAcc) });
    return true;
  }

  if (u.pathname === '/api/config' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    const cfg = sanitize(input);
    const savedCfg = persist(cfg, acc);
    // Rebuild the plan from the values just saved: no extra settings/plan round trips.
    const plan = burstPlanner.normalizeConfig({
      points: savedCfg.schedulePoints,
      minSec: savedCfg.burstMinSec,
      maxSec: savedCfg.burstMaxSec,
      floor: savedCfg.burstDurationFloor,
      fallbackSec: savedCfg.burstFallbackSec,
      weekendRandom: savedCfg.weekendRandomEnabled,
      randomMode: savedCfg.scheduleRandomMode,
    });
    const friends = enabledFriendRows(acc);
    let todayPlan = null;
    if (!slowMail.isLive(repos.getSlowMailState(acc.id))) {
      const day = today();
      const existing = savedCfg.scheduleState;
      if (input.generateToday === true || (existing && existing.day === day)) {
        todayPlan = formatTodayPlanView(acc, ensureTodayPlan(acc, {
          refreshPending: true, planOverride: plan, stateOverride: existing, friendsOverride: friends,
        }));
        savedCfg.scheduleState = todayPlan.state;
      } else {
        const nowMs = Date.now();
        todayPlan = formatTodayPlanView(acc, {
          day,
          nowMs,
          plan,
          state: burstPlanner.freshState({ day, burst: plan, nowMs, friends }),
        });
      }
      triggerAutoPrepareToday(acc, { force: true, reason: 'config-save' });
    }
    send(res, 200, { ok: true, config: savedCfg, todayPlan });
    return true;
  }

  if (u.pathname === '/api/today/plan' && req.method === 'GET') {
    const account = u.searchParams.get('account') || '';
    const acc = accountFromInput({ account });
    send(res, 200, formatTodayPlanView(acc, ensureTodayPlan(acc)));
    return true;
  }

  if (u.pathname === '/api/today/plan' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    const action = String(input.action || 'ensure');
    const day = today();
    const nowMs = Date.now();
    const plan = scheduleFromAccount(acc);
    const friends = enabledFriendRows(acc);

    if (action === 'ensure') {
      if (slowMail.isLive(repos.getSlowMailState(acc.id)) && input.refreshPending) {
        send(res, 409, { ok: false, error: '慢递进行中，先收束再重排今日计划' });
        return true;
      }
      const ensured = ensureTodayPlan(acc, { refreshPending: !!input.refreshPending, friendsOverride: friends });
      if (input.refreshPending) triggerAutoPrepareToday(acc, { force: true, reason: 'today-ensure' });
      send(res, 200, formatTodayPlanView(acc, ensured));
      return true;
    }

    if (action === 'reroll') {
      const base = Array.isArray(input.points)
        ? burstPlanner.applyCustomTodayPlan(repos.getBurstState(acc.id), input.points, { day, burst: plan, nowMs, friends })
        : ensureTodayPlan(acc, { friendsOverride: friends }).state;
      const rolled = burstPlanner.rerollTodayPlan(base, {
        day,
        burst: plan,
        nowMs,
        includeManual: !!input.includeManual,
        targetId: input.targetId || null,
        groupId: input.groupId || null,
        friends,
      });
      if (input.persist === true) {
        if (slowMail.isLive(repos.getSlowMailState(acc.id))) {
          send(res, 409, { ok: false, error: '慢递进行中，先收束再调整今日计划' });
          return true;
        }
        repos.saveBurstState(acc.id, rolled.state);
        triggerAutoPrepareToday(acc, { force: false, reason: 'today-reroll' });
      }
      send(res, 200, {
        ...formatTodayPlanView(acc, { day, nowMs, plan, state: rolled.state }),
        changed: rolled.changed,
        persisted: input.persist === true,
      });
      return true;
    }

    if (action === 'save') {
      if (slowMail.isLive(repos.getSlowMailState(acc.id))) {
        send(res, 409, { ok: false, error: '慢递进行中，先收束再调整今日计划' });
        return true;
      }
      if (!Array.isArray(input.points)) {
        send(res, 400, { ok: false, error: '缺少今日时间点列表' });
        return true;
      }
      const nextState = burstPlanner.applyCustomTodayPlan(repos.getBurstState(acc.id), input.points, { day, burst: plan, nowMs, friends });
      repos.saveBurstState(acc.id, nextState);
      repos.logEvent('schedule-today-customized', {
        account: acc.label,
        day,
        points: nextState.points.length,
        total: burstPlanner.counts(nextState).total,
      });
      triggerAutoPrepareToday(acc, { force: true, reason: 'today-save' });
      send(res, 200, { ...formatTodayPlanView(acc, { day, nowMs, plan, state: nextState }), persisted: true });
      return true;
    }

    send(res, 400, { ok: false, error: '未知操作: ' + action });
    return true;
  }

  if (u.pathname === '/api/preview' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const cfg = sanitize(input);
    const plan = burstPlanner.normalizeConfig({
      points: cfg.schedulePoints,
      minSec: cfg.burstMinSec, maxSec: cfg.burstMaxSec,
      floor: cfg.burstDurationFloor, fallbackSec: cfg.burstFallbackSec,
      weekendRandom: cfg.weekendRandomEnabled !== false,
      randomMode: cfg.scheduleRandomMode,
    });
    const est = burstPlanner.estimate(plan);
    const last = est.points[est.points.length - 1];
    const day = today();
    const nowMs = Date.now();
    const weekendActive = !!(plan.weekendRandom && burstPlanner.isWeekendDay(day));
    const weekendPlan = plan.weekendRandom
      ? { ...plan, points: burstPlanner.weekendClusters(plan) }
      : null;
    const weekendEst = weekendPlan ? burstPlanner.estimate(weekendPlan) : null;
    let todayPlan = null;
    try {
      const acc = accountFromInput(input);
      const friends = enabledFriendRows(acc);
      const stored = repos.getBurstState(acc.id);
      const sameLive = stored && stored.day === day && stored.pointsConfigKey === burstPlanner.pointsFingerprint(plan, day, friends);
      const state = sameLive
        ? burstPlanner.reconcileState(stored, { day, burst: plan, nowMs, friends })
        : burstPlanner.refreshPendingPlan(stored, { day, burst: plan, nowMs, friends });
      todayPlan = formatTodayPlanView(acc, { day, nowMs, plan, state });
    } catch (e) {}
    send(res, 200, {
      ok: true,
      mode: 'schedule',
      points: est.points,
      pointCount: plan.pointCount,
      count: est.totalCount,
      requested: est.totalCount,
      summary: burstPlanner.summary(plan),
      estimate: { perSec: est.perSec, totalMinutes: est.totalMinutes, end: last ? last.end : '' },
      weekendRandomEnabled: !!plan.weekendRandom,
      weekendActive,
      weekendPoints: weekendEst ? weekendEst.points : [],
      weekendSummary: weekendPlan ? burstPlanner.summary(weekendPlan) : '',
      todayPlan,
      times: [],
      bands: [],
      allocation: [],
      notes: [],
    });
    return true;
  }

  if (u.pathname === '/api/today/burst-reset' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    if (slowMail.isLive(repos.getSlowMailState(acc.id))) {
      send(res, 409, { ok: false, error: '慢递进行中，先收束再重置今日计划' });
      return true;
    }
    const { forceNow, plan } = resetSchedule(acc);
    repos.logEvent('schedule-reset', { account: acc.label, reason: 'manual', forceNow, points: plan.pointCount });
    triggerAutoPrepareToday(acc, { force: true, reason: 'burst-reset' });
    send(res, 200, { ok: true, forceNow });
    return true;
  }

  if (u.pathname === '/api/today/regenerate' && req.method === 'POST') {
    const acc = currentAccount();
    if (slowMail.isLive(repos.getSlowMailState(acc.id))) {
      send(res, 409, { ok: false, error: '慢递进行中，先收束再重置今日计划' });
      return true;
    }
    const out = regenerateToday(acc);
    triggerAutoPrepareToday(acc, { force: true, reason: 'regenerate' });
    send(res, 200, { ok: true, ...out });
    return true;
  }

  if (u.pathname.startsWith('/shot/')) {
    const name = decodeURIComponent(u.pathname.slice(6));
    if (!/^[\w.-]+\.png$/.test(name)) { send(res, 400, { error: 'bad name' }); return true; }
    const file = path.join(SHOTS_DIR, name);
    if (!fs.existsSync(file)) { send(res, 404, { error: 'not found' }); return true; }
    res.setHeader('Content-Type', 'image/png');
    res.end(fs.readFileSync(file));
    return true;
  }

  return false;
};
