/**
 * @file Export a pure-HTTP send session: cookies + one aborted (captured) send template.
 *
 * Runs a short-lived, minimized browser through one "share to friend" flow while browser-server's
 * POC capture hooks record the outgoing /v1/message/send request and ABORT it. Nothing is
 * delivered during export; the captured request becomes the template used by api-sender.js.
 *
 * The exported file contains login cookies and a session ticket: it is written with mode 0600
 * under DATA_DIR and should be refreshed periodically (default max age 12h, see api-session.js).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const env = require('./env');
const repos = require('./repos');
const apiSession = require('./api-session');
const sessionRefresh = require('./session-refresh');
const { EXTRACT, OPEN_STEP } = require('./picker');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function exited(child, timeout) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (closed) => {
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(closed);
    };
    const onExit = () => done(true);
    const timer = setTimeout(() => done(false), timeout);
    child.once('exit', onExit);
  });
}

// The login workspace and exporter each own the specific child they launch. The ephemeral
// loopback port is chosen by the kernel and communicated over the private IPC channel.
function launchBrowser(profile, { port = 0, login = false, browserEnv = {} } = {}) {
  const args = [path.join(__dirname, 'browser-server.js'), '--profile', profile, '--port', String(port)];
  if (login) args.push('--login-workspace');
  const child = spawn(process.execPath, args, {
    cwd: env.ROOT,
    env: { ...process.env, ...browserEnv },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    windowsHide: true,
  });
  let actualPort = null;
  const ready = new Promise((resolve, reject) => {
    const settle = (error) => {
      clearTimeout(timer);
      child.off('message', onMessage);
      if (error) reject(error);
      else resolve(actualPort);
    };
    const onMessage = (message) => {
      if (message?.type !== 'browser-ready' || !Number.isInteger(message.port) || message.port < 1) return;
      actualPort = message.port;
      settle();
    };
    const timer = setTimeout(() => settle(new Error('浏览器启动超时，请查看容器日志')), 120000);
    child.on('message', onMessage);
    child.once('error', settle);
    child.once('exit', () => settle(new Error('浏览器已退出，请查看容器日志')));
  });
  let stopping;
  return {
    ready,
    child,
    get port() { return actualPort; },
    stop() {
      stopping ||= (async () => {
        if (actualPort && child.exitCode === null && child.signalCode === null) {
          await fetch(`http://127.0.0.1:${actualPort}/quit`, { method: 'POST', signal: AbortSignal.timeout(2000) }).catch(() => {});
          if (await exited(child, 3500)) return;
        }
        child.kill('SIGTERM');
        if (await exited(child, 2000)) return;
        child.kill('SIGKILL');
        if (!(await exited(child, 2000))) throw new Error('浏览器未退出，请稍后重试');
      })();
      return stopping;
    },
  };
}

async function browserIdentity(port) {
  const res = await fetch(`http://127.0.0.1:${port}/identity`, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error('无法读取浏览器登录状态，请稍后重试');
  return res.json();
}

function log(logger, message) {
  if (logger) logger(message);
  else console.log(message);
}

async function postJson(base, endpoint, body, timeout = 15000) {
  const res = await fetch(base + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeout),
  });
  return res.json();
}

async function stateOf(base) {
  try {
    const res = await fetch(base + '/state', { signal: AbortSignal.timeout(3000) });
    return res.ok ? await res.json() : null;
  } catch (e) {
    return null;
  }
}

const RECOMMEND_TAB_JS = `(() => {
  const norm = (s) => (s || '').replace(/\\s+/g, '');
  const nodes = [...document.querySelectorAll('a,div,span')].filter((e) => {
    if (norm(e.textContent) !== '推荐') return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.y < 520 && r.y >= 0;
  });
  if (!nodes.length) return null;
  const link = nodes.find((e) => e.tagName === 'A');
  const el = link || nodes.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + Math.min(r.height / 2, 20)), text: norm(el.textContent) };
})()`;

const OPEN_GRID_VIDEO_JS = `(() => {
  const links = [...document.querySelectorAll('a[href*="/video/"]')].filter((a) => {
    const r = a.getBoundingClientRect();
    return r.width >= 120 && r.height >= 120 && r.top >= 0 && r.top < window.innerHeight;
  });
  const el = links[0];
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), href: el.getAttribute('href') || '' };
})()`;

async function openRecommendation(base, logger) {
  // Give the recommendation feed time to fire before navigating to search. The feed request
  // is captured into POC_CAPTURE_DIR and replayed later by the pure-HTTP recommendation source.
  log(logger, '预热推荐标签（等待 feed 请求）…');
  // Opening "/?recommend=1" directly is redirected to /jingxuan (the 精选 module feed).
  // Click the actual 推荐 tab from the home page so /aweme/v1/web/tab/feed/ is captured.
  await postJson(base, '/goto', { url: 'https://www.douyin.com/' }).catch(() => ({}));
  await sleep(5000);
  const tab = await postJson(base, '/eval', { js: RECOMMEND_TAB_JS }).catch(() => null);
  if (tab && tab.out) {
    log(logger, `点击推荐 tab (${tab.out.x},${tab.out.y})`);
    await postJson(base, '/click', { x: tab.out.x, y: tab.out.y }).catch(() => ({}));
    await sleep(5000);
  } else {
    // Fallback for a different layout; if it redirects to 精选 we still keep the v2 feed.
    await postJson(base, '/goto', { url: 'https://www.douyin.com/?recommend=1' }).catch(() => ({}));
    await sleep(4000);
  }
  for (let i = 0; i < 3; i++) {
    await sleep(3000);
    await postJson(base, '/eval', { js: 'window.scrollBy(0, 600); true' }).catch(() => ({}));
  }
}

async function openSearchVideo(base, keyword, logger) {
  log(logger, `打开搜索页（关键词：${keyword}）`);
  await postJson(base, '/goto', { url: `https://www.douyin.com/search/${encodeURIComponent(keyword)}` });

  let cards = [];
  for (let i = 0; i < 10; i++) {
    await sleep(1600);
    const out = await postJson(base, '/eval', { js: EXTRACT });
    cards = out.out || [];
    if (cards.length) break;
  }
  if (!cards.length) return { hasCards: false, opened: false };
  log(logger, `找到 ${cards.length} 个视频，打开第一个`);
  const title = (cards[0].txt || '').replace(/\s+/g, ' ').trim();

  let opened = false;
  for (let tick = 0; tick < 22; tick++) {
    await sleep(1500);
    const hit = await postJson(base, '/eval', { js: OPEN_STEP(title) });
    if (hit.out) {
      await sleep(400);
      await postJson(base, '/click', { x: hit.out.x, y: hit.out.y });
      await sleep(3000);
      const state = await stateOf(base);
      if (state && /(?:[?&]modal_id=|\/video\/)\d+/.test(state.url)) {
        opened = true;
        break;
      }
    } else if (tick === 5) {
      await postJson(base, '/eval', { js: 'window.scrollBy(0, 600); true' });
    }
  }
  return { hasCards: true, opened };
}

async function driveShare({ port, friend, keyword, logger, verifyIdentity }) {
  const base = `http://127.0.0.1:${port}`;
  await openRecommendation(base, logger);
  const search = keyword ? await openSearchVideo(base, keyword, logger) : { hasCards: false, opened: false };
  if (!search.opened && keyword) {
    const message = search.hasCards ? '搜索视频详情没有打开' : '抖音搜索页没有加载出视频';
    if (!verifyIdentity) throw new Error(message);
    await verifyIdentity();
    log(logger, `${message}，改用首页推荐视频采集发送模板…`);
    await openRecommendation(base, logger);
  }

  let share = null;
  for (let i = 0; i < 4; i++) {
    if (i > 0) {
      await postJson(base, '/press', { key: 'Escape' }).catch(() => ({}));
      await sleep(300);
      const onGrid = /\/jingxuan(?:[/?#]|$)/.test(String(share?.url || '')) || share?.shareButtonCount === 0;
      let recovered = false;
      if (onGrid) {
        const card = await postJson(base, '/eval', { js: OPEN_GRID_VIDEO_JS }).catch(() => null);
        if (card?.out) {
          log(logger, `当前页未找到视频分享按钮，尝试打开视频卡片 (${card.out.x},${card.out.y})…`);
          await postJson(base, '/click', { x: card.out.x, y: card.out.y }).catch(() => ({}));
          await sleep(2500);
          recovered = true;
        }
      }
      if (!recovered) {
        log(logger, `第 ${i} 次未打开分享面板，切换到下一条视频重试…`);
        // Use mouse wheel over the player center first so feed slides advance even when keyboard focus is on the sidebar.
        await postJson(base, '/wheel', { deltaY: 600 }).catch(() => ({}));
        await sleep(500);
        await postJson(base, '/press', { key: 'ArrowDown' }).catch(() => ({}));
        await sleep(2000);
      }
    }
    share = await postJson(base, '/openshare', {}, 30000);
    if (share?.ok) break;
  }
  if (!share?.ok) {
    const err = new Error('没有等到抖音分享面板加载完成，请重试保存会话');
    err.detail = {
      url: share?.url || '',
      title: share?.title || '',
      shot: share?.shot ? path.basename(share.shot) : '',
      shareButtonCount: share?.shareButtonCount ?? null,
      ...(share?.viewport ? { viewport: share.viewport } : {}),
      ...(share?.shareBox ? { shareBox: share.shareBox } : {}),
      ...(share?.hoverError ? { hoverError: share.hoverError } : {}),
      ...(share?.clickError ? { clickError: share.clickError } : {}),
    };
    throw err;
  }
  const rows = Array.isArray(share.rows) ? share.rows : [];
  const first = rows.find((r) => r && (r.name || r.userid));
  if (!first) throw new Error('分享面板里没有可选好友，请先确认抖音里有可分享的好友');
  let chosenFriend = String(friend || '').trim();
  let chosenUid = '';
  if (!chosenFriend) {
    chosenFriend = first.name || '';
    chosenUid = first.userid ? String(first.userid) : '';
  }
  const send = () => postJson(base, '/send', { name: chosenFriend, userid: chosenUid, confirm: true }, 26000);
  log(logger, `点击好友「${chosenFriend || chosenUid}」（发送请求会被捕获并中断）`);
  let sent = await send();
  if (!sent.ok && friend && !chosenUid && ['friend not found', 'ambiguous name'].includes(sent.error)) {
    chosenFriend = first.name || '';
    chosenUid = first.userid ? String(first.userid) : '';
    log(logger, `未能匹配好友「${friend}」，改用「${chosenFriend || chosenUid}」捕获模板…`);
    sent = await send();
  }
  return { sent, friends: rows, targetFriend: chosenFriend || chosenUid, hasSearchCards: search.hasCards };
}

function captureLines(captureDir) {
  const file = path.join(captureDir, 'all.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (e) {
        return null;
      }
    })
    .filter(Boolean);
}

function findSearchUrl(captureDir) {
  const searches = captureLines(captureDir).filter((l) => l.kind === 'request' && /general\/search\/single/.test(l.url));
  return searches.length ? searches[searches.length - 1].url : null;
}

// The home page loads the recommendation feed before export drives the search page.
// Capture its URL (including the site's own signature parameters) for later pure-HTTP replay.
function isFeedRequestUrl(raw) {
  try {
    const u = new URL(String(raw));
    if (!/(^|\.)douyin\.com$/i.test(u.hostname)) return false;
    if (!/^\/aweme\/v[12]\/web\//.test(u.pathname)) return false;
    // The recommend tab uses /aweme/v1/web/tab/feed/; the selected page uses
    // /aweme/v2/web/module/feed/. Match the generic .../feed path and recommendation endpoints.
    return /\/feed\/?$/.test(u.pathname) || /recommend/i.test(u.pathname);
  } catch (e) {
    return false;
  }
}

function feedPathHints(captureDir) {
  const paths = captureLines(captureDir)
    .filter((l) => l.kind === 'request')
    .map((l) => {
      try {
        const u = new URL(String(l.url));
        return u.pathname;
      } catch (e) {
        return null;
      }
    })
    .filter((p) => p && /\/aweme\/v[12]\/web\//.test(p) && /(feed|recommend)/i.test(p));
  return [...new Set(paths)].slice(-12);
}

function findFeedRequest(captureDir) {
  const feeds = captureLines(captureDir).filter((l) => l.kind === 'request' && isFeedRequestUrl(l.url));
  if (!feeds.length) return null;
  // Prefer the 推荐 tab's GET endpoint; it is simpler to replay than the v2 module feed.
  const preferred = feeds.filter((l) => /\/aweme\/v1\/web\/tab\/feed\/?/.test(l.url));
  return preferred.length ? preferred[preferred.length - 1] : feeds[feeds.length - 1];
}

function findFeedUrl(captureDir) {
  const request = findFeedRequest(captureDir);
  return request ? request.url : null;
}

// Keep only the headers that help the replay and are safe to persist (never the cookie header;
// cookies are stored separately with restrictive file permissions).
function pickFeedHeaders(headers = {}) {
  const keep = new Set(['accept', 'accept-language', 'referer', 'user-agent', 'origin', 'uifid', 'content-type']);
  const out = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const key = String(name).toLowerCase();
    if (keep.has(key) || key.startsWith('bd-ticket-guard') || key.startsWith('x-secsdk')) {
      out[key] = String(value);
    }
  }
  return out;
}

function pickKeyword(keyword, { allowNoPool = false } = {}) {
  if (keyword) return { keyword, pool: '' };
  const pool = repos.listPools().find((p) => p.enabled);
  if (!pool && allowNoPool) return { keyword: '', pool: '' };
  if (!pool) throw new Error('没有启用的视频池');
  return { keyword: pool.keyword, pool: pool.name };
}

function chooseExportFriend({ requested = '', accountFriend = '', enabled = [], all = [] } = {}) {
  const wanted = String(requested || '').trim();
  if (wanted) return wanted;
  const names = new Set((all || []).map((f) => (typeof f === 'string' ? f : f && f.name)).filter(Boolean));
  const enabledNames = (enabled || []).filter(Boolean);
  if (accountFriend && names.has(accountFriend) && enabledNames.includes(accountFriend)) return accountFriend;
  if (enabledNames.length) return enabledNames[0];
  if (accountFriend && names.has(accountFriend)) return accountFriend;
  const first = (all || []).map((f) => (typeof f === 'string' ? f : f && f.name)).find(Boolean);
  return first || '';
}

function normalizeSeedCookies(cookies = []) {
  const mapSameSite = (v, secure) => {
    const raw = String(v || '').trim().toLowerCase();
    if (raw === 'strict') return 'Strict';
    if (raw === 'lax') return 'Lax';
    if (raw === 'none' || (raw === 'no_restriction' && secure)) return 'None';
    return null;
  };
  return (Array.isArray(cookies) ? cookies : [])
    .filter((c) => c && c.name && c.value != null && c.domain)
    .map((c) => {
      const out = {
        name: String(c.name),
        value: String(c.value),
        domain: String(c.domain),
        path: c.path ? String(c.path) : '/',
        httpOnly: !!c.httpOnly,
        secure: !!c.secure,
      };
      const exp = Number(c.expires);
      if (Number.isFinite(exp) && exp > 0) out.expires = exp;
      const ss = mapSameSite(c.sameSite, out.secure);
      if (ss) out.sameSite = ss;
      return out;
    });
}

function resolveCreateTemplate(captured, prevSession, derivedUid) {
  if (captured && captured.url && captured.bodyB64) {
    return { url: captured.url, headers: captured.headers, bodyB64: captured.bodyB64 };
  }
  const prev = prevSession && prevSession.createTemplate;
  if (!prev || !prev.url || !prev.bodyB64) return null;
  let prevUid = apiSession.extractUid(prevSession);
  if (!prevUid) {
    try {
      const { createTemplateUsers } = require('./api-proto');
      prevUid = apiSession.normalizeUid(createTemplateUsers(prev.bodyB64)[1]);
    } catch (e) {}
  }
  if (derivedUid && prevUid && prevUid !== derivedUid) return null;
  return { url: prev.url, headers: prev.headers, bodyB64: prev.bodyB64 };
}

/**
 * With commit=false, the Docker coordinator validates and publishes the captured bundle.
 */
