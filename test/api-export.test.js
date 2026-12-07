// Feed/search URL discovery from the export capture file.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { findFeedUrl, findSearchUrl, findFeedRequest, feedPathHints, isFeedRequestUrl, pickFeedHeaders, chooseExportFriend, normalizeSeedCookies, resolveCreateTemplate, driveShare } = require('../src/api-export');

test('findFeedUrl returns the last tab/feed request and ignores other endpoints', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-capture-'));
  const rows = [
    { kind: 'request', url: 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10&a_bogus=1' },
    { kind: 'request', url: 'https://www.douyin.com/aweme/v1/web/general/search/single/?keyword=x' },
    { kind: 'request', url: 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10&a_bogus=2' },
    { kind: 'response', url: 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10&a_bogus=3' },
  ];
  fs.writeFileSync(path.join(dir, 'all.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
  assert.equal(findFeedUrl(dir), rows[2].url);
  assert.equal(findSearchUrl(dir), rows[1].url);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('findFeedRequest returns the captured URL/headers/body for replay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-capture-'));
  fs.writeFileSync(path.join(dir, 'all.jsonl'), [
    JSON.stringify({
      kind: 'request', method: 'POST', url: 'https://www.douyin.com/aweme/v2/web/module/feed/?count=10',
      bodyB64: 'Ym9keQ==', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }),
    JSON.stringify({
      kind: 'request', method: 'GET', url: 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10',
      headers: { cookie: 'secret', 'user-agent': 'UA', 'bd-ticket-guard-client-data': 'x', referer: 'https://www.douyin.com/' },
    }),
  ].join('\n'));
  const req = findFeedRequest(dir);
  // The 推荐-tab GET endpoint is preferred over the v2 module POST.
  assert.equal(req.url, 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10');
  const headers = pickFeedHeaders(req.headers);
  assert.equal(headers['user-agent'], 'UA');
  assert.equal(headers['bd-ticket-guard-client-data'], 'x');
  assert.equal(headers.cookie, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('feed matching covers generic feed/recommend endpoints but not feedback', () => {
  assert.equal(isFeedRequestUrl('https://www.douyin.com/aweme/v1/web/feed/?count=10'), true);
  assert.equal(isFeedRequestUrl('https://www.douyin.com/aweme/v1/web/module/feed/?count=10'), true);
  assert.equal(isFeedRequestUrl('https://www.douyin.com/aweme/v2/web/module/feed/?count=10'), true);
  assert.equal(isFeedRequestUrl('https://www.douyin.com/aweme/v1/web/aweme/recommend/?count=10'), true);
  assert.equal(isFeedRequestUrl('https://www.douyin.com/aweme/v1/web/feedback/list/'), false);
  assert.equal(isFeedRequestUrl('https://example.com/aweme/v1/web/feed/'), false);
});

test('feedPathHints returns sanitized paths for debugging', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-capture-'));
  fs.writeFileSync(path.join(dir, 'all.jsonl'), [
    { kind: 'request', url: 'https://www.douyin.com/aweme/v1/web/tab/feed/?a_bogus=secret' },
    { kind: 'request', url: 'https://www.douyin.com/aweme/v1/web/aweme/recommend/?token=secret' },
    { kind: 'request', url: 'https://www.douyin.com/aweme/v1/web/general/search/single/?keyword=x' },
  ].map((r) => JSON.stringify(r)).join('\n'));
  assert.deepEqual(feedPathHints(dir), [
    '/aweme/v1/web/tab/feed/',
    '/aweme/v1/web/aweme/recommend/',
  ]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('findFeedUrl returns null when no feed request was captured', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-capture-'));
  fs.writeFileSync(path.join(dir, 'all.jsonl'), JSON.stringify({ kind: 'request', url: 'https://x/y' }));
  assert.equal(findFeedUrl(dir), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('chooseExportFriend prefers an explicit friend, then enabled friends, then the roster', () => {
  const roster = [{ name: 'Hime', enabled: 0 }, { name: '拍拍', enabled: 1 }];
  assert.equal(chooseExportFriend({ requested: 'Hime', accountFriend: '拍拍', enabled: ['拍拍'], all: roster }), 'Hime');
  assert.equal(chooseExportFriend({ accountFriend: '拍拍', enabled: ['拍拍'], all: roster }), '拍拍');
  assert.equal(chooseExportFriend({ accountFriend: '', enabled: ['拍拍'], all: roster }), '拍拍');
  assert.equal(chooseExportFriend({ accountFriend: 'Hime', enabled: [], all: roster }), 'Hime');
  assert.equal(chooseExportFriend({ accountFriend: 'missing', enabled: [], all: roster }), 'Hime');
  assert.equal(chooseExportFriend({}), '');
});

test('normalizeSeedCookies maps Electron cookies for Playwright addCookies', () => {
  const out = normalizeSeedCookies([
    { name: 'sessionid', value: 'abc', domain: '.douyin.com', path: '/', expires: 1800000000, httpOnly: true, secure: true, sameSite: 'no_restriction' },
    { name: 'ttwid', value: 'xyz', domain: '.douyin.com', expires: -1, sameSite: 'unspecified' },
    { name: '', value: 'bad', domain: '.douyin.com' },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].sameSite, 'None');
  assert.equal(out[0].expires, 1800000000);
  assert.equal(out[1].sameSite, undefined);
  assert.equal(out[1].expires, undefined);
});

test('shouldAbortSendUrl matches /v1/message/send with or without query params', () => {
  const { shouldAbortSendUrl, isCreateUrl } = require('../src/browser-server');
  assert.equal(shouldAbortSendUrl('https://imapi.douyin.com/v1/message/send'), true);
  assert.equal(shouldAbortSendUrl('https://imapi.douyin.com/v1/message/send?msToken=abc&a_bogus=xyz'), true);
  assert.equal(shouldAbortSendUrl('https://imapi.douyin.com/v2/conversation/create'), false);
  assert.equal(shouldAbortSendUrl('https://imapi.douyin.com/v1/message/send_receipt?x=1'), false);
  assert.equal(isCreateUrl('https://imapi.douyin.com/v2/conversation/create?msToken=1'), true);
  assert.equal(isCreateUrl('https://imapi.douyin.com/v1/conversation/create'), true);
  assert.equal(isCreateUrl('https://example.com/v2/conversation/create'), false);
});

test('resolveCreateTemplate preserves previous createTemplate for the same UID when refresh skips /conversation/create', () => {
  const prevTpl = { url: 'https://imapi.douyin.com/v2/conversation/create', headers: { a: '1' }, bodyB64: 'cHJldg==' };
  const nextTpl = { url: 'https://imapi.douyin.com/v2/conversation/create', headers: { a: '2' }, bodyB64: 'bmV3' };
  const prevSession = { douyinUid: '10001', createTemplate: prevTpl };
  assert.deepEqual(resolveCreateTemplate(nextTpl, prevSession, '10001'), nextTpl);
  assert.deepEqual(resolveCreateTemplate(null, prevSession, '10001'), prevTpl);
  assert.equal(resolveCreateTemplate(null, prevSession, '20002'), null);
  assert.equal(resolveCreateTemplate(null, null, '10001'), null);
});

test('Docker export rechecks login and uses recommendation for the template when search has no cards', async (t) => {
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => setTimer(fn, Math.min(delay, 5), ...args));
  const navigations = [];
  let checked = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname } = new URL(url);
    const input = JSON.parse(options.body);
    let result = { ok: true };
    if (pathname === '/goto') navigations.push(input.url);
    if (pathname === '/eval') {
      result.out = navigations.at(-1).includes('/search/') ? [] : { x: 80, y: 120 };
    }
    if (pathname === '/openshare') {
      assert.equal(checked, true);
      assert.equal(navigations.at(-1), 'https://www.douyin.com/');
      result.rows = [{ name: '测试好友', userid: '123' }];
    }
    if (pathname === '/send') assert.equal(input.userid, '123');
    return { json: async () => result };
  });
  await assert.rejects(driveShare({ port: 4000, keyword: 'test', logger() {}, verifyIdentity() {
    throw new Error('需要人工验证');
  } }), /需要人工验证/);
  navigations.length = 0;
  const result = await driveShare({ port: 4000, keyword: 'test', logger() {}, verifyIdentity() { checked = true; } });
  assert.deepEqual(navigations, ['https://www.douyin.com/', 'https://www.douyin.com/search/test', 'https://www.douyin.com/']);
  assert.equal(result.hasSearchCards, false);
  assert.equal(result.sent.ok, true);
});

test('driveShare dismisses overlays, advances past non-shareable items, and preserves diagnostic detail on failure', async (t) => {
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => setTimer(fn, Math.min(delay, 5), ...args));
  const keys = [];
  const wheels = [];
  let openAttempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname } = new URL(url);
    const input = options?.body ? JSON.parse(options.body) : {};
    if (pathname === '/press') keys.push(input.key);
    if (pathname === '/wheel') wheels.push(input.deltaY);
    if (pathname === '/openshare') {
      openAttempts += 1;
      if (openAttempts === 1) {
        return { json: async () => ({ ok: false, error: 'share panel did not open', url: 'https://www.douyin.com/', shareButtonCount: 1 }) };
      }
      return { json: async () => ({ ok: true, rows: [{ name: '测试好友', userid: '123' }] }) };
    }
    return { json: async () => ({ ok: true, out: { x: 80, y: 120 } }) };
  });
  const ok = await driveShare({ port: 4000, keyword: '', logger() {} });
  assert.equal(ok.sent.ok, true);
  assert.equal(openAttempts, 2);
  assert.deepEqual(wheels, [600]);
  assert.deepEqual(keys, ['Escape', 'ArrowDown']);

  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/openshare') {
      return {
        json: async () => ({
          ok: false, error: 'share panel did not open',
          url: 'https://www.douyin.com/jingxuan', title: '抖音精选',
          shot: '/data/shots/sharefail-demo.png', shareButtonCount: 0,
          viewport: { width: 1536, height: 864 },
          shareBox: { x: 1410, y: 620, w: 40, h: 40 },
          hoverError: 'hover timed out',
        }),
      };
    }
    return { json: async () => ({ ok: true, out: null }) };
  });
  await assert.rejects(
    driveShare({ port: 4000, keyword: '', logger() {} }),
    (err) => err.message.includes('没有等到抖音分享面板加载完成')
      && err.detail?.url === 'https://www.douyin.com/jingxuan'
      && err.detail?.shot === 'sharefail-demo.png'
      && err.detail?.shareButtonCount === 0
      && err.detail?.viewport?.width === 1536
      && err.detail?.shareBox?.x === 1410
      && err.detail?.hoverError === 'hover timed out'
  );
});

