/**
 * @file Playwright control service: owns the Chrome window, exposes /state /goto /click /screen /window /openshare /send /quit.
 */
// Multi-account Douyin control server.
// Usage: node serve.js <profileDir> <port>
const http = require('http');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');

const env = require('./env');
const deviceProfile = require('./device-profile');
const { SELF_PROFILE_URL, readSelfIdentity } = require('./session-refresh');
const argOf = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const PROFILE = argOf('--profile', 'profile-b');
const PORT = Number(argOf('--port', '9334'));
function resolveWindowPosition({
  argvPos = null,
  loginWorkspace = false,
  dockerDisplay = false,
  visiblePos = env.browser.visiblePosition,
  hiddenPos = env.browser.windowPosition,
  explicitVisiblePos = process.env.BROWSER_VISIBLE_POS,
} = {}) {
  if (argvPos) return argvPos;
  if (dockerDisplay) return explicitVisiblePos ? visiblePos : '0,0';
  return loginWorkspace ? visiblePos : hiddenPos;
}

const LOGIN_WORKSPACE = process.argv.includes('--login-workspace');
// Docker runs inside an invisible Xvfb display; keep the window on-screen at 0,0 and unminimized
// so wide device-profile viewports (e.g. 1536x864) stay inside Xvfb and receive paint/hover events.
const DOCKER_DISPLAY = process.env.DF_DOCKER === '1';
const POS = resolveWindowPosition({
  argvPos: argOf('--pos', null),
  loginWorkspace: LOGIN_WORKSPACE,
  dockerDisplay: DOCKER_DISPLAY,
});
const fs = require('fs');
const TAG = path.basename(PROFILE);
const SHOT_DIR = path.resolve(env.ROOT, process.env.SHOTS_DIR || path.join('data', 'shots'));
fs.mkdirSync(SHOT_DIR, { recursive: true });

// Optional mainstream-desktop fingerprint (DF_DEVICE_PROFILE=windows|mac). The container is
// Chromium-on-Linux under Xvfb, which is easy to flag; the persona keeps UA, Client Hints,
// navigator/WebGL and screen metrics consistent instead of only swapping the UA string.
function resolveDeviceProfile() {
  if (!deviceProfile.isEnabled()) return null;
  try {
    const major = deviceProfile.detectChromeMajor(env.browser.executablePath || chromium.executablePath());
    return deviceProfile.profile({ major });
  } catch (e) {
    try { return deviceProfile.profile(); } catch (e2) { return null; }
  }
}
const DEVICE = resolveDeviceProfile();
const VIEW = DEVICE ? DEVICE.viewport : { width: env.browser.viewportWidth, height: env.browser.viewportHeight };

let ctx, page, launching;
let closing = false;

async function applyDeviceToPage(target) {
  if (!DEVICE || !target || target.isClosed()) return;
  try {
    const cdp = await ctx.newCDPSession(target);
    await cdp.send('Emulation.setUserAgentOverride', deviceProfile.cdpOverride(DEVICE));
    await cdp.detach();
  } catch (e) {}
}

async function closeBrowser() {
  if (closing) return;
  closing = true;
  try {
    const context = ctx || await launching;
    await context?.close();
  } catch (e) {}
  process.exit(0);
}

const SEND_ABORT_RE = /\/v1\/message\/send(\?|$)/;
const CREATE_URL_RE = /^\/v[12]\/conversation\/create\/?$/;

function shouldAbortSendUrl(url) {
  return SEND_ABORT_RE.test(String(url || ''));
}

function isCreateUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.hostname === 'imapi.douyin.com' && CREATE_URL_RE.test(parsed.pathname);
  } catch (e) {
    return false;
  }
}

function isSendRequest(req) {
  return req.method() === 'POST' && new URL(req.url()).hostname === 'imapi.douyin.com'
    && shouldAbortSendUrl(req.url()) && ['xhr', 'fetch'].includes(req.resourceType());
}

function isCreateRequest(req) {
  return req.method() === 'POST' && isCreateUrl(req.url()) && ['xhr', 'fetch'].includes(req.resourceType());
}

