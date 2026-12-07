// Stateless HTTP MCP endpoint (/mcp): auth, JSON-RPC 2.0 protocol, troubleshooting & action tools.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-mcp-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');
delete process.env.MCP_TOKEN;
delete process.env.DASH_PASSWORD;
delete process.env.DASH_PASSWORD_FILE;
delete process.env.DASH_USERNAME;

const repos = require('../src/repos');
const apiSession = require('../src/api-session');
const apiRead = require('../src/api-read');
const mcp = require('../src/mcp');
const { POOLS } = require('../src/pools');
const { startServer } = require('../src/dashboard');
const db = require('../src/db');

function makeTemplateB64(convId, shortId) {
  const varint = (n) => {
    let v = BigInt(n);
    const out = [];
    while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; }
    out.push(Number(v));
    return Buffer.from(out);
  };
  const lenField = (f, buf) => Buffer.concat([varint(f * 8 + 2), varint(buf.length), buf]);
  const varField = (f, n) => Buffer.concat([varint(f * 8), varint(n)]);
  const msg = Buffer.concat([
    lenField(1, Buffer.from(convId)),
    varField(3, BigInt(shortId)),
  ]);
  return lenField(8, lenField(100, msg)).toString('base64');
}

const SECRET_COOKIE = 'super-secret-sessionid-value-999';
const TEMPLATE_B64 = makeTemplateB64('0:1:10001:424242', '9876543210123');
const MCP_TOKEN = 'test-mcp-secret-token-xyz';

let server;
let url;

test.before(async () => {
  repos.seedPools(POOLS);
  const acc = repos.upsertAccount({ label: 'dy-test-1', profileDir: path.join(tmp, 'p1'), port: 9341, friend: 'Hime', enabled: true });
  repos.updateAccountDisplayName(acc.id, '拍拍');
  repos.addFriend(acc.id, 'Hime', { userid: '424242', enabled: true });
  repos.replaceBands(acc.id, [{ name: '晚间', startMin: 1200, endMin: 1410, minCount: 2, maxCount: 4 }]);
  repos.seedAccountDefaults(acc.id);
  repos.setAccountSetting(acc.id, 'autoReadEnabled', true);
  repos.setAccountSetting(acc.id, 'autoReadFriends', [{ uid: '424242', name: 'Hime' }]);
  repos.setSetting('activeAccount', 'dy-test-1');

  apiSession.save({
    version: 4,
    createdAt: new Date().toISOString(),
    account: 'dy-test-1',
    douyinUid: '10001',
    friend: 'Hime',
    template: { url: 'https://imapi.douyin.com/v1/message/send', bodyB64: TEMPLATE_B64 },
    createTemplate: null,
    friends: [{ name: 'Hime', userid: '424242' }],
    cookies: [{ domain: '.douyin.com', name: 'sessionid', value: SECRET_COOKIE }],
  }, 'dy-test-1');

  repos.logEvent('auto-read-fail', {
    account: 'dy-test-1',
    count: 1,
    friends: ['Hime'],
    errors: ['Hime: old error'],
  });
  repos.insertSend({
    accountId: acc.id,
    videoId: 'v-1',
    title: '可爱小猫',
    author: 'cat-author',
    bucket: '萌宠',
    friend: 'Hime',
    ok: true,
    toast: '已发送',
    day: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }),
  });

  const started = await startServer({ host: '127.0.0.1', port: 0, tls: false });
  server = started.server;
  url = started.url;
});

test.after(async () => {
  delete process.env.MCP_TOKEN;
  delete process.env.DASH_PASSWORD;
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function rpc(body, headers = {}) {
  return fetch(`${url}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${MCP_TOKEN}`,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('MCP endpoint is disabled by default when MCP_TOKEN is unset', async () => {
  delete process.env.MCP_TOKEN;
  const res = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(res.status, 404);
});

test('MCP endpoint enforces Bearer auth, same-origin, method, and JSON-RPC validation', async () => {
  process.env.MCP_TOKEN = MCP_TOKEN;
  try {
    const noAuth = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(noAuth.status, 401);
    assert.match(noAuth.headers.get('www-authenticate') || '', /^Bearer /);

    const wrongAuth = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer wrong-token' });
    assert.equal(wrongAuth.status, 401);

    const crossOrigin = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' });
    assert.equal(crossOrigin.status, 403);

    const getRes = await fetch(`${url}/mcp`, { headers: { authorization: `Bearer ${MCP_TOKEN}` } });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get('allow'), 'POST');

    const badJson = await rpc('{broken');
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).error.code, -32700);

    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    assert.equal(init.status, 200);
    const initBody = await init.json();
    assert.equal(initBody.result.protocolVersion, '2025-03-26');
    assert.equal(initBody.result.serverInfo.name, 'douyin-forwarder');

    const notif = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notif.status, 202);

    const batch = await rpc([
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'p1', method: 'ping' },
      { jsonrpc: '2.0', id: 'u1', method: 'nope/method' },
    ]);
    assert.equal(batch.status, 200);
    const batchBody = await batch.json();
    assert.equal(batchBody.length, 2);
    assert.deepEqual(batchBody[0], { jsonrpc: '2.0', id: 'p1', result: {} });
    assert.equal(batchBody[1].error.code, -32601);

    const listRes = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listBody = await listRes.json();
    const names = listBody.result.tools.map((t) => t.name);
    assert.ok(names.includes('list_accounts'));
    assert.ok(names.includes('get_account_diagnostics'));
    assert.ok(names.includes('trigger_auto_read'));
    assert.ok(names.includes('refresh_api_session'));
    assert.ok(names.includes('set_account_enabled'));
    assert.ok(!names.includes('send_now'));

    const unknownTool = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'does_not_exist' } });
    assert.equal((await unknownTool.json()).error.code, -32602);
  } finally {
    delete process.env.MCP_TOKEN;
  }
});

