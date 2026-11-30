// Batch pool deletion: several subcategories can be removed in one request, a parent cascades to
// its children (counted once for the last-pool guard), and at least one pool always remains.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-pool-del-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');

const repos = require('../src/repos');
const { POOLS } = require('../src/pools');
const { startServer } = require('../src/dashboard');
const db = require('../src/db');

let server;
let url;

test.before(async () => {
  repos.seedPools(POOLS);
  const acc = repos.upsertAccount({ label: 'A', profileDir: path.join(tmp, 'pa'), port: 9334, friend: '', enabled: false });
  repos.seedAccountDefaults(acc.id);
  repos.setSetting('activeAccount', 'A');
  const started = await startServer({ host: '127.0.0.1', port: 0 });
  server = started.server;
  url = started.url;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const del = async (body) => {
  const res = await fetch(url + '/api/pools', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const pools = async () => (await (await fetch(url + '/api/pools')).json()).pools;

test('batch delete removes several subcategories in one call without touching their parent', async () => {
  for (const name of ['批量子类A', '批量子类B', '批量子类C']) {
    const created = await fetch(url + '/api/pools', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, parentName: '搞笑' }),
    });
    assert.equal(created.status, 200);
  }
  const res = await del({ names: ['批量子类A', '批量子类B'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.deletedNames.sort(), ['批量子类A', '批量子类B'].sort());
  const names = (await pools()).map((p) => p.name);
  assert.equal(names.includes('批量子类A'), false);
  assert.equal(names.includes('批量子类B'), false);
  assert.equal(names.includes('批量子类C'), true);
  assert.equal(names.includes('搞笑'), true);
});

test('deleting a parent together with its child counts the cascade once', async () => {
  const res = await del({ names: ['搞笑', '批量子类C'] });
  assert.equal(res.status, 200);
  assert.equal(res.body.deletedNames.length, 1);
  assert.equal(res.body.deletedNames[0], '搞笑');
  assert.ok(res.body.children.includes('批量子类C'));
  const names = (await pools()).map((p) => p.name);
  assert.equal(names.includes('搞笑'), false);
  assert.equal(names.includes('批量子类C'), false);
});

test('batch delete refuses to remove every pool', async () => {
  const all = await pools();
  const res = await del({ names: all.map((p) => p.name) });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /至少保留一个视频分类/);
  assert.equal((await pools()).length, all.length);
});
