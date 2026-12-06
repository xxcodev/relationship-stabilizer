// Browser-layer tests against a local fixture page — never touches douyin.com.
const http = require('http');
const test = require('node:test');
const assert = require('node:assert');
const { chromium } = require('playwright-core');
const { EXTRACT, OPEN_STEP, parse } = require('../src/picker');
const { openSharePanel, clickShareTarget, externalProtocolGuardScript } = require('../src/browser-server');

const FIXTURE = `<!doctype html><html><body style="margin:0;font:14px sans-serif">
  <div style="display:flex;gap:20px;padding:20px">
    <div style="width:300px;height:220px;background:#eee">
      <div style="height:140px;background:#ccc;position:relative">
        <span style="position:absolute;right:6px;bottom:6px">01:23</span>
      </div>
      <div>标题一 #测试 #标签</div>
      <div><span>@作者甲</span> · 3天前</div>
      <div>♥ 1.2万</div>
    </div>
    <div style="width:300px;height:220px;background:#eee">
      <div style="height:140px;background:#ccc;position:relative">
        <span style="position:absolute;right:6px;bottom:6px">02:34</span>
      </div>
      <div>标题二 另一条内容</div>
      <div><span>@作者乙</span> · 昨天</div>
      <div>♥ 3456</div>
    </div>
  </div>
</body></html>`;

let server, browser, page, base;