test('Docker Xvfb screen and window position accommodate all device profiles without clipping', () => {
  const { XVFB_SCREEN } = require('../src/docker');
  const { resolveWindowPosition } = require('../src/browser-server');
  const deviceProfile = require('../src/device-profile');

  const m = /^(\d+)x(\d+)x(\d+)$/.exec(XVFB_SCREEN);
  assert.ok(m, `unexpected XVFB_SCREEN format: ${XVFB_SCREEN}`);
  const screenW = Number(m[1]);
  const screenH = Number(m[2]);

  const prevProfile = process.env.DF_DEVICE_PROFILE;
  try {
    for (const personaName of ['windows', 'mac']) {
      process.env.DF_DEVICE_PROFILE = personaName;
      const persona = deviceProfile.profile({ major: 135 });
      assert.ok(
        screenW >= persona.screen.width && screenH >= persona.screen.height,
        `Xvfb ${XVFB_SCREEN} must fit ${personaName} screen ${persona.screen.width}x${persona.screen.height}`
      );
    }
  } finally {
    if (prevProfile === undefined) delete process.env.DF_DEVICE_PROFILE;
    else process.env.DF_DEVICE_PROFILE = prevProfile;
  }

  assert.equal(resolveWindowPosition({ dockerDisplay: true, explicitVisiblePos: '' }), '0,0');
  assert.equal(resolveWindowPosition({ dockerDisplay: true, visiblePos: '40,40', explicitVisiblePos: '40,40' }), '40,40');
  assert.equal(resolveWindowPosition({ dockerDisplay: true, argvPos: '12,34' }), '12,34');
  assert.equal(resolveWindowPosition({ dockerDisplay: false, loginWorkspace: true, visiblePos: '80,80' }), '80,80');
  assert.equal(resolveWindowPosition({ dockerDisplay: false, loginWorkspace: false, hiddenPos: '-20000,-20000' }), '-20000,-20000');
});

test('Dockerfile installs valid Chromium managed policy blocking external protocols while allowing web schemes', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /\/etc\/opt\/chrome\/policies\/managed/);
  assert.match(dockerfile, /\/etc\/chromium\/policies\/managed/);
  const match = /printf '%s\\n' '(\{[^']+\})' > "\$dir\/block-external-protocols\.json"/.exec(dockerfile);
  assert.ok(match, 'Dockerfile should write block-external-protocols.json');
  const policy = JSON.parse(match[1]);
  assert.deepEqual(policy.URLBlocklist, ['*']);
  for (const required of ['http://*', 'https://*', 'ws://*', 'wss://*', 'about:*', 'blob:*', 'data:*', 'javascript:*', 'chrome://*']) {
    assert.ok(policy.URLAllowlist.includes(required), `URLAllowlist must include ${required}`);
  }
});
