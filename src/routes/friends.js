/**
 * @file Friend roster & mutual-friends sync routes (`/api/friends*`, `/api/accounts/mutual-friends`).
 */
const repos = require('../repos');

module.exports = async function handleFriendRoutes(req, res, u, ctx) {
  const {
    send, readJsonBody, currentAccount, ensureTodayPlan, triggerAutoPrepareToday,
    readMutualCache, mutualSyncHours, mutualSyncOn, hasMutualSession,
    ensureMutualAutoSync, mutualSyncJob, mutualSyncJobs, syncMutualFriends,
  } = ctx;

  const syncTodayForFriends = (acc) => {
    try {
      if (typeof ensureTodayPlan === 'function') ensureTodayPlan(acc);
      if (typeof triggerAutoPrepareToday === 'function') triggerAutoPrepareToday(acc, { force: true, reason: 'friends-change' });
    } catch (e) {}
  };

  if (u.pathname === '/api/friends' && req.method === 'GET') {
    const acc = currentAccount();
    send(res, 200, { account: acc.label, accountName: acc.display_name || acc.label, friends: repos.listFriends(acc.id) });
    return true;
  }

  if (u.pathname === '/api/friends' && req.method === 'POST') {
    const acc = currentAccount();
    const input = await readJsonBody(req);
    const name = String(input.name || '').trim();
    const userid = String(input.userid || '').trim();
    if (!name) { send(res, 400, { ok: false, error: '好友昵称不能为空' }); return true; }
    try {
      if (userid) repos.upsertFriendByUid(acc.id, name, userid);
      else repos.addFriend(acc.id, name);
    } catch (e) {
      send(res, 409, { ok: false, error: e.message });
      return true;
    }
    repos.logEvent('friend-add', { account: acc.label, name, userid: userid || undefined });
    syncTodayForFriends(acc);
    send(res, 200, { ok: true, friends: repos.listFriends(acc.id) });
    return true;
  }

  if (u.pathname === '/api/friends/batch' && req.method === 'POST') {
    const acc = currentAccount();
    const input = await readJsonBody(req);
    const list = Array.isArray(input.friends) ? input.friends : [];
    if (!list.length) { send(res, 400, { ok: false, error: '没有可添加的好友' }); return true; }
    const out = repos.batchAddFriends(acc.id, list);
    repos.logEvent('friend-batch-add', { account: acc.label, added: out.added, failed: out.failed });
    syncTodayForFriends(acc);
    send(res, 200, { ok: true, ...out });
    return true;
  }

  if (u.pathname === '/api/friends' && req.method === 'PATCH') {
    const acc = currentAccount();
    const input = await readJsonBody(req);
    const enabled = input.enabled !== false;
    const idNum = Number(input.id);
    if (Number.isInteger(idNum) && idNum > 0) {
      repos.setFriendEnabled(acc.id, idNum, enabled);
    } else {
      const name = String(input.name || '').trim();
      const userid = String(input.userid || '').trim();
      if (!name && !userid) { send(res, 400, { ok: false, error: '缺少好友标识' }); return true; }
      const existing = repos.listFriends(acc.id).find((f) => (
        (userid && String(f.userid || '') === userid) || (!userid && name && f.name === name)
      ));
      if (existing) {
        if (userid && name && existing.name !== name) {
          try { repos.upsertFriendByUid(acc.id, name, userid); } catch (e) {}
        }
        repos.setFriendEnabled(acc.id, existing.id, enabled);
      } else if (enabled) {
        if (!name) { send(res, 400, { ok: false, error: '好友昵称不能为空' }); return true; }
        try {
          if (userid) repos.upsertFriendByUid(acc.id, name, userid);
          else repos.addFriend(acc.id, name);
        } catch (e) {
          send(res, 409, { ok: false, error: e.message });
          return true;
        }
        repos.logEvent('friend-add', { account: acc.label, name, userid: userid || undefined });
      }
    }
    syncTodayForFriends(acc);
    send(res, 200, { ok: true, friends: repos.listFriends(acc.id) });
    return true;
  }

  if (u.pathname.startsWith('/api/friends/') && req.method === 'DELETE') {
    const acc = currentAccount();
    const id = Number(u.pathname.split('/').pop());
    if (!Number.isInteger(id)) { send(res, 400, { ok: false, error: 'bad id' }); return true; }
    repos.removeFriend(acc.id, id);
    repos.logEvent('friend-remove', { account: acc.label, id });
    syncTodayForFriends(acc);
    send(res, 200, { ok: true, friends: repos.listFriends(acc.id) });
    return true;
  }

  if (u.pathname === '/api/accounts/mutual-friends' && req.method === 'GET') {
    const label = u.searchParams.get('label');
    const acc = label ? repos.getAccount(String(label)) : currentAccount();
    if (!acc) { send(res, 404, { ok: false, error: '账户不存在' }); return true; }
    const cache = readMutualCache(acc.label);
    const ageMs = cache && cache.fetchedAt ? Date.now() - Date.parse(cache.fetchedAt) : null;
    const hours = mutualSyncHours();
    const fresh = Number.isFinite(ageMs) && ageMs < hours * 60 * 60 * 1000;
    const hasSession = hasMutualSession(acc);
    if (!fresh && mutualSyncOn() && hasSession) {
      ensureMutualAutoSync(acc, { reason: 'auto' });
    }
    const job = mutualSyncJob(acc.label);
    send(res, 200, cache
      ? {
        ok: true, cached: true, stale: !fresh, syncing: !!job.running, syncError: job.lastError || '',
        hasSession, syncHours: hours, autoSync: mutualSyncOn(), ...cache,
      }
      : {
        ok: true, cached: false, syncing: !!job.running, syncError: job.lastError || '',
        hasSession, label: acc.label, mutual: [], followingList: [], followerList: [],
        errors: [], syncHours: hours, autoSync: mutualSyncOn(),
      });
    return true;
  }

  if (u.pathname === '/api/accounts/mutual-friends' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = input.label ? repos.getAccount(String(input.label)) : currentAccount();
    if (!acc) { send(res, 404, { ok: false, error: '账户不存在' }); return true; }
    const job = mutualSyncJob(acc.label);
    if (job.running) { send(res, 409, { ok: false, error: '互关同步正在进行中，稍后再试' }); return true; }
    mutualSyncJobs.set(acc.label, { ...job, running: true, lastTriedAt: Date.now(), lastError: '' });
    try {
      const out = await syncMutualFriends(acc, { reason: 'manual' });
      mutualSyncJobs.set(acc.label, { running: false, lastError: '', lastTriedAt: Date.now(), retryAt: 0, failures: 0 });
      send(res, 200, {
        ...out, ok: true, cached: true, stale: false, syncing: false, syncError: '',
        hasSession: hasMutualSession(acc), syncHours: mutualSyncHours(), autoSync: mutualSyncOn(),
        errors: out.errors || [],
      });
    } catch (e) {
      const msg = (e && e.message ? e.message : String(e)).split('\n')[0];
      mutualSyncJobs.set(acc.label, { running: false, lastError: msg, lastTriedAt: Date.now(), retryAt: 0, failures: 0 });
      send(res, 500, { ok: false, error: msg });
    }
    return true;
  }

  return false;
};