// Optional capture for the pure-API experiment (docs/api-poc.md). Off unless POC_CAPTURE_DIR is set.
const POC_CAPTURE_DIR = process.env.POC_CAPTURE_DIR || null;
const POC_ABORT_SEND = process.env.POC_ABORT_SEND === '1';
const POC_FILE = POC_CAPTURE_DIR ? path.join(POC_CAPTURE_DIR, 'all.jsonl') : null;
let pocLastSend = null;
let pocLastCreate = null;
function pocCap(kind, data) {
  if (!POC_FILE) return;
  try {
    fs.appendFileSync(POC_FILE, JSON.stringify({ kind, ts: Date.now(), ...data }) + '\n');
  } catch (e) {}
}
function pocWire(ctx, page) {
  fs.mkdirSync(POC_CAPTURE_DIR, { recursive: true });
  ctx.on('request', (req) => {
    if (!['xhr', 'fetch'].includes(req.resourceType())) return;
    let bodyB64 = null;
    try {
      if (typeof req.postDataBuffer === 'function') {
        const buffer = req.postDataBuffer();
        if (buffer) bodyB64 = Buffer.from(buffer).toString('base64');
      }
    } catch (e) {}
    const item = {
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      headers: req.headers(),
      postData: (() => { try { return (req.postData() || '').slice(0, 2000); } catch (e) { return null; } })(),
      bodyB64,
    };
    pocCap('request', item);
    if (bodyB64 && isSendRequest(req)) pocLastSend = item;
    if (bodyB64 && isCreateRequest(req)) pocLastCreate = item;
  });
  ctx.on('response', async (res) => {
    const req = res.request();
    if (!['xhr', 'fetch'].includes(req.resourceType())) return;
    try {
      const body = await res.text();
      pocCap('response', { method: req.method(), url: req.url(), status: res.status(), body: body.slice(0, 24000) });
    } catch (e) {}
  });
  page.on('websocket', (ws) => {
    pocCap('ws-open', { url: ws.url() });
  });
}

async function cur() {
  const pages = ctx.pages().filter((p) => !p.isClosed());
  page = pages.find((p) => /douyin/.test(p.url())) || pages[0];
  if (!page) page = await ctx.newPage();
  await applyDeviceToPage(page);
  return page;
}

const DOUYIN_HOME = 'https://www.douyin.com/';
const AUTH_COOKIE = /^(sessionid|sessionid_ss|uid_tt|sid_tt)$/;
const CHALLENGE_TEXT = /验证码中间页|点击两个形状相同的物体|请完成下列验证|完成验证后继续|请完成安全验证|拖动滑块/;

function onDouyin(page) {
  return new URL(page.url()).origin === new URL(DOUYIN_HOME).origin;
}

async function hasAuthCookies() {
  return (await ctx.cookies(DOUYIN_HOME)).some(({ name, value }) => AUTH_COOKIE.test(name) && value);
}

