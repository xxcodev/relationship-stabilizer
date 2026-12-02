/**
 * @file Account management routes (`/api/accounts*`).
 */
const repos = require('../repos');
const service = require('../service');
const apiSession = require('../api-session');
const scheduleConfig = require('../schedule');

module.exports = async function handleAccountRoutes(req, res, u, ctx) {
  const {
    send, readJsonBody, currentAccount, activeLabel,
    databaseRestartRequired, profileDirFor, adoptAccountIfActiveMissing,
    startBrowserFor, readMutualCache, ensureMutualAutoSync,
    loginWorkspace, fetchDouyinWebJson,
  } = ctx;

  if (u.pathname === '/api/accounts/add' && req.method === 'POST') {
    if (databaseRestartRequired()) { send(res, 409, { ok: false, error: '数据库后端配置已变更，请先重启应用再添加账户' }); return true; }
    const input = await readJsonBody(req);
    const name = String(input.name || '').trim().slice(0, 40);
    if (!name) { send(res, 400, { ok: false, error: '账户名称不能为空' }); return true; }
    if (repos.getAccount(name)) { send(res, 409, { ok: false, error: `账户「${name}」已存在` }); return true; }
    const ports = repos.listAccounts().map((a) => Number(a.port));
    const port = Number(input.port) || (ports.length ? Math.max(9333, ...ports) + 1 : 9334);
    const profileDir = profileDirFor(name);
    const acc = repos.upsertAccount({ label: name, profileDir, port, friend: '', enabled: false });
    repos.updateAccountDisplayName(acc.id, name);
    repos.replaceBands(acc.id, [
      { name: '早间', startMin: 9 * 60, endMin: 12 * 60, minCount: 1, maxCount: 2 },
      { name: '下午', startMin: 14 * 60, endMin: 18 * 60, minCount: 2, maxCount: 4 },
      { name: '晚间', startMin: 20 * 60, endMin: 23 * 60, minCount: 2, maxCount: 4 },
    ]);
    const friend = String(input.friend || '').trim();
    if (friend) repos.addFriend(acc.id, friend);
    repos.seedAccountDefaults(acc.id);
    adoptAccountIfActiveMissing(acc);
    repos.logEvent('account-add', { label: acc.label, port: acc.port });
    const restarted = service.restartScheduler();
    send(res, 200, { ok: true, account: { label: acc.label, name, port: acc.port }, restarted });
    return true;
  }

  if (u.pathname === '/api/accounts/rename' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = input.label ? repos.getAccount(String(input.label)) : currentAccount();
    if (!acc) { send(res, 404, { ok: false, error: '账户不存在' }); return true; }
    const name = String(input.name || '').trim().slice(0, 40);
    if (!name) { send(res, 400, { ok: false, error: '名称不能为空' }); return true; }
    repos.updateAccountDisplayName(acc.id, name);
    repos.logEvent('account-rename', { label: acc.label, name });
    send(res, 200, { ok: true, label: acc.label, name });
    return true;
  }

  if (u.pathname === '/api/accounts/enable' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = input.label ? repos.getAccount(String(input.label)) : currentAccount();
    if (!acc) { send(res, 404, { ok: false, error: '账户不存在' }); return true; }
    repos.setAccountEnabled(acc.id, input.enabled !== false);
    repos.logEvent(input.enabled === false ? 'account-pause' : 'account-resume', { label: acc.label });
    // each scheduler child re-reads its account state on the next loop; avoid restarting all accounts
    send(res, 200, { ok: true, label: acc.label, enabled: input.enabled !== false, restarted: false });
    return true;
  }

  if (u.pathname === '/api/accounts/add-qr' && req.method === 'POST') {
    if (databaseRestartRequired()) { send(res, 409, { ok: false, error: '数据库后端配置已变更，请先重启应用再添加账户' }); return true; }
    const input = await readJsonBody(req);
    const wanted = String(input.name || '').trim().slice(0, 40);
    const existing = repos.listAccounts();
    let name = wanted;
    if (!name) {
      let n = existing.length + 1;
      do { name = `新账户${n++}`; } while (repos.listAccounts().some((a) => a.display_name === name || a.label === name));
    }
    let label = name;
    let suffix = 2;
    while (repos.getAccount(label)) label = `${name}-${suffix++}`;
    const ports = existing.map((a) => Number(a.port));
    const port = Number(input.port) || (ports.length ? Math.max(9333, ...ports) + 1 : 9334);
    const profileDir = profileDirFor(label);
    const acc = repos.upsertAccount({ label, profileDir, port, friend: '', enabled: false });
    repos.updateAccountDisplayName(acc.id, name);
    repos.replaceBands(acc.id, [
      { name: '早间', startMin: 9 * 60, endMin: 12 * 60, minCount: 1, maxCount: 2 },
      { name: '下午', startMin: 14 * 60, endMin: 18 * 60, minCount: 2, maxCount: 4 },
      { name: '晚间', startMin: 20 * 60, endMin: 23 * 60, minCount: 2, maxCount: 4 },
    ]);
    const friend = String(input.friend || '').trim();
    if (friend) repos.addFriend(acc.id, friend);
    repos.seedAccountDefaults(acc.id);
    adoptAccountIfActiveMissing(acc);
    repos.logEvent('account-add-qr', { label: acc.label, port: acc.port, mode: process.env.DF_APP_BRIDGE_URL ? 'electron' : 'external' });
    let mode = 'external';
    if (process.env.DF_APP_BRIDGE_URL) {
      try {
        const br = await fetch(`${process.env.DF_APP_BRIDGE_URL}/qr-login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-bridge-token': process.env.DF_APP_BRIDGE_TOKEN || '',
          },
          body: JSON.stringify({ label: acc.label, name: wanted || acc.display_name || acc.label, friend, isNew: true }),
          signal: AbortSignal.timeout(5000),
        });
        const bd = await br.json().catch(() => ({}));
        if (!br.ok || !bd.ok) throw new Error(bd.error || `HTTP ${br.status}`);
        mode = 'electron';
      } catch (e) {
        send(res, 502, { ok: false, error: '打开应用内扫码窗口失败：' + e.message });
        return true;
      }
    } else {
      try { startBrowserFor(acc); } catch (e) {}
    }
    const restarted = service.restartScheduler();
    send(res, 200, {
      ok: true,
      mode,
      account: { label: acc.label, name, port: acc.port, profile: acc.profile_dir },
      restarted,
    });
    return true;
  }

  if (u.pathname === '/api/accounts/qr-status' && req.method === 'GET') {
    const label = String(u.searchParams.get('label') || '').trim();
    if (!label) { send(res, 400, { ok: false, error: '缺少 label' }); return true; }
    const acc = repos.getAccount(label);
    let bridgeState = null;
    if (process.env.DF_APP_BRIDGE_URL) {
      try {
        const br = await fetch(`${process.env.DF_APP_BRIDGE_URL}/qr-status?label=${encodeURIComponent(label)}`, {
          headers: { 'x-bridge-token': process.env.DF_APP_BRIDGE_TOKEN || '' },
          signal: AbortSignal.timeout(3000),
        });
        if (br.ok) bridgeState = await br.json();
      } catch (e) {}
    }
    const sess = apiSession.load(label);
    const nickname = (bridgeState && bridgeState.nickname) || (sess && sess.accountName) || (acc && acc.display_name) || '';
    const hasCookies = Boolean((bridgeState && bridgeState.hasCookies) || (sess && Array.isArray(sess.cookies) && sess.cookies.length));
    if (hasCookies && acc && !readMutualCache(label)) {
      ensureMutualAutoSync(acc, { reason: 'qr-login', force: true });
    }
    send(res, 200, {
      ok: true,
      label,
      status: (bridgeState && bridgeState.status) || (hasCookies ? 'done' : 'waiting'),
      nickname,
      accountName: (acc && acc.display_name) || nickname || label,
      hasCookies,
      hasFeed: Boolean((bridgeState && bridgeState.hasFeed) || (sess && sess.feedUrl)),
      hasSearch: Boolean((bridgeState && bridgeState.hasSearch) || (sess && sess.searchUrl)),
      error: (bridgeState && bridgeState.error) || '',
    });
    return true;
  }

  if ((u.pathname === '/api/accounts' && req.method === 'DELETE') || (u.pathname === '/api/accounts/delete' && req.method === 'POST')) {
    const input = await readJsonBody(req);
    const label = String(input.label || u.searchParams.get('label') || '').trim();
    if (!label) { send(res, 400, { ok: false, error: '缺少账户标识' }); return true; }
    loginWorkspace?.assertIdle(label);
    let out;
    try {
      out = repos.deleteAccount(label);
    } catch (e) {
      send(res, 400, { ok: false, error: e.message });
      return true;
    }
    if (!out.deleted) { send(res, 404, { ok: false, error: '账户不存在' }); return true; }
    apiSession.clearAccount(out.label, { uid: out.douyinUid });
    if (process.env.DF_APP_BRIDGE_URL) {
      await fetch(`${process.env.DF_APP_BRIDGE_URL}/clear-partition`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-token': process.env.DF_APP_BRIDGE_TOKEN || '',
        },
        body: JSON.stringify({ label: out.label }),
        signal: AbortSignal.timeout(2000),
      }).catch(() => {});
    }
    repos.logEvent('account-delete', { label: out.label, name: out.name, nextActive: out.nextActive });
    const restarted = service.restartScheduler();
    send(res, 200, {
      ok: true,
      deleted: out.label,
      name: out.name,
      active: out.nextActive || null,
      noAccount: repos.listAccounts().length === 0,
      restarted,
    });
    return true;
  }

  if (u.pathname === '/api/accounts/detect-name' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = input.label ? repos.getAccount(String(input.label)) : currentAccount();
    if (!acc) { send(res, 404, { ok: false, error: '账户不存在' }); return true; }
    const session = apiSession.load(acc.label);
    if (!session || !Array.isArray(session.cookies) || !session.cookies.length) {
      send(res, 200, { ok: true, loggedIn: false, reason: '没有可用的纯 API 会话，请先在「配置 → 05 高级与维护」导入或刷新会话' });
      return true;
    }
    let profile = null;
    try {
      const j = await fetchDouyinWebJson(session, '/aweme/v1/web/user/profile/self/?device_platform=webapp&aid=6383&channel=channel_pc_web&publish_video_strategy_type=2&source=channel_pc_web', { timeoutMs: 8000 });
      profile = { status: j.status_code, nickname: j.user && j.user.nickname, uid: j.user && j.user.uid, error: j.status_msg };
    } catch (e) {
      send(res, 200, { ok: true, loggedIn: false, reason: '纯 API 读取登录状态失败：' + e.message.split('\n')[0] });
      return true;
    }
    if (!profile || profile.status !== 0 || !profile.nickname) {
      send(res, 200, { ok: true, loggedIn: false, reason: profile && profile.error ? profile.error : '会话未登录或已过期' });
      return true;
    }
    const auto = !acc.display_name || /^新账户/.test(acc.display_name) || acc.display_name === acc.label;
    let renamed = false;
    if (auto) {
      repos.updateAccountDisplayName(acc.id, profile.nickname);
      renamed = true;
      repos.logEvent('account-detected', { label: acc.label, nickname: profile.nickname, uid: profile.uid });
    }
    send(res, 200, {
      ok: true,
      loggedIn: true,
      nickname: profile.nickname,
      uid: profile.uid,
      renamed,
      label: acc.label,
      accountName: repos.getAccount(acc.label).display_name || acc.label,
    });
    return true;
  }

  if (u.pathname === '/api/accounts/switch' && req.method === 'POST') {
    const { label } = await readJsonBody(req);
    const target = repos.getAccount(String(label || ''));
    if (!target) { send(res, 404, { ok: false, error: `没有账户 ${label}` }); return true; }
    const from = currentAccount().label;
    repos.setSetting('activeAccount', target.label);
    repos.logEvent('account-switch', { from, to: target.label });
    ensureMutualAutoSync(target, { reason: 'switch' });
    // all accounts schedule independently; switching only changes what the panel displays
    send(res, 200, { ok: true, active: target.label, restarted: false });
    return true;
  }

  if (u.pathname === '/api/accounts') {
    const rows = require('../db').open().prepare('SELECT * FROM accounts ORDER BY id').all();
    const sendCounts = repos.countSendsByAccount();
    const accounts = rows.map((a) => {
      const settings = repos.listEffectiveAccountSettings(a.id);
      const sched = scheduleConfig.fromAccount(a, settings);
      const enabledFriends = repos.listEnabledFriendNames(a.id);
      return {
        id: a.id,
        label: a.label,
        name: a.display_name || a.label,
        port: a.port,
        friend: enabledFriends[0] || a.friend,
        friends: enabledFriends,
        enabled: !!a.enabled,
        profile: a.profile_dir,
        points: sched.pointCount,
        dailyTotal: sched.totalCount,
        sends: sendCounts[a.id] || 0,
        ...loginWorkspace?.accountStatus(a),
      };
    });
    const activeAcc = repos.getAccount(activeLabel()) || repos.getAccount(null);
    send(res, 200, {
      accounts,
      active: activeAcc ? activeAcc.label : null,
      noAccount: accounts.length === 0,
      dockerLogin: Boolean(loginWorkspace),
    });
    return true;
  }

  return false;
};
