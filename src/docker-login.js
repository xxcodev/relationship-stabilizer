const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const env = require('./env');
const db = require('./db');
const repos = require('./repos');
const service = require('./service');
const apiSession = require('./api-session');
const apiExport = require('./api-export');
const sessionRefresh = require('./session-refresh');
const deviceProfile = require('./device-profile');

const WORKSPACE_TTL_MS = 10 * 60 * 1000;
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const PROFILE_ROOT = path.join(env.DATA_DIR, 'browser-profiles');
const BOUND_UID = 'dockerLoginUid';
const validProfileRef = (ref) => typeof ref === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(ref);

function problem(message, statusCode = 409, detail) {
  return Object.assign(new Error(message), { statusCode, detail });
}

function uidValue(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  const uid = String(value ?? '').trim();
  return /^\d{1,32}$/.test(uid) ? uid : '';
}

function profileFor(acc, session) {
  if (validProfileRef(session?.profileRef)) return path.join(PROFILE_ROOT, session.profileRef);
  const old = path.resolve(acc.profile_dir || env.DATA_DIR);
  const relative = path.relative(env.DATA_DIR, old);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return env.browserProfileDir(old);
  }
  return path.join(PROFILE_ROOT, 'account-' + acc.id);
}

async function readSessionIdentity(session) {
  const cookies = (Array.isArray(session?.cookies) ? session.cookies : [])
    .filter((c) => c?.name && c.value != null && (!c.domain || /^(?:\.)?(?:www\.)?douyin\.com$/i.test(c.domain)))
    .map((c) => c.name + '=' + c.value).join('; ');
  if (!cookies) throw problem('会话缺少可用于验证身份的 Cookie');
  let response;
  try {
    response = await fetch(sessionRefresh.SELF_PROFILE_URL, {
      headers: {
        cookie: cookies, accept: 'application/json', referer: 'https://www.douyin.com/',
        'user-agent': deviceProfile.userAgent(),
        ...deviceProfile.clientHintHeaders(),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw problem('暂时无法连接抖音验证身份，请稍后重试', 502);
  }
  const identity = sessionRefresh.readSelfIdentity(response.status, await response.text().catch(() => ''));
  if (!identity.ok) throw problem('抖音暂时无法验证身份，请稍后重试', 502);
  if (!identity.loggedIn) throw problem('抖音登录会话已失效，请重新扫码');
  return { uid: identity.uid, nickname: identity.nickname };
}

function validUrl(value, validate) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && validate(url);
  } catch {
    return false;
  }
}

function videoSource(acc) {
  return acc.id != null
    ? repos.getAccountSetting(acc.id, 'videoSource', 'pool')
    : repos.getSetting('videoSource', 'pool');
}

function sourceWarning(acc, session) {
  if (!session?.feedUrl || session.searchUrl || videoSource(acc) === 'recommend') return null;
  return '本次没有取得视频池搜索会话。在「配置 → 视频来源」切换到「抖音默认推荐（纯 API）」即可使用推荐选片。';
}

function validateBundle(acc, session) {
  const status = apiSession.status(session, null);
  if (!status.valid || status.ageHours === null) throw problem('会话不完整或已过期，请重新导出', 400);
  const base64 = (value) => typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
  const webApi = (url, endpoint) => url.hostname === 'www.douyin.com' && url.pathname.startsWith('/aweme/') && endpoint.test(url.pathname);
  const imApi = (url, endpoint) => url.hostname === 'imapi.douyin.com' && endpoint.test(url.pathname);
  if (!base64(session.template.bodyB64) || !validUrl(session.template.url, (u) => imApi(u, /^\/v1\/message\/send\/?$/))
    || (session.createTemplate && (!base64(session.createTemplate.bodyB64)
      || !validUrl(session.createTemplate.url, (u) => imApi(u, /^\/v[12]\/conversation\/create\/?$/))))
    || (session.searchUrl && !validUrl(session.searchUrl, (u) => webApi(u, /\/search\/single\/?$/)))
    || (session.feedUrl && !validUrl(session.feedUrl, (u) => webApi(u, /\/feed\/?$|recommend/i)))) {
    throw problem('会话包含无法识别的接口地址，请重新导出', 400);
  }
  if (!session.feedUrl && videoSource(acc) === 'recommend') throw problem('未获得推荐选片会话，请重新导出', 400);
  if (!session.searchUrl && !session.feedUrl) throw problem('未获得搜索或推荐选片会话，请重新导出', 400);
  return status;
}

function createDockerLogin({
  launchBrowser = apiExport.launchBrowser,
  browserIdentity = apiExport.browserIdentity,
  exportSession = apiExport.exportSession,
  verifyIdentity = readSessionIdentity,
  onUpdated = () => {},
} = {}) {
  const operations = new Map();
  const workspaces = new Map();
  const refreshJobs = new Map();
  let desktop = null;
  let exporting = false;
  let timer;
  let closed = false;

  function assertIdle(label) {
    if (operations.has(label)) throw problem('该账号正在登录或刷新会话，请稍后重试');
  }

  function boundUid(acc) {
    if (!acc?.id || !repos.hasAccountSetting(acc.id, BOUND_UID)) return '';
    return uidValue(repos.getAccountSetting(acc.id, BOUND_UID, ''));
  }

  async function existingUid(acc, session) {
    return boundUid(acc) || (session?.cookies?.length
      ? uidValue((await verifyIdentity(session).catch(() => ({}))).uid)
      : '');
  }

  function validateUid(acc, targetUid, expectedUid, confirmUid) {
    const uid = uidValue(targetUid);
    if (!uid) throw problem('暂时无法验证抖音账号身份');
    if (expectedUid && uid !== expectedUid) throw problem('扫码账号与绑定的抖音 UID 不同，原会话已保留');
    if (repos.listAccounts().some((row) => row.id !== acc.id && boundUid(row) === uid)) {
      throw problem('该抖音账号已绑定到另一个账号');
    }
    if (acc.id != null && !expectedUid && confirmUid !== uid) {
      throw problem('首次绑定现有账号，请确认此抖音 UID', 409, { requiresConfirmation: true, uid });
    }
    return uid;
  }

  // One same-directory rename publishes the session and its browser profile reference together.
  function persist(acc, session, { uid, profileRef, newAccount } = {}) {
    const conn = db.open();
    const previous = apiSession.load(acc.label);
    let saved = acc;
    let wroteSession = false;
    conn.exec('BEGIN');
    try {
      if (newAccount) {
        const accounts = repos.listAccounts();
        if (accounts.some((row) => row.label === acc.label)) throw problem('该账号名称已被使用');
        const port = newAccount.port || Math.max(9333, ...accounts.map((row) => Number(row.port))) + 1;
        if (port > 65535 || accounts.some((row) => Number(row.port) === port)) throw problem('该端口已被使用');
        saved = repos.upsertAccount({ label: acc.label, profileDir: profileFor(acc, { profileRef }), port, enabled: false });
        repos.updateAccountDisplayName(saved.id, newAccount.name || newAccount.nickname || acc.label);
        repos.replaceBands(saved.id, [
          { name: '早间', startMin: 9 * 60, endMin: 12 * 60, minCount: 1, maxCount: 2 },
          { name: '下午', startMin: 14 * 60, endMin: 18 * 60, minCount: 2, maxCount: 4 },
          { name: '晚间', startMin: 20 * 60, endMin: 23 * 60, minCount: 2, maxCount: 4 },
        ]);
        if (newAccount.friend) repos.addFriend(saved.id, newAccount.friend);
        repos.seedAccountDefaults(saved.id);
        // Only adopt the panel when there is no usable active account (first account after a full delete).
        const activeSetting = repos.getSetting('activeAccount', null);
        if (!activeSetting || !repos.getAccount(activeSetting)) {
          repos.setSetting('activeAccount', saved.label);
        }
      } else if (repos.getAccount(acc.label)?.id !== acc.id) {
        throw problem('目标账号已变化，请重新登录');
      }
      repos.setAccountSetting(saved.id, BOUND_UID, JSON.stringify(uid));
      const payload = { ...session, account: saved.label, dockerLoginUid: uid, douyinUid: uid };
      if (validProfileRef(profileRef)) payload.profileRef = profileRef;
      else delete payload.profileRef;
      apiSession.save(payload, saved.label, { uid });
      wroteSession = true;
      conn.exec('COMMIT');
    } catch (error) {
      try { conn.exec('ROLLBACK'); } catch {}
      if (wroteSession) {
        if (previous) apiSession.save(previous, saved.label);
        else apiSession.clearAccount(saved.label);
      }
      throw error;
    }
    if (newAccount) service.restartScheduler();
    try { onUpdated(saved); } catch {}
    return saved;
  }

  const active = (workspace) => workspace && ['starting', 'waiting', 'challenge', 'logged-in'].includes(workspace.state);
  function canView(id) {
    const workspace = workspaces.get(id);
    return active(workspace) && workspace.expiresAt > Date.now() && !!workspace.browser.port;
  }

  function view(workspace) {
    const { id, label, state, expiresAt, uid, nickname, requiresConfirmation, error, notice } = workspace;
    return {
      ok: true, id, label, state, expiresAt, uid, nickname, requiresConfirmation, error, notice,
      qrAvailable: state === 'waiting',
      screenAvailable: state === 'exporting' && !!workspace.exportPort,
      novncUrl: canView(id)
        ? '/login-desktop/' + id + '/vnc.html?autoconnect=1&resize=scale&path=login-desktop%2F' + id + '%2Fwebsockify'
        : null,
    };
  }

  function lookup(id) {
    const workspace = workspaces.get(String(id || ''));
    if (!workspace) throw problem('登录工作区已关闭，请重新打开', 404);
    return workspace;
  }

  function retire(workspace) {
    clearTimeout(workspace.timeout);
    operations.delete(workspace.label);
    if (desktop === workspace) desktop = null;
    workspace.finishedAt = Date.now();
  }

  async function discard(workspace, state, error) {
    if (!active(workspace)) return;
    workspace.state = state;
    workspace.error = error;
    try {
      await workspace.browser.stop();
      fs.rmSync(workspace.staging, { recursive: true, force: true });
    } finally {
      retire(workspace);
    }
  }

  function start({ label: inputLabel, name, friend, port: inputPort } = {}) {
    if (closed || desktop || exporting) throw problem('登录浏览器正在使用，请稍后重试');
    const id = randomUUID();
    const label = inputLabel ? String(inputLabel).trim() : 'dy-' + id.slice(0, 12);
    if (!label || /[\\/]|\.json$/i.test(label)) throw problem('账号标识无效', 400);
    const acc = inputLabel ? repos.getAccount(label) : { label };
    if (!acc) throw problem('账号不存在', 404);
    assertIdle(label);
    const port = Number(inputPort) || null;
    if (port && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw problem('账号端口无效', 400);
    fs.mkdirSync(PROFILE_ROOT, { recursive: true, mode: 0o700 });
    const staging = fs.mkdtempSync(path.join(PROFILE_ROOT, '.login-'));
    let browser;
    try {
      browser = launchBrowser(staging, { login: true, browserEnv: { POC_CAPTURE_DIR: '', POC_ABORT_SEND: '', POC_SEED_COOKIES_FILE: '' } });
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    const workspace = {
      id, label, acc, browser, staging, state: 'starting', expiresAt: Date.now() + WORKSPACE_TTL_MS,
      newAccount: inputLabel ? null : {
        name: String(name || '').trim().slice(0, 40), friend: String(friend || '').trim().slice(0, 80), port,
      },
    };
    operations.set(label, 'login');
    workspaces.set(id, workspace);
    desktop = workspace;
    workspace.timeout = setTimeout(() => {
      discard(workspace, 'cancelled', '登录工作区已超时').catch(() => {});
    }, WORKSPACE_TTL_MS);
    workspace.timeout.unref();
    browser.ready.then(() => {
      if (workspace.state !== 'starting') return;
      workspace.state = 'waiting';
      browser.child?.once('exit', () => discard(workspace, 'error', '浏览器已退出，请重新打开登录工作区').catch(() => {}));
    }, (error) => discard(workspace, 'error', error.message)).catch(() => {});
    return view(workspace);
  }

  async function status(id) {
    const workspace = lookup(id);
    if (!canView(id) || workspace.state === 'starting') return view(workspace);
    if (!workspace.checking) {
      workspace.checking = (async () => {
        const identity = await browserIdentity(workspace.browser.port);
        if (!active(workspace)) return;
        if (identity.challenge) {
          workspace.state = 'challenge';
          workspace.requiresConfirmation = false;
        } else if (identity.loggedIn && uidValue(identity.uid)) {
          if (workspace.uid !== uidValue(identity.uid)) workspace.requiresConfirmation = false;
          workspace.uid = uidValue(identity.uid);
          workspace.nickname = String(identity.nickname || '');
          workspace.state = 'logged-in';
        } else if (identity.ok) {
          workspace.state = 'waiting';
          workspace.uid = undefined;
          workspace.nickname = undefined;
          workspace.requiresConfirmation = false;
        }
      })().catch(() => {}).finally(() => { workspace.checking = null; });
    }
    await workspace.checking;
    return view(workspace);
  }

  async function qr(id) {
    const workspace = lookup(id);
    if (!canView(id) || workspace.state !== 'waiting') throw problem('二维码尚未就绪', 404);
    const response = await fetch('http://127.0.0.1:' + workspace.browser.port + '/login-qr', {
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (!response?.ok || !canView(id)) throw problem('二维码尚未就绪', 404);
    return Buffer.from(await response.arrayBuffer());
  }

  async function exportScreen(id) {
    const workspace = lookup(id);
    const port = workspace.exportPort;
    if (workspace.state !== 'exporting' || !port) throw problem('保存会话的浏览器画面尚未就绪', 404);
    const frame = await fetch(`http://127.0.0.1:${port}/screen?format=jpeg`, {
      signal: AbortSignal.timeout(4500),
    }).then((res) => res.ok && res.headers.get('content-type') === 'image/jpeg' ? res.arrayBuffer() : null)
      .catch(() => null);
    if (!frame || workspace.state !== 'exporting' || workspace.exportPort !== port) {
      throw problem('保存会话的浏览器画面暂不可用', 404);
    }
    return Buffer.from(frame);
  }

  async function finish(id, confirmUid) {
    const workspace = lookup(id);
    if (workspace.state === 'exporting' || workspace.state === 'ready') return view(workspace);
    if (!canView(id) || workspace.state !== 'logged-in') throw problem('请先完成抖音扫码和验证');
    const acc = workspace.acc;
    const old = apiSession.load(acc.label);
    workspace.expectedUid ||= existingUid(acc, old);
    const expectedUid = await workspace.expectedUid;
    if (workspace.state === 'exporting' || workspace.state === 'ready') return view(workspace);
    if (!canView(id)) throw problem('登录工作区已释放，请重新打开');
    const identity = await browserIdentity(workspace.browser.port);
    if (workspace.state === 'exporting' || workspace.state === 'ready') return view(workspace);
    if (!canView(id) || identity.challenge || !identity.loggedIn) throw problem('请先完成抖音扫码和验证');
    let uid;
    try {
      uid = validateUid(acc, identity.uid, expectedUid, confirmUid);
    } catch (error) {
      if (error.detail?.requiresConfirmation) {
        workspace.uid = error.detail.uid;
        workspace.nickname = String(identity.nickname || '');
        workspace.requiresConfirmation = true;
        error.detail.nickname = workspace.nickname;
      }
      throw error;
    }
    workspace.requiresConfirmation = false;
    workspace.state = 'exporting';
    clearTimeout(workspace.timeout);
    const profile = path.join(PROFILE_ROOT, workspace.id);
    (async () => {
      try {
        await workspace.browser.stop();
        const { session } = await exportSession({
          account: acc, profileDir: workspace.staging, friend: workspace.newAccount?.friend,
          expectedUid: uid, commit: false, seedExisting: false,
          videoSource: videoSource(acc),
          onBrowserReady: (port) => { workspace.exportPort = port; },
        });
        workspace.exportPort = null;
        validateBundle(acc, session);
        if (closed) throw problem('登录服务正在停止');
        const currentUid = boundUid(acc);
        validateUid(acc, uid, currentUid || expectedUid, confirmUid);
        const notice = sourceWarning(acc, session);
        fs.renameSync(workspace.staging, profile);
        if (workspace.newAccount) workspace.newAccount.nickname = identity.nickname;
        persist(acc, session, { uid, profileRef: workspace.id, newAccount: workspace.newAccount });
        workspace.notice = notice;
        refreshJobs.delete(acc.label);
        workspace.state = 'ready';
        if (validProfileRef(old?.profileRef) && old.profileRef !== workspace.id) {
          fs.rmSync(path.join(PROFILE_ROOT, old.profileRef), { recursive: true, force: true });
        }
      } catch (error) {
        if (workspace.state !== 'ready') {
          workspace.state = 'error';
          workspace.error = error.message;
          fs.rmSync(workspace.staging, { recursive: true, force: true });
          if (apiSession.load(acc.label)?.profileRef !== workspace.id) fs.rmSync(profile, { recursive: true, force: true });
        }
      } finally {
        workspace.exportPort = null;
        retire(workspace);
      }
    })().catch(() => {});
    return view(workspace);
  }

  async function cancel(id) {
    const workspace = lookup(id);
    if (workspace.state === 'exporting') throw problem('正在生成会话，请稍候');
    await discard(workspace, 'cancelled');
    return view(workspace);
  }

  async function importSession(acc, session, confirmUid) {
    assertIdle(acc.label);
    operations.set(acc.label, 'import');
    try {
      const validation = validateBundle(acc, session);
      const old = apiSession.load(acc.label);
      const expectedUid = await existingUid(acc, old);
      const identity = await verifyIdentity(session);
      let uid;
      try {
        uid = validateUid(acc, identity.uid, expectedUid, confirmUid);
      } catch (error) {
        if (error.detail?.requiresConfirmation) error.detail.nickname = identity.nickname;
        throw error;
      }
      persist(acc, session, { uid, profileRef: old?.profileRef });
      refreshJobs.delete(acc.label);
      return validation;
    } finally {
      operations.delete(acc.label);
    }
  }

  function startRefresh(acc, automatic = false) {
    assertIdle(acc.label);
    if (closed || desktop || exporting) throw problem('登录浏览器正在使用，请稍后刷新');
    const old = apiSession.load(acc.label);
    if (!old) throw problem('请先扫码登录或导入会话');
    const previousJob = refreshJobs.get(acc.label);
    const job = { running: true, startedAt: new Date().toISOString(), finishedAt: null, ok: null, error: null };
    refreshJobs.set(acc.label, job);
    operations.set(acc.label, 'refresh');
    exporting = true;
    (async () => {
      try {
        const uid = await existingUid(acc, old);
        if (!uid) throw Object.assign(new Error('无法确认原账号身份，请重新扫码并确认账号'), { code: 'NEEDS_LOGIN' });
        fs.mkdirSync(PROFILE_ROOT, { recursive: true, mode: 0o700 });
        const { session } = await exportSession({
          account: acc, expectedUid: uid, profileDir: profileFor(acc, old), commit: false,
          videoSource: videoSource(acc),
        });
        validateBundle(acc, session);
        if (closed) throw problem('登录服务正在停止');
        validateUid(acc, uid, uid);
        persist(acc, session, { uid, profileRef: old.profileRef });
        job.ok = true;
      } catch (error) {
        job.ok = false;
        job.error = error.message;
        job.detail = error.detail || null;
        job.needsLogin = ['NEEDS_LOGIN', 'UID_MISMATCH'].includes(error.code);
        job.failures = (previousJob?.failures || 0) + 1;
        job.retryAt = Date.now() + Math.min(30, 2 ** job.failures) * 60 * 1000;
      } finally {
        job.finishedAt = new Date().toISOString();
        job.running = false;
        exporting = false;
        operations.delete(acc.label);
        try {
          repos.logEvent('docker-session-refresh', {
            account: acc.label, automatic, ok: job.ok, error: job.error,
            ...(job.detail ? { detail: job.detail } : {}),
          });
        } catch {}
      }
    })().catch(() => {});
    return { ok: true, started: true, account: acc.label };
  }

  function accountStatus(acc, session = apiSession.load(acc.label)) {
    const job = refreshJobs.get(acc.label);
    const updating = operations.has(acc.label);
    let valid = false;
    try { valid = !!validateBundle(acc, session).valid; } catch {}
    return {
      loginState: updating ? 'refreshing' : valid && !job?.needsLogin ? 'ready' : 'needs-login',
      loginError: job?.error || null,
      sourceWarning: valid ? sourceWarning(acc, session) : null,
    };
  }

  async function tick() {
    const now = Date.now();
    for (const [id, workspace] of workspaces) {
      if (active(workspace) && workspace.expiresAt <= now) await discard(workspace, 'cancelled', '登录工作区已超时').catch(() => {});
      if (workspace.finishedAt && workspace.finishedAt + WORKSPACE_TTL_MS <= now) workspaces.delete(id);
    }
    if (closed || desktop || exporting || [0, '0', false].includes(repos.getSetting('apiAutoRefresh', '1'))) return;
    for (const acc of repos.listAccounts()) {
      if (operations.has(acc.label)) continue;
      const old = apiSession.load(acc.label);
      if (!old) continue;
      const job = refreshJobs.get(acc.label);
      if (job?.needsLogin || job?.retryAt > now) continue;
      const beforeHours = Number(process.env.API_REFRESH_BEFORE_HOURS || sessionRefresh.DEFAULT_BEFORE_HOURS);
      let state;
      try { state = validateBundle(acc, old); } catch { state = { valid: false }; }
      if (sessionRefresh.needsRefresh(state, { maxAgeHours: apiSession.DEFAULT_MAX_AGE_HOURS, beforeHours })) {
        startRefresh(acc, true);
        break;
      }
    }
  }

  function startTimer() {
    timer = setInterval(() => tick().catch(() => {}), REFRESH_INTERVAL_MS);
    timer.unref();
    tick().catch(() => {});
  }

  function stop() {
    closed = true;
    clearInterval(timer);
    if (desktop) return discard(desktop, 'cancelled').catch(() => {});
  }

  return {
    start, status, qr, exportScreen, finish, cancel, canView, assertIdle, startRefresh, importSession, accountStatus,
    getRefreshJob: (label) => refreshJobs.get(label) || null,
    startTimer, stop, tick,
  };
}

module.exports = { createDockerLogin };