test.before(async () => {
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(FIXTURE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(base);
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

test('EXTRACT finds card-shaped blocks with a duration badge', async () => {
  const cards = await page.evaluate(EXTRACT);
  assert.equal(cards.length, 2, 'both fixture cards should be detected');
  assert.ok(cards[0].dur.match(/^\d{2}:\d{2}$/));
});

test('parse turns raw card text into title / author / likes', () => {
  const card = parse({ dur: '01:23', txt: '01:23 1.2万 标题一 #测试 #标签 @作者甲 · 3天前' }, '测试池');
  assert.equal(card.pool, '测试池');
  assert.equal(card.likes, 12000);
  assert.ok(card.title.startsWith('标题一'), `unexpected title: ${card.title}`);
  assert.equal(card.author, '@作者甲');
  assert.equal(card.ageDays, 3);
});

test('parse handles cards without a like count', () => {
  const card = parse({ dur: '00:10', txt: '00:10 没有点赞的卡片 @某人' }, '池');
  assert.equal(card.likes, 0);
  assert.equal(card.title, '没有点赞的卡片');
  assert.equal(card.durationMs, 10000);
});

test('parse turns the duration badge into milliseconds', () => {
  assert.equal(parse({ dur: '01:23', txt: '01:23 标题 @作者' }, '池').durationMs, 83000);
  assert.equal(parse({ dur: '', txt: '标题 @作者' }, '池').durationMs, 0);
  assert.equal(parse({ dur: 'badge', txt: '标题 @作者' }, '池').durationMs, 0);
});

test('OPEN_STEP locates a card by its title prefix', async () => {
  const hit = await page.evaluate(OPEN_STEP('标题二 另一条内容'));
  assert.ok(hit && typeof hit.x === 'number' && typeof hit.y === 'number', 'should return coordinates');
  assert.ok(hit.x > 0 && hit.y > 0);
});

test('OPEN_STEP gives up on a title that is not on the page', async () => {
  const miss = await page.evaluate(OPEN_STEP('根本不存在的标题'));
  assert.equal(miss, null);
});

test('export waits for the share panel to load and captures the delayed send request', async () => {
  const sharePage = await browser.newPage();
  try {
    const sendUrl = 'https://imapi.douyin.com/v1/message/send';
    let capturedBody;
    await sharePage.route(sendUrl, async (route) => {
      capturedBody = route.request().postData();
      await route.abort();
    });
    await sharePage.goto(base);
    await sharePage.setContent(`
      <button data-e2e="video-player-share" style="position:absolute;top:3000px">其他视频的分享按钮</button>
      <button data-e2e="video-player-share" id="trigger">分享</button>
      <div id="panel" hidden>
        <div>复制链接</div>
        <div id="friends" hidden>
          <div>分享给朋友</div>
          <button data-userid="123" hidden>隐藏的按钮</button>
          <button data-userid="123" id="share">分享给测试好友</button>
        </div>
      </div>
      <script>
        trigger.addEventListener('mouseenter', () => {
          panel.hidden = false;
          setTimeout(() => { friends.hidden = false; }, 1800);
        }, { once: true });
        trigger.addEventListener('click', () => { panel.hidden = true; });
        share.addEventListener('click', () => {
          setTimeout(() => fetch('${sendUrl}', { method: 'POST', body: 'fixture' }).catch(() => {}), 2600);
        });
      </script>
    `);
    assert.equal(await openSharePanel(sharePage), true);
    const [error] = await Promise.all([
      clickShareTarget(sharePage, { userid: '123' }, true),
      sharePage.waitForEvent('requestfailed', { predicate: (req) => req.url() === sendUrl, timeout: 10000 }),
    ]);
    assert.equal(error, null);
    assert.equal(capturedBody, 'fixture');
  } finally {
    await sharePage.close();
  }
});

test('openSharePanel waits for slow hover popovers without mis-clicking and re-triggers mouseenter on retry', async () => {
  const sharePage = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  try {
    await sharePage.goto(base);
    await sharePage.setContent(`
      <button data-e2e="video-player-share" id="trigger" style="position:fixed;right:24px;top:300px;width:48px;height:48px">分享</button>
      <div id="panel" hidden>
        <div>分享给朋友</div>
        <button data-userid="456" id="friend">测试好友</button>
      </div>
      <script>
        window.__armed = false;
        window.__clicked = false;
        trigger.addEventListener('mouseenter', () => {
          if (!window.__armed) return;
          // Simulate slow NAS rendering (>1s) after hover; a premature click would close it.
          setTimeout(() => { panel.hidden = false; }, 1400);
        });
        trigger.addEventListener('click', () => {
          window.__clicked = true;
          panel.hidden = true;
        });
      </script>
    `);
    // Place the cursor directly on the share button beforehand (simulating a previous failed attempt).
    const box = await sharePage.locator('#trigger').boundingBox();
    await sharePage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await sharePage.evaluate(() => { window.__armed = true; });

    const diag = {};
    assert.equal(await openSharePanel(sharePage, diag), true);
    assert.equal(diag.openedOnHover, true);
    assert.ok(diag.shareBox && diag.shareBox.x > 900);
    assert.equal(await sharePage.evaluate(() => window.__clicked), false, 'slow hover popover must not be closed by a premature click');
  } finally {
    await sharePage.close();
  }
});

test('externalProtocolGuardScript blocks custom URL schemes without breaking normal web URLs', async () => {
  const guardPage = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await guardPage.addInitScript({ content: externalProtocolGuardScript() });
    await guardPage.goto(base);
    const result = await guardPage.evaluate(() => {
      const openedCustom = window.open('douyin://open?id=1');
      const iframe = document.createElement('iframe');
      iframe.src = 'snssdk1128://aweme/detail/1';
      const srcAfterProp = iframe.getAttribute('src');
      iframe.setAttribute('src', 'bytedance://launch');
      const srcAfterAttr = iframe.getAttribute('src');
      iframe.src = 'about:blank';
      const srcAfterSafe = iframe.getAttribute('src');

      const customLink = document.createElement('a');
      customLink.href = 'douyin://video/123';
      document.body.appendChild(customLink);
      customLink.click();

      const fakeClickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
      customLink.dispatchEvent(fakeClickEvent);

      let safeLinkHandled = false;
      const safeLink = document.createElement('a');
      safeLink.href = '#ok';
      safeLink.addEventListener('click', (e) => {
        e.preventDefault();
        safeLinkHandled = true;
      });
      document.body.appendChild(safeLink);
      safeLink.click();

      return {
        openedCustom,
        srcAfterProp,
        srcAfterAttr,
        srcAfterSafe,
        dispatchedCancelled: fakeClickEvent.defaultPrevented,
        safeLinkHandled,
      };
    });
    assert.equal(result.openedCustom, null);
    assert.equal(result.srcAfterProp, null);
    assert.equal(result.srcAfterAttr, null);
    assert.equal(result.srcAfterSafe, 'about:blank');
    assert.equal(result.dispatchedCancelled, true);
    assert.equal(result.safeLinkHandled, true);
  } finally {
    await guardPage.close();
  }
});