async function accountIdentity(p) {
  const body = await p.locator('body').innerText({ timeout: 2000 }).catch(() => '');
  const challenge = CHALLENGE_TEXT.test(body) || CHALLENGE_TEXT.test(await p.title().catch(() => ''));
  if (!onDouyin(p) || challenge || !(await hasAuthCookies())) {
    return { ok: true, loggedIn: false, challenge };
  }
  try {
    const result = await p.evaluate(async (profileUrl) => {
      if (location.origin !== new URL(profileUrl).origin) return null;
      const response = await fetch(profileUrl, {
        credentials: 'same-origin',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return { status: response.status, body: await response.text() };
    }, SELF_PROFILE_URL);
    if (result) return { ...readSelfIdentity(result.status, result.body), challenge: false };
  } catch (e) {}
  return { ok: false, loggedIn: false, challenge: false, reason: 'identity-unavailable' };
}

async function openLoginPrompt(p) {
  if (!onDouyin(p) || await hasAuthCookies()) return;
  const body = await p.locator('body').innerText({ timeout: 2000 }).catch(() => '');
  if (CHALLENGE_TEXT.test(body) || CHALLENGE_TEXT.test(await p.title().catch(() => '')) ||
      /抖音\s*App\s*扫码|扫码登录/.test(body)) return;
  const buttons = p.getByRole('button', { name: /^(登录|登录\/注册)$/ });
  const clicked = await buttons.first().click({ timeout: 3000 }).then(() => true, () => false);
  if (!clicked) await p.getByText(/^(登录|登录\/注册)$/).first().click({ timeout: 3000 }).catch(() => {});
}

async function loginQrImage(p) {
  if (!onDouyin(p) || await hasAuthCookies()) return null;
  const candidates = p.locator('img[src^="data:image/"], canvas, img[class*="qrcode"], img[alt*="二维码"]');
  for (const candidate of await candidates.all()) {
    const box = await candidate.boundingBox({ timeout: 500 }).catch(() => null);
    if (!box || box.width < 100 || box.width > 400 || Math.abs(box.width - box.height) > 12) continue;
    const isLoginQr = await candidate.evaluate((element) => {
      if (/qrcode|二维码/i.test([element.className, element.alt].join(' '))) return true;
      let parent = element.parentElement;
      for (let i = 0; parent && i < 5; i++, parent = parent.parentElement) {
        if (/扫码登录|抖音\s*App\s*扫码|二维码已|如何扫码/.test(parent.innerText)) return true;
      }
      return false;
    }).catch(() => false);
    if (isLoginQr) return candidate.screenshot({ type: 'png', timeout: 2000 }).catch(() => null);
  }
  return null;
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b));
  });
}

// Injected helpers: locate share panel / friend rows by structure, not by hash classes.
const HELPERS = `
window.__dy = window.__dy || {
  panel() {
    const cands = [...document.querySelectorAll('div')];
    return cands.find((e) => {
      const t = e.textContent || '';
      const r = e.getBoundingClientRect();
      return t.includes('分享给朋友') && t.includes('复制链接') && r.width > 200 && r.width < 420;
    }) || null;
  },
  rows() {
    const p = this.panel();
    if (!p) return [];
    return [...p.querySelectorAll('[data-userid]')].map((btn) => {
      const row = btn.parentElement;
      const sp = row ? row.querySelector('span') : null;
      const b = btn.getBoundingClientRect();
      return {
        name: sp ? (sp.textContent || '').trim() : '',
        userid: btn.getAttribute('data-userid'),
        x: Math.round(b.x + b.width / 2),
        y: Math.round(b.y + b.height / 2),
      };
    });
  },
  find(name) {
    const r = this.rows();
    const exact = r.filter((x) => x.name === name);
    if (exact.length === 1) return { match: 'exact', item: exact[0], count: r.length };
    if (exact.length > 1) return { match: 'ambiguous', items: exact, count: r.length };
    const partial = r.filter((x) => x.name.includes(name));
    if (partial.length === 1) return { match: 'partial', item: partial[0], count: r.length };
    return { match: partial.length ? 'ambiguous' : 'none', items: partial, count: r.length, names: r.map((x) => x.name) };
  },
};
true;
`;

const visibleFriendButtons = (p) => p.locator('[data-userid]:visible');