async function exportSession({
  accountLabel = process.env.ACCOUNT || null, account, keyword, friend, logger, profileDir,
  expectedUid, commit = true, seedExisting = true, onBrowserReady, videoSource = 'pool',
} = {}) {
  if (process.env.DF_DOCKER === '1' && commit) {
    throw new Error('Docker 部署请通过 Web 面板刷新会话，以校验登录账号并协调浏览器使用');
  }
  const acc = account || repos.getAccount(accountLabel || repos.getSetting('activeAccount', null));
  if (!acc) throw new Error('没有账号，请先 init 或导入数据');
  const prevSession = seedExisting ? apiSession.load(acc.label) : null;
  const enabledFriends = acc.id == null ? [] : repos.listEnabledFriendNames(acc.id);
  const allFriends = acc.id == null ? [] : repos.listFriends(acc.id);
  const targetFriend = chooseExportFriend({
    requested: friend,
    accountFriend: acc.friend,
    enabled: enabledFriends,
    all: allFriends,
  });

  if (commit && await stateOf(`http://127.0.0.1:${acc.port}`)) {
    log(logger, '浏览器正在运行，先关闭它再导出会话…');
    const closed = await sessionRefresh.closeBrowser(acc.port);
    if (!closed) {
      throw new Error('浏览器仍在运行，无法导出会话；请关闭抖音画面后重试');
    }
  }

  const chosen = videoSource === 'recommend' && !commit && !keyword
    ? { keyword: '', pool: '' }
    : pickKeyword(keyword, { allowNoPool: !commit && !!expectedUid });
  const captureRoot = commit ? env.DATA_DIR : env.RUN_DIR;
  fs.mkdirSync(captureRoot, { recursive: true });
  const captureDir = fs.mkdtempSync(path.join(captureRoot, 'api-capture-'));
  let browser;
  try {
    const seedCookies = normalizeSeedCookies(prevSession?.cookies);
    const browserEnv = { POC_CAPTURE_DIR: captureDir, POC_ABORT_SEND: '1', POC_SEED_COOKIES_FILE: '' };
    if (seedCookies.length) {
      browserEnv.POC_SEED_COOKIES_FILE = path.join(captureDir, 'seed-cookies.json');
      fs.writeFileSync(browserEnv.POC_SEED_COOKIES_FILE, JSON.stringify(seedCookies), { mode: 0o600 });
    }
    const profile = profileDir || env.browserProfileDir(acc.profile_dir);
    log(logger, '启动临时浏览器…');
    browser = launchBrowser(profile, { port: commit ? acc.port : 0, browserEnv });
    const port = await browser.ready;
    onBrowserReady?.(port);
    const base = `http://127.0.0.1:${port}`;
    const identify = async () => {
      if (!expectedUid) return;
      const identity = await browserIdentity(port);
      if (!identity.ok) {
        const httpStatus = /^http-(\d{3})$/.exec(identity.reason)?.[1];
        const detail = httpStatus ? `（HTTP ${httpStatus}）` : identity.reason === 'invalid-response' ? '（抖音返回格式异常）' : '';
        throw new Error(`暂时无法验证浏览器登录身份${detail}，请稍后重试`);
      }
      if (identity.challenge || !identity.loggedIn) {
        throw Object.assign(new Error('浏览器需要重新登录或完成人工验证'), { code: 'NEEDS_LOGIN' });
      }
      if (identity.uid !== expectedUid) throw Object.assign(new Error('浏览器登录的抖音账号与绑定账号不一致'), { code: 'UID_MISMATCH' });
    };
    await identify();

    const drive = await driveShare({
      port, friend: targetFriend, keyword: chosen.keyword, logger,
      verifyIdentity: !commit && expectedUid ? identify : null,
    });
    await identify();
    if (!drive.sent?.ok) {
      const details = {
        'share button unavailable': '好友的分享按钮已不可点击，请重试保存会话',
        'send request not captured': '点击好友后没有收到抖音发送请求，请重试保存会话',
        'friend not found': '分享面板里找不到可用于保存会话的好友',
        'friend uid not found': '分享面板里找不到可用于保存会话的好友',
        'ambiguous name': '分享面板里有多个相同昵称的好友，无法确认分享对象',
        'ambiguous uid': '分享面板里有多个相同好友条目，无法确认分享对象',
      };
      const detail = details[drive.sent?.error] || '没有完成抖音分享操作，请重试保存会话';
      log(logger, detail + (drive.sent?.shot ? `（截图：${path.basename(drive.sent.shot)}）` : ''));
      throw new Error(detail);
    }

    const bundleRes = await fetch(base + '/poc/bundle', { signal: AbortSignal.timeout(10000) });
    const bundle = await bundleRes.json();
    if (!bundle || !bundle.lastSend || !bundle.lastSend.bodyB64) {
      throw new Error('已点击分享，但没有保存到发送请求模板，请重试保存会话');
    }
    if (!Array.isArray(bundle.cookies) || !bundle.cookies.length) {
      throw new Error('没有捕获到 cookies');
    }
    const searchUrl = drive.hasSearchCards ? findSearchUrl(captureDir) : null;
    const feedRequest = findFeedRequest(captureDir);
    const oldFeed = commit ? prevSession : null;
    const feedUrl = (feedRequest && feedRequest.url) || oldFeed?.feedUrl || null;
    if (!searchUrl && (commit || !feedUrl)) {
      throw new Error('没有取得可用的搜索或推荐选片会话，请重试保存会话');
    }
    const feedHeaders = feedRequest
      ? pickFeedHeaders(feedRequest.headers)
      : (oldFeed?.feedHeaders || {});
    const feedPaths = feedPathHints(captureDir);
    if (!feedUrl) {
      log(logger, '提示：没有捕获到首页推荐 feed 请求；推荐视频源将不可用（重新导出或确认首页能加载推荐流）');
      if (feedPaths.length) log(logger, `捕获到的相关请求路径：${feedPaths.join(', ')}`);
      else log(logger, '捕获到的相关请求路径：无（首页可能停留在登录/验证页，或推荐流由其他方式加载）');
      repos.logEvent('feed-capture-missing', { account: acc.label, paths: feedPaths });
    } else if (feedRequest) {
      repos.logEvent('feed-captured', { account: acc.label, path: (() => { try { return new URL(feedUrl).pathname; } catch (e) { return ''; } })() });
    }

    const effectiveFriend = (drive && drive.targetFriend) || targetFriend || '';
    const friends = (drive.friends || [])
      .filter((row) => row && row.name && row.userid)
      .map((row) => ({ name: row.name, userid: String(row.userid) }));
    const session = {
      version: 4,
      createdAt: new Date().toISOString(),
      account: acc.label,
      accountName: '',
      friend: effectiveFriend,
      keyword: chosen.keyword,
      pool: chosen.pool,
      searchUrl,
      feedUrl,
      feedHeaders,
      feedMethod: feedRequest ? (feedRequest.method || 'GET') : (oldFeed?.feedMethod || 'GET'),
      feedBodyB64: (feedRequest && feedRequest.bodyB64) || oldFeed?.feedBodyB64 || null,
      feedPaths,
      template: {
        url: bundle.lastSend.url,
        headers: bundle.lastSend.headers,
        bodyB64: bundle.lastSend.bodyB64,
      },
      createTemplate: null,
      friends,
      cookies: bundle.cookies,
    };

    // derive the account nickname and Douyin UID from the captured self user id (the second user
    // in the conversation/create template also appears in the recent-friends list under its nickname)
    let accountName = '';
    let derivedUid = apiSession.normalizeUid(expectedUid) || apiSession.extractUid(prevSession);
    if (!derivedUid && bundle.lastCreate && bundle.lastCreate.bodyB64) {
      try {
        const { createTemplateUsers } = require('./api-proto');
        derivedUid = apiSession.normalizeUid(createTemplateUsers(bundle.lastCreate.bodyB64)[1]);
      } catch (e) {}
    }
    if (!derivedUid) {
      try {
        const identity = await browserIdentity(port);
        if (identity && identity.loggedIn) {
          derivedUid = apiSession.normalizeUid(identity.uid);
          if (!accountName && identity.nickname) accountName = String(identity.nickname).trim();
        }
      } catch (e) {}
    }
    session.createTemplate = resolveCreateTemplate(bundle.lastCreate, prevSession, derivedUid);
    if (!accountName && session.createTemplate && session.createTemplate.bodyB64) {
      try {
        const { createTemplateUsers } = require('./api-proto');
        const users = createTemplateUsers(session.createTemplate.bodyB64);
        const self = friends.find((f) => f.userid === users[1]);
        if (self) accountName = self.name;
      } catch (e) {}
    }
    if (derivedUid) session.douyinUid = derivedUid;
    session.accountName = accountName || acc.display_name || acc.label;
    const file = commit ? apiSession.save(session, acc.label, { uid: derivedUid }) : null;
    if (commit && !acc.display_name && accountName) {
      repos.updateAccountDisplayName(acc.id, accountName);
      log(logger, `账户显示名已更新为「${accountName}」`);
    }
    if (file) log(logger, `会话已保存：${file}`);
    log(logger, `账号 ${acc.label} → 模板捕获好友 ${effectiveFriend || '-'}，模板 ${bundle.lastSend.bodyB64.length} base64 字符，cookies ${bundle.cookies.length} 条`);
    return {
      ok: true,
      file,
      account: acc.label,
      accountName: accountName || acc.display_name || acc.label,
      friend: effectiveFriend,
      keyword: chosen.keyword,
      friends: friends.length,
      hasCreateTemplate: !!session.createTemplate,
      hasFeedUrl: !!feedUrl,
      feedPaths,
      session,
    };
  } finally {
    try {
      await browser?.stop();
    } finally {
      fs.rmSync(captureDir, { recursive: true, force: true });
    }
  }
}

module.exports = { exportSession, launchBrowser, browserIdentity, chooseExportFriend, normalizeSeedCookies, resolveCreateTemplate, driveShare, findSearchUrl, findFeedRequest, findFeedUrl, feedPathHints, isFeedRequestUrl, pickFeedHeaders, captureLines };
