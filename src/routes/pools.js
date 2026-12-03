/**
 * @file Video pool CRUD and AI generalization routes (`/api/pools*`).
 */
const repos = require('../repos');
const aiPools = require('../ai/pools');

function poolsWithMeta(accountId) {
  const builtinSet = new Set(require('../pools').POOLS.map((p) => p.name));
  return repos.listAccountPools(accountId).map((p) => ({ ...p, builtin: builtinSet.has(p.name) }));
}

module.exports = async function handlePoolRoutes(req, res, u, ctx) {
  const { send, readJsonBody, currentAccount, accountFromInput } = ctx;

  if (u.pathname === '/api/pools' && req.method === 'GET') {
    const acc = currentAccount();
    send(res, 200, { account: acc.label, pools: poolsWithMeta(acc.id) });
    return true;
  }

  if (u.pathname === '/api/pools' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    const name = String(input.name || '').trim().slice(0, 40);
    if (!name) { send(res, 400, { ok: false, error: '分类名不能为空' }); return true; }
    const keyword = String(input.keyword || '').trim().slice(0, 80) || name;
    const parentName = String(input.parentName || '').trim().slice(0, 40) || null;
    if (parentName && !repos.listPools().some((p) => p.name === parentName)) {
      send(res, 404, { ok: false, error: '父分类「' + parentName + '」不存在' });
      return true;
    }
    if (repos.listPools().some((p) => p.name === name)) {
      send(res, 409, { ok: false, error: '分类「' + name + '」已存在' });
      return true;
    }
    const row = repos.addPool({ name, keyword, parentName, enabled: false });
    repos.setAccountPoolEnabled(acc.id, row.name, true);
    if (parentName) repos.setAccountPoolEnabled(acc.id, parentName, true);
    repos.logEvent('pool-add', { account: acc.label, name: row.name, keyword: row.keyword, parentName });
    send(res, 200, { ok: true, pool: row, pools: poolsWithMeta(acc.id) });
    return true;
  }

  if (u.pathname === '/api/pools' && req.method === 'DELETE') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    const raw = Array.isArray(input.names) ? input.names : [input.name || u.searchParams.get('name')];
    const names = [...new Set(raw.map((n) => String(n || '').trim()).filter(Boolean))];
    if (!names.length) { send(res, 400, { ok: false, error: '缺少分类名称' }); return true; }
    const all = repos.listAccountPools(acc.id);
    const byName = new Map(all.map((p) => [p.name, p]));
    const requested = names.filter((n) => byName.has(n));
    if (!requested.length) { send(res, 404, { ok: false, error: '分类不存在' }); return true; }
    // Deleting a parent cascades to its children, so drop entries already covered by a
    // selected parent and count the whole cascade before validating the last-pool guard.
    const requestedIds = new Set(requested.map((n) => String(byName.get(n).id)));
    const roots = requested.filter((n) => {
      const parentId = byName.get(n).parent_id;
      return !(parentId != null && requestedIds.has(String(parentId)));
    });
    const removedIds = new Set();
    for (const n of roots) {
      const row = byName.get(n);
      removedIds.add(String(row.id));
      for (const c of all) if (String(c.parent_id) === String(row.id)) removedIds.add(String(c.id));
    }
    if (all.length - removedIds.size < 1) {
      send(res, 400, { ok: false, error: '至少保留一个视频分类，无法全部删除' });
      return true;
    }
    const deletedNames = [];
    const removedChildren = [];
    for (const n of roots) {
      const out = repos.deletePool(n);
      if (!out.deleted) continue;
      deletedNames.push(out.name);
      removedChildren.push(...out.children);
    }
    repos.logEvent('pool-delete', { account: acc.label, names: deletedNames, children: removedChildren });
    send(res, 200, {
      ok: true,
      deleted: deletedNames.length === 1 ? deletedNames[0] : deletedNames,
      deletedNames,
      children: removedChildren,
      pools: poolsWithMeta(acc.id),
    });
    return true;
  }

  if (u.pathname === '/api/pools/generalize' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    const parentName = String(input.parent || '').trim();
    const parent = repos.listPools().find((p) => p.name === parentName);
    if (!parent) { send(res, 404, { ok: false, error: '父分类不存在' }); return true; }
    try {
      const existing = repos.listPools().map((p) => p.name);
      const offset = aiPools.normalizeOffset(input.offset);
      const out = await aiPools.expand({ parent, existing, hint: String(input.hint || '').slice(0, 80), offset });
      const added = [];
      for (const cat of out.categories) {
        const row = repos.addPool({ name: cat.name, keyword: cat.keyword, parentName: parent.name, enabled: false });
        repos.setAccountPoolEnabled(acc.id, cat.name, true);
        added.push({ id: row.id, name: cat.name, keyword: cat.keyword, parentName: parent.name });
      }
      repos.setAccountPoolEnabled(acc.id, parent.name, true);
      repos.logEvent('pool-ai-generalize', { account: acc.label, parent: parent.name, offset: out.offset, angle: out.angle, added: added.map((x) => x.name) });
      send(res, 200, { ok: true, model: out.model, offset: out.offset, angle: out.angle, categories: added, pools: poolsWithMeta(acc.id) });
    } catch (e) {
      send(res, 502, { ok: false, error: e.message.split('\n')[0] });
    }
    return true;
  }

  return false;
};