async function openSharePanel(p, diag = null) {
  const heading = p.getByText(/^(分享给朋友|分享给好友|站内分享|私信给朋友)$/).filter({ visible: true }).first();
  const panel = p.getByText(/^(分享给朋友|分享给好友|站内分享|私信给朋友|复制链接)$/).filter({ visible: true }).first();
  const friendBtn = visibleFriendButtons(p).first();
  const waitAnyOpen = (timeout) => Promise.any([
    panel.waitFor({ state: 'visible', timeout }).then(() => true),
    friendBtn.waitFor({ state: 'visible', timeout }).then(() => true),
  ]).catch(() => false);
  if (!(await panel.isVisible()) && !(await friendBtn.isVisible())) {
    const buttons = p.locator('[data-e2e="video-player-share"]:visible');
    const count = await buttons.count();
    if (!count) return false;
    const inViewport = await buttons.evaluateAll((items) => items.findIndex((item) => {
      const { x, y, width, height } = item.getBoundingClientRect();
      const centerX = x + width / 2;
      const centerY = y + height / 2;
      return centerX >= 0 && centerX < window.innerWidth && centerY >= 0 && centerY < window.innerHeight;
    }));
    const trigger = buttons.nth(Math.max(0, inViewport));
    const box = await trigger.boundingBox().catch(() => null);
    if (diag) {
      diag.shareBox = box
        ? { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }
        : null;
    }
    // Reset pointer away from the button first so a retry on the same video fires a fresh mouseenter.
    if (p.mouse && typeof p.mouse.move === 'function') {
      const parkX = box && box.x < 100 ? Math.round(box.x + box.width + 60) : 10;
      const parkY = box && box.y < 100 ? Math.round(box.y + box.height + 60) : 10;
      await p.mouse.move(parkX, parkY).catch(() => {});
    }
    let hoverError = '';
    await trigger.hover({ timeout: 3000 }).catch((e) => {
      hoverError = e?.message?.split('\n')[0] || 'hover failed';
    });
    let openedOnHover = await waitAnyOpen(2500);
    // Fallback to raw coordinate movement when actionability/hover is blocked or slow under Xvfb.
    if (!openedOnHover && box && p.mouse && typeof p.mouse.move === 'function') {
      const cx = Math.round(box.x + box.width / 2);
      const cy = Math.round(box.y + box.height / 2);
      await p.mouse.move(Math.max(0, cx - 80), cy, { steps: 4 }).catch(() => {});
      await p.mouse.move(cx, cy, { steps: 8 }).catch(() => {});
      openedOnHover = await waitAnyOpen(2000);
    }
    let clickError = '';
    if (!openedOnHover) {
      await trigger.click({ timeout: 3000 }).catch((e) => {
        clickError = e?.message?.split('\n')[0] || 'click failed';
      });
    }
    if (diag) {
      diag.openedOnHover = openedOnHover;
      if (hoverError) diag.hoverError = hoverError;
      if (clickError) diag.clickError = clickError;
    }
  }
  return Promise.any([
    heading.waitFor({ state: 'visible', timeout: 7000 }).then(() => true),
    friendBtn.waitFor({ state: 'visible', timeout: 7000 }).then(() => true),
  ]).catch(() => false);
}

async function shareRows(p) {
  return visibleFriendButtons(p).evaluateAll((buttons) => buttons.map((button) => {
    const name = button.parentElement?.querySelector('span')?.textContent?.trim() || '';
    const rect = button.getBoundingClientRect();
    return {
      name,
      userid: button.getAttribute('data-userid'),
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
    };
  }));
}

