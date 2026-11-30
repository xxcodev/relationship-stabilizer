/**
 * @file Unit tests for unexpected (non-protobuf) responses on the pure-HTTP send path.
 *
 * Regression: Douyin occasionally answers `imapi /v1/message/send` with a JSON risk-control
 * payload (or an HTML verification page) instead of the protobuf envelope. That used to surface
 * as `bad response: template: unsupported wire type 3`; it must become an actionable message and
 * the raw body must be persisted for later inspection.
 */
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-sender-response-'));
process.env.DATA_DIR = dataDir;
process.env.DB_FILE = path.join(dataDir, 'app.db');
process.env.DB_DRIVER = 'sqlite';

const apiSender = require('../src/api-sender');

after(() => {
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
});

function varint(value) {
  let n = typeof value === 'bigint' ? value : BigInt(value);
  const out = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return Buffer.from(out);
}
const key = (field, wire = 2) => varint(BigInt(field * 8 + wire));
const lenField = (field, buf) => Buffer.concat([key(field), varint(Buffer.from(buf).length), Buffer.from(buf)]);
const varintField = (field, value) => Buffer.concat([key(field, 0), varint(value)]);

/** Minimal valid captured send template (same shape the real export stores). */
function buildTemplate() {
  const convId = '0:1:102092647640:2892143345565097';
  const ext = Buffer.concat([lenField(1, 's:client_message_id'), lenField(2, 'old-client-id')]);
  const message = Buffer.concat([
    lenField(1, convId),
    varintField(2, 1),
    varintField(3, 7370934033628414501n),
    lenField(4, JSON.stringify({ aweType: 800, itemId: '111' })),
    lenField(5, ext),
    varintField(6, 8),
    lenField(8, 'old-client-id'),
  ]);
  const top = Buffer.concat([
    varintField(1, 100),
    varintField(2, 42),
    lenField(3, '0.1.8'),
    lenField(8, lenField(100, message)),
  ]);
  return top.toString('base64');
}

function buildSession() {
  return {
    friend: 'Hime',
    friends: [{ name: 'Hime', userid: '102092647640' }],
    createTemplate: null,
    cookies: [{ domain: '.douyin.com', name: 'sessionid', value: 'test-cookie' }],
    template: { url: 'https://imapi.example/v1/message/send', bodyB64: buildTemplate() },
  };
}

const video = {
  title: '测试视频',
  awemeId: '1234567890',
  width: 1080,
  height: 1920,
  coverUrlList: ['https://example/cover.jpg'],
  coverUri: 'cover-uri',
  thumbUrlList: ['https://example/thumb.jpg'],
  thumbUri: 'thumb-uri',
  uid: '102092647640',
};

function mockFetch(body, contentType, status = 200) {
  const original = global.fetch;
  global.fetch = async () => new Response(body, { status, headers: { 'content-type': contentType } });
  return () => { global.fetch = original; };
}

test('sendVideo turns a JSON rejection body into an actionable error and saves the raw response', async () => {
  const payload = JSON.stringify({ status_code: 4, status_msg: '请求被风控拦截，请稍后重试' });
  const restore = mockFetch(payload, 'application/json');
  try {
    const out = await apiSender.sendVideo(buildSession(), video, { friend: 'Hime' });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.code, 'bad-response');
    assert.match(out.error, /JSON 响应/);
    assert.match(out.error, /风控拦截/);
    assert.doesNotMatch(out.error, /unsupported wire type/);
    assert.ok(out.responseFile, 'the raw response should be persisted for diagnostics');
    const file = path.join(dataDir, out.responseFile);
    assert.ok(fs.existsSync(file), `expected ${file} to exist`);
    assert.match(fs.readFileSync(file, 'utf8'), /请求被风控拦截/);
  } finally {
    restore();
  }
});

test('sendVideo reports HTML verification pages without a wire-type decode error', async () => {
  const restore = mockFetch('<!doctype html><html><body>请完成验证</body></html>', 'text/html');
  try {
    const out = await apiSender.sendVideo(buildSession(), video, { friend: 'Hime' });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.code, 'bad-response');
    assert.match(out.error, /网页|验证/);
    assert.doesNotMatch(out.error, /unsupported wire type/);
  } finally {
    restore();
  }
});

test('sendVideo still accepts a protobuf OK envelope carrying unknown fixed/group fields', async () => {
  const message = Buffer.concat([varintField(1, 123456789n), lenField(6, '{"status_code":0}')]);
  const response = Buffer.concat([
    Buffer.concat([key(9, 1), Buffer.from('0102030405060708', 'hex')]),
    Buffer.concat([key(10, 3), varintField(1, 5), key(10, 4)]),
    lenField(4, 'OK'),
    lenField(6, lenField(100, message)),
  ]);
  const restore = mockFetch(response, 'application/x-protobuf');
  try {
    const out = await apiSender.sendVideo(buildSession(), video, { friend: 'Hime' });
    assert.strictEqual(out.ok, true, out.error || 'expected send to be accepted');
    assert.strictEqual(out.serverMessageId, '123456789');
    assert.strictEqual(out.responseFile, undefined);
  } finally {
    restore();
  }
});