test('MCP endpoint also accepts dashboard Basic Auth when DASH_PASSWORD is set alongside MCP_TOKEN', async () => {
  process.env.MCP_TOKEN = MCP_TOKEN;
  process.env.DASH_USERNAME = 'ops';
  process.env.DASH_PASSWORD = 'dash-secret-password';
  let authedServer;
  try {
    const started = await startServer({ host: '127.0.0.1', port: 0, tls: false });
    authedServer = started.server;
    const basic = Buffer.from('ops:dash-secret-password').toString('base64');
    const resBasic = await fetch(`${started.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Basic ${basic}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(resBasic.status, 200);
    assert.deepEqual((await resBasic.json()).result, {});

    const resBearer = await fetch(`${started.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${MCP_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    assert.equal(resBearer.status, 200);
  } finally {
    if (authedServer) await new Promise((resolve) => authedServer.close(resolve));
    delete process.env.MCP_TOKEN;
    delete process.env.DASH_USERNAME;
    delete process.env.DASH_PASSWORD;
  }
});

test('MCP read-only troubleshooting tools return accurate diagnostics without leaking secrets', async () => {
  process.env.MCP_TOKEN = MCP_TOKEN;
  try {
    const callTool = async (name, args = {}) => {
      const res = await rpc({ jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } });
      assert.equal(res.status, 200);
      const raw = await res.text();
      assert.ok(!raw.includes(SECRET_COOKIE), `${name} leaked raw cookie`);
      assert.ok(!raw.includes(TEMPLATE_B64), `${name} leaked raw template bodyB64`);
      const body = JSON.parse(raw);
      assert.equal(body.result.isError, false, `${name} returned error: ${body.result.content?.[0]?.text}`);
      return body.result.structuredContent;
    };

    const accounts = await callTool('list_accounts');
    assert.equal(accounts.count, 1);
    assert.equal(accounts.accounts[0].label, 'dy-test-1');
    assert.equal(accounts.accounts[0].apiSession.hasCreateTemplate, false);

    const diag = await callTool('get_account_diagnostics', { account: 'dy-test-1' });
    assert.equal(diag.account.displayName, '拍拍');
    assert.equal(diag.apiSession.valid, true);
    assert.equal(diag.apiSession.cookieCount, 1);
    assert.equal(diag.apiSession.hasCreateTemplate, false);
    assert.deepEqual(diag.apiSession.templateConversation, {
      conversationId: '0:1:10001:424242',
      hasShortId: true,
    });

    const events = await callTool('get_events', { account: 'dy-test-1', event: 'auto-read-fail' });
    assert.equal(events.count, 1);
    assert.equal(events.items[0].event, 'auto-read-fail');

    const sends = await callTool('get_send_records', { account: 'dy-test-1', result: 'ok' });
    assert.equal(sends.okCount, 1);
    assert.equal(sends.items[0].title, '可爱小猫');

    const reads = await callTool('get_read_records', { account: 'dy-test-1', kind: 'auto', result: 'failed' });
    assert.equal(reads.total, 1);
    assert.match(reads.items[0].error, /old error/);

    const plan = await callTool('get_today_plan', { account: 'dy-test-1' });
    assert.equal(plan.account, 'dy-test-1');
    assert.equal(typeof plan.summary, 'string');

    const doc = await callTool('run_doctor');
    assert.ok(Array.isArray(doc.checks) && doc.checks.length > 0);
  } finally {
    delete process.env.MCP_TOKEN;
  }
});

test('MCP operational tools support trigger_auto_read, set_account_enabled, and refresh_api_session', async () => {
  process.env.MCP_TOKEN = MCP_TOKEN;
  const originalRead = apiRead.markConversationRead;
  const readCalls = [];
  apiRead.markConversationRead = async (session, opts) => {
    readCalls.push(opts);
    return { ok: true, status: 200 };
  };
  try {
    const readRes = await rpc({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'trigger_auto_read', arguments: { account: 'dy-test-1' } },
    });
    const readBody = (await readRes.json()).result;
    assert.equal(readBody.isError, false);
    assert.equal(readBody.structuredContent.ok, true);
    assert.equal(readCalls.length, 1);
    assert.equal(readCalls[0].conversationId, '0:1:10001:424242');

    const pauseRes = await rpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'set_account_enabled', arguments: { account: 'dy-test-1', enabled: false } },
    });
    const pauseBody = (await pauseRes.json()).result;
    assert.equal(pauseBody.isError, false);
    assert.equal(pauseBody.structuredContent.enabled, false);
    assert.equal(repos.getAccount('dy-test-1').enabled, 0);

    let refreshedLabel = '';
    const refreshOut = await mcp.executeTool('refresh_api_session', { account: 'dy-test-1' }, {
      currentAccount: () => repos.getAccount('dy-test-1'),
      startApiSessionRefresh: (acc) => {
        refreshedLabel = acc.label;
        return { ok: true, started: true, account: acc.label };
      },
    });
    assert.equal(refreshedLabel, 'dy-test-1');
    assert.equal(refreshOut.started, true);

    assert.ok(repos.listEvents(50).some((e) => e.event === 'mcp-action'));
  } finally {
    apiRead.markConversationRead = originalRead;
    delete process.env.MCP_TOKEN;
  }
});