async function clickShareTarget(p, target, captureOnly) {
  const button = p.locator(`[data-userid=${JSON.stringify(target.userid)}]:visible`);
  const request = captureOnly && p.waitForRequest(
    (req) => isSendRequest(req) && !!req.postDataBuffer()?.length,
    { timeout: 10000 },
  ).catch(() => null);
  try {
    await button.click({ timeout: 4000 });
  } catch {
    return 'share button unavailable';
  }
  if (request && !(await request)) return 'send request not captured';
  return null;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    if (u.pathname === '/state') {
      const p = await cur();
      const text = (await p.innerText('body').catch(() => '')).replace(/\s+/g, ' ');
      return res.end(JSON.stringify({
        profile: PROFILE,
        url: p.url(),
        title: await p.title(),
        loggedIn: !text.includes('登录后免费畅享'),
        challenge: /点击两个形状相同的物体|请完成下列验证|完成验证后继续|滑块/.test(text),
        pages: ctx.pages().length,
        text: text.slice(0, 200),
      }));
    }
    if (u.pathname === '/identity' && req.method === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      return res.end(JSON.stringify(await accountIdentity(await cur())));
    }
    if (LOGIN_WORKSPACE && u.pathname === '/login-qr' && req.method === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      const image = await loginQrImage(await cur());
      if (!image) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ ok: false, error: '二维码尚未就绪' }));
      }
      res.setHeader('Content-Type', 'image/png');
      return res.end(image);
    }
    if (u.pathname === '/shot') {
      const p = await cur();
      const file = path.join(SHOT_DIR, `shot-${TAG}-${Date.now()}.png`);
      await p.screenshot({ path: file });
      return res.end(JSON.stringify({ file }));
    }
    if (u.pathname === '/goto' && req.method === 'POST') {
      const { url } = JSON.parse(await readBody(req));
      const p = await cur();
      await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await p.waitForTimeout(2500);
      return res.end(JSON.stringify({ ok: true, url: p.url() }));
    }
    if (u.pathname === '/click' && req.method === 'POST') {
      const { x, y } = JSON.parse(await readBody(req));
      const p = await cur();
      await p.mouse.click(x, y);
      return res.end(JSON.stringify({ ok: true, clicked: [x, y] }));
    }
    if (u.pathname === '/move' && req.method === 'POST') {
      const { x, y } = JSON.parse(await readBody(req));
      const p = await cur();
      await p.mouse.move(x, y, { steps: 12 });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (u.pathname === '/wheel' && req.method === 'POST') {
      const { x, y, deltaX = 0, deltaY = 600 } = JSON.parse(await readBody(req));
      const p = await cur();
      const vp = p.viewportSize() || VIEW;
      const mx = Number.isFinite(Number(x)) ? Number(x) : Math.round(vp.width / 2);
      const my = Number.isFinite(Number(y)) ? Number(y) : Math.round(vp.height / 2);
      await p.mouse.move(mx, my).catch(() => {});
      await p.mouse.wheel(Number(deltaX) || 0, Number(deltaY) || 600);
      return res.end(JSON.stringify({ ok: true, x: mx, y: my, deltaY: Number(deltaY) || 600 }));
    }
    if (u.pathname === '/press' && req.method === 'POST') {
      const { key } = JSON.parse(await readBody(req));
      const p = await cur();
      await p.keyboard.press(key);
      return res.end(JSON.stringify({ ok: true, key }));
    }
    if (u.pathname === '/eval' && req.method === 'POST') {
      const { js } = JSON.parse(await readBody(req));
      const p = await cur();
      return res.end(JSON.stringify({ ok: true, out: await p.evaluate(js) }));
    }
    if (u.pathname === '/openshare' && req.method === 'POST') {
      const p = await cur();
      for (const dismissText of ['我知道了', '暂不', '以后再说']) {
        const tut = p.getByText(dismissText, { exact: true });
        if (await tut.count()) {
          await tut.first().click({ timeout: 2000 }).catch(() => {});
          await p.waitForTimeout(500);
        }
      }
      const shareButtonCount = await p.locator('[data-e2e="video-player-share"]:visible').count().catch(() => 0);
      const diag = { viewport: p.viewportSize() || VIEW };
      const open = await openSharePanel(p, diag);
      if (!open) {
        const file = path.join(SHOT_DIR, `sharefail-${TAG}-${Date.now()}.png`);
        await p.screenshot({ path: file }).catch(() => {});
        const title = await p.title().catch(() => '');
        return res.end(JSON.stringify({
          ok: false, error: 'share panel did not open', shot: file, url: p.url(), title, shareButtonCount,
          ...diag,
        }));
      }
      await visibleFriendButtons(p).first().waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
      const rows = await shareRows(p);
      return res.end(JSON.stringify({ ok: true, panelOpen: true, count: rows.length, rows }));
    }
    if (u.pathname === '/friends') {
      const p = await cur();
      await p.evaluate(HELPERS);
      const rows = await p.evaluate(() => window.__dy.rows());
      return res.end(JSON.stringify({ ok: true, rows }));
    }
    if (u.pathname === '/send' && req.method === 'POST') {
      const { name, userid, confirm } = JSON.parse(await readBody(req));
      const wantedUid = String(userid || '').trim();
      const wantedName = String(name || '').trim();
      const p = await cur();
      await visibleFriendButtons(p).first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      const rows = await shareRows(p);
      let target = null;
      let match = '';
      if (wantedUid) {
        // UID is authoritative: never fall back to a nickname match, which could hit a
        // different person after a rename or a recycled nickname.
        const byUid = rows.filter((r) => String(r.userid || '').trim() === wantedUid);
        if (!byUid.length) {
          return res.end(JSON.stringify({
            ok: false, error: 'friend uid not found', userid: wantedUid,
            visible: rows.slice(0, 40).map((r) => ({ name: r.name, userid: r.userid })),
          }));
        }
        if (byUid.length > 1) {
          return res.end(JSON.stringify({ ok: false, error: 'ambiguous uid', candidates: byUid }));
        }
        target = byUid[0];
        match = 'uid';
      } else {
        if (!wantedName) return res.end(JSON.stringify({ ok: false, error: 'friend name required' }));
        const exact = rows.filter((r) => r.name === wantedName);
        const partial = rows.filter((r) => r.name.includes(wantedName));
        const pool = exact.length ? exact : partial;
        if (!pool.length) {
          return res.end(JSON.stringify({ ok: false, error: 'friend not found', visible: rows.map((r) => r.name) }));
        }
        if (pool.length > 1) {
          return res.end(JSON.stringify({ ok: false, error: 'ambiguous name', candidates: pool }));
        }
        target = pool[0];
        match = exact.length ? 'exact' : 'partial';
      }
      if (!confirm) {
        return res.end(JSON.stringify({ ok: true, dryRun: true, target, match }));
      }
      const captureOnly = !!POC_CAPTURE_DIR && POC_ABORT_SEND;
      const error = await clickShareTarget(p, target, captureOnly);
      if (error) {
        const file = path.join(SHOT_DIR, `sharefail-${TAG}-${Date.now()}.png`);
        await p.screenshot({ path: file }).catch(() => {});
        return res.end(JSON.stringify({ ok: false, error, shot: file }));
      }
      if (!captureOnly) await p.waitForTimeout(2500);
      const text = (await p.innerText('body').catch(() => '')).replace(/\s+/g, ' ');
      const toast = text.match(/(分享成功|已分享|发送成功|已发送)/);
      const file = path.join(SHOT_DIR, `sent-${TAG}-${Date.now()}.png`);
      await p.screenshot({ path: file });
      return res.end(JSON.stringify({ ok: true, sent: true, target, match, toast: toast ? toast[1] : null, shot: file }));
    }
    if (u.pathname === '/screen') {
      const p = await cur();
      const jpeg = u.searchParams.get('format') === 'jpeg';
      const buf = await p.screenshot(jpeg ? { type: 'jpeg', quality: 65, timeout: 3500 } : { type: 'png' });
      res.setHeader('Content-Type', jpeg ? 'image/jpeg' : 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(buf);
    }
    if (u.pathname === '/window' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const p = await cur();
      const cdp = await ctx.newCDPSession(p);
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      let out;
      if (body.minimized === true || body.show === false) {
        // A window moved to (-20000,-20000) is clamped by macOS/AppKit to the nearest display
        // edge and can leave a ~40px sliver visible on multi-monitor setups. Minimizing keeps
        // it invisible while Playwright still renders frames (backgrounding is disabled).
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
        out = { ok: true, visible: false, state: 'minimized' };
      } else {
        const pos = env.browser.visiblePosition;
        const [left, top] = pos.split(',').map(Number);
        // restore from minimized first; a single call that also sets bounds is ignored on macOS,
        // and the window needs a moment to leave the minimized state before bounds apply
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
        await new Promise((resolve) => setTimeout(resolve, 350));
        await cdp.send('Browser.setWindowBounds', {
          windowId,
          bounds: { left, top, width: VIEW.width, height: VIEW.height, windowState: 'normal' },
        });
        out = { ok: true, visible: true, position: pos };
      }
      await cdp.detach().catch(() => {});
      return res.end(JSON.stringify(out));
    }
    if (POC_CAPTURE_DIR && u.pathname === '/poc/bundle') {
      return res.end(JSON.stringify({ cookies: await ctx.cookies(), lastSend: pocLastSend, lastCreate: pocLastCreate }));
    }
    if (u.pathname === '/quit') {
      res.end(JSON.stringify({ ok: true, closing: true }));
      setTimeout(closeBrowser, 150);
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: e.message.split('\n')[0] }));
  }
});

