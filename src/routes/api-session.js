/**
 * @file Pure-API session status, refresh, import, and mode routes (`/api/api-session*`).
 */
const path = require('path');
const { spawn } = require('child_process');
const env = require('../env');
const repos = require('../repos');
const apiSession = require('../api-session');

function startApiSessionRefresh(acc, ctx) {
  const {
    loginWorkspace, apiRefreshJobs, lastErrorLine, ensureMutualAutoSync, triggerAutoPrepareToday,
  } = ctx;
  if (loginWorkspace) {
    return loginWorkspace.startRefresh(acc);
  }
  const label = acc.label;
  const prevJob = apiRefreshJobs.get(label);
  if (prevJob && prevJob.running) {
    throw Object.assign(new Error('当前账户正在刷新会话，请稍候…'), { statusCode: 409 });
  }
  const job = { running: true, startedAt: new Date().toISOString(), finishedAt: null, ok: null, error: null };
  apiRefreshJobs.set(label, job);
  const child = spawn(process.execPath, [path.join(env.ROOT, 'src', 'index.js'), 'api:export', '--account', label], {
    cwd: env.ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  const collect = (chunk) => {
    output += chunk;
    if (output.length > 8000) output = output.slice(-8000);
  };
  if (child.stdout) child.stdout.on('data', collect);
  if (child.stderr) child.stderr.on('data', collect);
  child.on('error', (err) => {
    apiRefreshJobs.set(label, {
      ...job,
      running: false,
      finishedAt: new Date().toISOString(),
      ok: false,
      error: (err && err.message ? err.message : String(err)).split('\n')[0],
    });
  });
  child.on('exit', (code) => {
    apiRefreshJobs.set(label, {
      ...job,
      running: false,
      finishedAt: new Date().toISOString(),
      ok: code === 0,
      error: code === 0 ? null : (lastErrorLine(output) || `导出退出（code ${code}）`),
    });
    if (code === 0) {
      const refreshedAcc = repos.getAccount(label);
      if (refreshedAcc) {
        ensureMutualAutoSync(refreshedAcc, { reason: 'session-refresh', force: true });
        if (typeof triggerAutoPrepareToday === 'function') triggerAutoPrepareToday(refreshedAcc, { force: true, reason: 'session-refresh' });
      }
    }
  });
  child.unref();
  return { ok: true, started: true, account: label };
}

module.exports = async function handleApiSessionRoutes(req, res, u, ctx) {
  const {
    send, readJsonBody, readLoginRequest, SESSION_IMPORT_BODY_LIMIT,
    currentAccount, accountFromInput, settingOn, loginWorkspace,
    apiRefreshJobs, lastErrorLine, ensureMutualAutoSync, triggerAutoPrepareToday,
  } = ctx;

  if (u.pathname === '/api/api-session') {
    const acc = accountFromInput({ account: u.searchParams.get('account') });
    const session = apiSession.load(acc.label);
    const state = apiSession.status(session, null);
    const accountFriendEntries = repos
      .listFriends(acc.id)
      .filter((f) => f.enabled)
      .map((f) => ({ name: f.name, userid: f.userid || '', apiCapable: !!f.userid || apiSession.canSendTo(session, f.name) }));
    send(res, 200, {
      dockerLogin: !!loginWorkspace,
      ...(loginWorkspace?.accountStatus(acc, session) || {}),
      present: !!session,
      valid: state.valid,
      reason: state.reason || null,
      ageHours: state.ageHours,
      createdAt: (session && session.createdAt) || null,
      account: acc.label,
      accountName: (session && session.accountName) || acc.display_name || acc.label,
      douyinUid: apiSession.extractUid(session) || null,
      storage: (session && session._source) || null,
      friend: (session && session.friend) || null,
      defaultFriend: (session && session.friend) || repos.listEnabledFriendNames(acc.id)[0] || acc.friend,
      accountFriends: repos.listEnabledFriendNames(acc.id),
      accountFriendEntries,
      templateBytes: session?.template?.bodyB64?.length || 0,
      cookies: session ? (session.cookies || []).length : 0,
      friends: session ? (session.friends || []) : [],
      friendCount: session ? (session.friends || []).length : 0,
      hasCreateTemplate: !!(session && session.createTemplate),
      hasFeedUrl: !!(session && session.feedUrl),
      feedPaths: session && Array.isArray(session.feedPaths) ? session.feedPaths : [],
      sendMode: 'api',
      videoSource: repos.getAccountSetting(acc.id, 'videoSource', 'pool'),
      autoRefresh: settingOn('apiAutoRefresh'),
      maxAgeHours: apiSession.DEFAULT_MAX_AGE_HOURS,
      refreshJob: loginWorkspace ? loginWorkspace.getRefreshJob(acc.label) : apiRefreshJobs.get(acc.label) || null,
    });
    return true;
  }

  if (u.pathname === '/api/api-session/refresh' && req.method === 'POST') {
    if (loginWorkspace) {
      const input = await readLoginRequest(req);
      send(res, 202, startApiSessionRefresh(accountFromInput(input), ctx));
      return true;
    }
    try {
      send(res, 202, startApiSessionRefresh(currentAccount(), ctx));
    } catch (e) {
      send(res, e.statusCode || 500, { ok: false, error: e.message.split('\n')[0] });
    }
    return true;
  }

  if (u.pathname === '/api/api-session/import' && req.method === 'POST') {
    const input = await readJsonBody(req, SESSION_IMPORT_BODY_LIMIT);
    const acc = accountFromInput(input);
    let payload = input.session && typeof input.session === 'object' ? input.session : input;
    if (typeof input.raw === 'string' && input.raw.trim()) {
      try { payload = JSON.parse(input.raw); } catch (e) { send(res, 400, { ok: false, error: '会话 JSON 格式无效' }); return true; }
    }
    if (!payload || !Array.isArray(payload.cookies) || !payload.cookies.length) {
      send(res, 400, { ok: false, error: '会话 JSON 缺少有效的 cookies 数组' });
      return true;
    }
    const session = {
      ...payload,
      account: acc.label,
      accountName: acc.display_name || payload.accountName || acc.label,
      createdAt: payload.createdAt || new Date().toISOString(),
    };
    const st = loginWorkspace
      ? await loginWorkspace.importSession(acc, session, input.confirmUid)
      : apiSession.status(session, null);
    if (!loginWorkspace) apiSession.save(session, acc.label);
    repos.logEvent('api-session-import', { account: acc.label, cookies: session.cookies.length, hasTemplate: !!(session.template && session.template.bodyB64) });
    if (!loginWorkspace) ensureMutualAutoSync(acc, { reason: 'session-import', force: true });
    if (st.valid && typeof triggerAutoPrepareToday === 'function') {
      triggerAutoPrepareToday(acc, { force: true, reason: 'session-import' });
    }
    send(res, 200, { ok: true, valid: st.valid, reason: st.reason || null, cookies: session.cookies.length });
    return true;
  }

  if (u.pathname === '/api/api-session/mode' && req.method === 'POST') {
    const input = await readJsonBody(req);
    if (input.mode === 'browser') {
      send(res, 400, { ok: false, error: '已全面切换为纯 API 模式，不再支持浏览器发送' });
      return true;
    }
    const acc = accountFromInput(input);
    repos.setAccountSetting(acc.id, 'sendMode', 'api');
    repos.logEvent('send-mode', { account: acc.label, mode: 'api' });
    send(res, 200, { ok: true, mode: 'api', account: acc.label, restarted: false });
    return true;
  }

  if (u.pathname === '/api/api-session/auto-refresh' && req.method === 'POST') {
    const enabled = !!(await readJsonBody(req)).enabled;
    repos.setSetting('apiAutoRefresh', enabled ? '1' : '0');
    send(res, 200, { ok: true, enabled });
    return true;
  }

  return false;
};
module.exports.startApiSessionRefresh = startApiSessionRefresh;