const SINGLETON_LOCKS = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];

/**
 * Remove stale Chromium profile singleton lock files left behind by a killed process or a
 * recreated Docker container (where the container hostname changes on every image update).
 */
function cleanStaleProfileLocks(profileDir, { isDocker = process.env.DF_DOCKER === '1', hostname = os.hostname() } = {}) {
  const lockPath = path.join(profileDir, 'SingletonLock');
  let stat;
  try {
    stat = fs.lstatSync(lockPath);
  } catch (e) {
    return false;
  }
  let stale = false;
  if (stat.isSymbolicLink()) {
    try {
      const target = fs.readlinkSync(lockPath);
      const match = /^(.+)-(\d+)$/.exec(target);
      if (!match) {
        stale = true;
      } else {
        const [, lockHost, pidStr] = match;
        const pid = Number(pidStr);
        if (lockHost !== hostname) {
          stale = Boolean(isDocker);
        } else if (!Number.isInteger(pid) || pid <= 0) {
          stale = true;
        } else {
          try {
            process.kill(pid, 0);
            stale = false;
          } catch (err) {
            stale = err && err.code === 'ESRCH';
          }
        }
      }
    } catch (e) {
      stale = true;
    }
  } else {
    stale = Boolean(isDocker);
  }
  if (!stale) return false;
  for (const name of SINGLETON_LOCKS) {
    try { fs.rmSync(path.join(profileDir, name), { force: true }); } catch (e) {}
  }
  return true;
}

function shouldSeedCookies(existing = [], seed = []) {
  if (!Array.isArray(seed) || !seed.length) return false;
  const authOf = (list) => {
    const map = new Map();
    for (const c of list || []) {
      if (c && AUTH_COOKIE.test(c.name) && c.value) map.set(c.name, String(c.value));
    }
    return map;
  };
  const current = authOf(existing);
  if (!current.size) return true;
  const incoming = authOf(seed);
  if (!incoming.size) return false;
  for (const name of ['sessionid', 'sessionid_ss', 'sid_tt']) {
    if (incoming.has(name) && current.get(name) !== incoming.get(name)) return true;
  }
  return false;
}

/**
 * Init script that silently blocks external/custom URL schemes (e.g. douyin://, snssdk1128://)
 * so Chromium on Linux/macOS/Windows does not pop up a native "Open xdg-open?" dialog over
 * the login QR code or background auto-refresh flow.
 */
function externalProtocolGuardScript() {
  return `(() => {
  const SAFE_SCHEME = /^(?:https?|about|blob|data|javascript|wss?):/i;
  const HAS_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
  const isExternal = (raw) => {
    const val = String(raw ?? '').trim();
    return Boolean(val) && HAS_SCHEME.test(val) && !SAFE_SCHEME.test(val);
  };
  try {
    const origOpen = window.open;
    if (typeof origOpen === 'function') {
      window.open = function (url, ...rest) {
        if (isExternal(url)) return null;
        return origOpen.call(this, url, ...rest);
      };
    }
  } catch (e) {}
  try {
    const origAnchorClick = HTMLAnchorElement.prototype.click;
    if (typeof origAnchorClick === 'function') {
      HTMLAnchorElement.prototype.click = function (...args) {
        if (isExternal(this.getAttribute?.('href') || this.href)) return undefined;
        return origAnchorClick.apply(this, args);
      };
    }
  } catch (e) {}
  try {
    document.addEventListener('click', (e) => {
      const a = e.target && typeof e.target.closest === 'function' ? e.target.closest('a[href]') : null;
      if (a && isExternal(a.getAttribute('href') || a.href)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
  } catch (e) {}
  try {
    const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
    if (desc && typeof desc.set === 'function') {
      Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set(val) {
          if (isExternal(val)) return;
          return desc.set.call(this, val);
        },
      });
    }
  } catch (e) {}
  try {
    const origSetAttr = Element.prototype.setAttribute;
    if (typeof origSetAttr === 'function') {
      Element.prototype.setAttribute = function (name, value) {
        const attr = String(name || '').toLowerCase();
        const tag = String(this.tagName || '').toUpperCase();
        if (((attr === 'src' && (tag === 'IFRAME' || tag === 'FRAME' || tag === 'EMBED'))
          || (attr === 'data' && tag === 'OBJECT')) && isExternal(value)) {
          return undefined;
        }
        return origSetAttr.call(this, name, value);
      };
    }
  } catch (e) {}
})();`;
}

if (require.main === module) {
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, closeBrowser);
  if (process.send) process.once('disconnect', closeBrowser);
  (async () => {
    fs.mkdirSync(PROFILE, { recursive: true });
    cleanStaleProfileLocks(PROFILE);
    const readOnlyLaunch = {
      headless: LOGIN_WORKSPACE ? false : env.browser.headless,
      viewport: { width: env.browser.viewportWidth, height: env.browser.viewportHeight },
      locale: env.browser.locale,
      args: [`--window-position=${POS}`],
      handleSIGINT: false,
      handleSIGTERM: false,
    };
  const deviceLaunch = deviceProfile.launchOptions(DEVICE);
  const launch = {
    ...readOnlyLaunch,
    ...deviceLaunch,
    args: [...(readOnlyLaunch.args || []), ...(deviceLaunch.args || [])],
  };
  if (env.browser.executablePath) launch.executablePath = env.browser.executablePath;
  else launch.channel = env.browser.channel;
  launching = chromium.launchPersistentContext(PROFILE, launch);
  ctx = await launching;
  if (closing) return;
  try {
    await ctx.addInitScript({ content: externalProtocolGuardScript() });
  } catch (e) {}
  if (DEVICE) {
    try {
      await ctx.addInitScript({ content: deviceProfile.initScript(DEVICE) });
    } catch (e) {}
    ctx.on('page', (p) => { applyDeviceToPage(p).catch(() => {}); });
    console.log(`device profile: ${DEVICE.id} chrome/${DEVICE.major} viewport=${VIEW.width}x${VIEW.height}`);
  }
  const seedCookiesFile = process.env.POC_SEED_COOKIES_FILE;
  if (seedCookiesFile && fs.existsSync(seedCookiesFile)) {
    try {
      const existing = await ctx.cookies('https://www.douyin.com');
      const seed = JSON.parse(fs.readFileSync(seedCookiesFile, 'utf8'));
      if (shouldSeedCookies(existing, seed)) {
        try {
          await ctx.addCookies(seed);
        } catch (e) {
          for (const c of seed) {
            await ctx.addCookies([c]).catch(() => {});
          }
        }
      }
    } catch (e) {}
  }
  page = ctx.pages()[0] || (await ctx.newPage());
  await applyDeviceToPage(page);
  if (POC_CAPTURE_DIR) {
    pocWire(ctx, page);
    if (POC_ABORT_SEND) {
      await ctx.route(SEND_ABORT_RE, async (route) => {
        await route.abort().catch(() => {});
      });
    }
  }
  // hidden mode: an off-screen x/y is clamped by macOS/AppKit to the nearest display edge and can
  // leave a sliver visible on multi-monitor setups, so minimize before navigating instead.
  // Skip minimizing in Docker because Xvfb :99 is already off-screen and minimizing suspends X11 paint/hover.
  if (!LOGIN_WORKSPACE && !DOCKER_DISPLAY && !env.browser.headless) {
    try {
      const cdp = await ctx.newCDPSession(page);
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
      await cdp.detach();
    } catch (e) {
      console.error('minimize failed:', e.message.split('\n')[0]);
    }
  }
  await page.goto(DOUYIN_HOME, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (LOGIN_WORKSPACE) await openLoginPrompt(page);
  else await page.waitForTimeout(5000);
  server.listen(PORT, '127.0.0.1', () => {
    const port = server.address().port;
    console.log(`READY profile=${PROFILE} port=${port} url=${page.url()}`);
    process.send?.({ type: 'browser-ready', port });
  });
  })().catch((e) => {
    if (closing) return;
    console.error('FAILED:', e.message.split('\n')[0]);
    process.exit(1);
  });
}

module.exports = { shouldAbortSendUrl, SEND_ABORT_RE, isCreateUrl, isCreateRequest, openSharePanel, clickShareTarget, cleanStaleProfileLocks, shouldSeedCookies, resolveWindowPosition, externalProtocolGuardScript };
