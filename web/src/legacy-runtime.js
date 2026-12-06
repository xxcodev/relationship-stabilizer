// Extracted dashboard business runtime wired into Vue 3 + Tailwind CSS v4 + Vite shell.
export function initDashboardRuntime() {

function emitHbState() {
  window.dispatchEvent(new CustomEvent('hb:state'));
}

function exposeHbBridge() {
  window.__hbBridge = {
    navigate(view) { navigate(view); emitHbState(); },
    navigateConfigTab(tab) {
      navigate('config');
      const btn = document.querySelector('.config-tab[data-config-tab="' + tab + '"]');
      if (btn) btn.click();
      emitHbState();
    },
    toggleTheme() { toggleTheme(); emitHbState(); },
    quickSwitchAccount(label) { return quickSwitchAccount(label).finally(emitHbState); },
    control(action) { return control(action).finally(emitHbState); },
    slowTopAction() { slowTopAction(); emitHbState(); },
    triggerSendNow() { return triggerSendNow().finally(emitHbState); },
    async refreshApiSession() {
      try {
        await postJSON('/api/api-session/refresh', {});
        toast('已开始刷新纯 API 会话，请稍候查看结果', 'ok');
        setTimeout(() => {
          if (state.view === 'diagnostics') loadDiagnostics();
          else if (state.view === 'home') loadHome();
        }, 3000);
      } catch (e) {
        toast('刷新会话失败：' + e.message, 'bad');
      }
    },
    getSnapshot() {
      const svcEl = $('#svcPill');
      const svcCls = svcEl ? svcEl.className : '';
      const svcType = svcCls.includes('ok') ? 'ok' : svcCls.includes('bad') ? 'bad' : svcCls.includes('warn') ? 'warn' : '';
      const activeAcc = (state.accounts?.accounts || []).find((a) => a.label === state.accounts?.active) || null;
      const diagErrors = (state.diagEvents || []).map(diagInfo).filter((x) => x.tone === 'error').length;
      return {
        view: state.view || 'home',
        theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
        activeAccountName: activeAcc ? (activeAcc.displayName || activeAcc.label) : ($('#sideAcct')?.textContent || '-'),
        activeAccountLabel: activeAcc ? activeAcc.label : '',
        activeEnabled: Boolean(activeAcc ? activeAcc.enabled : state.data?.enabled),
        svcText: svcEl ? svcEl.textContent : '检查中…',
        svcType,
        slowActive: Boolean($('#btnSlowTop')?.classList.contains('live')),
        slowText: $('#slowTopText')?.textContent || '开始慢递',
        sendDisabled: Boolean($('#btnSendNow')?.disabled),
        diagErrors,
        accounts: (state.accounts?.accounts || []).map((a) => ({
          label: a.label,
          displayName: a.displayName || a.label,
          enabled: Boolean(a.enabled),
          friend: a.friend || '',
        })),
      };
    },
  };
}

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const _lastHtmlMap = new WeakMap();
function patchHTML(el, html) {
  if (!el) return;
  if (_lastHtmlMap.get(el) === html) return;
  _lastHtmlMap.set(el, html);
  el.innerHTML = html;
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (n) => Number(n) >= 10000 ? (Number(n) / 10000).toFixed(1) + '万' : String(n || 0);
const timeOf = (iso) => iso ? new Date(iso).toLocaleTimeString('zh-CN', { hour12: false }) : '-';
const dateTimeOf = (iso) => iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '-';

/* 慢递 helpers */
function slowPad2(n) { return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, '0'); }
function slowDurationText(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const s = Math.floor(total / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? slowPad2(h) + ':' + slowPad2(m) + ':' + slowPad2(sec) : slowPad2(m) + ':' + slowPad2(sec);
}
function slowClockText(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = new Date(n);
  return slowPad2(d.getHours()) + ':' + slowPad2(d.getMinutes());
}
function slowMinutesText(min) {
  const n = Number(min) || 0;
  return n >= 60 && n % 60 === 0 ? (n / 60) + ' 小时' : n + ' 分钟';
}
function slowGapText(minSec, maxSec) {
  const a = Math.max(1, Math.round(Number(minSec) || 0));
  const b = Math.max(a, Math.round(Number(maxSec) || 0));
  return a % 60 === 0 && b % 60 === 0 ? (a / 60) + '–' + (b / 60) + ' 分钟' : a + '–' + b + ' 秒';
}
function slowReasonText(reason) {
  return ({
    window: '窗口结束',
    'max-sends': '到条数上限',
    stopped: '提前收束',
    blocked: '被拦下了',
    exhausted: '候选发完',
    expired: '已过期',
    'paused-too-long': '暂停过久',
  })[reason] || reason || '已结束';
}
function slowEstimateFor(d) {
  const windowSec = Math.max(0, Number(d.durationMin) || 0) * 60;
  const minGap = Math.max(1, Number(d.minGapSec) || 1);
  const maxGap = Math.max(minGap, Number(d.maxGapSec) || minGap);
  const cap = Math.max(1, Number(d.maxSends) || 1);
  const low = Math.max(1, Math.floor(windowSec / maxGap));
  const high = Math.max(1, Math.floor(windowSec / minGap));
  const typical = Math.max(1, Math.round(windowSec / Math.max(1, (minGap + maxGap) / 2)));
  return { min: Math.min(cap, low), max: Math.min(cap, high), typical: Math.min(cap, typical), capped: high > cap };
}

const POOLS = Array.isArray(window.__HB_POOLS__) ? window.__HB_POOLS__ : [];
const THEME_KEY = 'heartbeat-theme';
function applyTheme(theme, persist = true) {
  const value = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = value;
  try { if (persist) localStorage.setItem(THEME_KEY, value); } catch (e) {}
  const icon = document.getElementById('themeIcon');
  const label = document.getElementById('themeLabel');
  if (icon) icon.textContent = value === 'light' ? '☀️' : '🌙';
  if (label) label.textContent = value === 'light' ? '白天模式' : '黑夜模式';
}
function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
}

const state = {
  view: 'home', data: null, status: null, api: null, accounts: null, config: null,
  events: [], records: { search: '', bucket: '', result: '', page: 1, pageSize: 20 },
  recordsTab: 'sends', readRecords: { search: '', kind: '', result: '', page: 1, pageSize: 20 }, readRecordsPage: null,
  sendJobPolling: false, screenTimer: null, apiTimer: null, homeTimer: null,
  slowPanelOpen: false, slowDraft: null,
  cfgLoaded: false, configDirty: false,
  acctMenuOpen: false, acctSwitching: false,
  mutualCache: null, mutualLoading: false, mutualError: '', autoRead: null, autoReadDraft: null,
  autoReadExpanded: false, mutualSyncPoll: null,
  mutualTab: 'mutual', mutualSearch: '', friendRows: null,
  poolOpen: new Set(), poolFilter: 'all',
  poolBatch: false, poolPick: new Set(),
  homeTab: 'overview', queueData: null, queueFriendFilter: 'all', queueStatusFilter: 'all', queueSearch: '', queueBusy: false,
  queueFocusedPointId: null, queueAutoTimer: null, swimlaneZoom: null, homeRulesOpen: false, homeRhythmOpen: false,
};

// Every account may be deleted, including the last one. Everything that needs an account is
// hidden/redirected until a new one is added from the 账户 page.
function hasAccounts() {
  return !!(state.accounts && Array.isArray(state.accounts.accounts) && state.accounts.accounts.length);
}

function toast(msg, type = 'ok', ms = 4200) {
  const el = document.createElement('div');
  el.className = 't ' + type;
  el.textContent = msg;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), ms);
}
async function getJSON(url, opts) {
  const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...(opts || {}) });
  if (r.status === 401) {
    window.location.replace('/login');
    throw Object.assign(new Error('登录已失效，请重新登录'), { status: 401 });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || ('HTTP ' + r.status)), { status: r.status, result: j });
  return j;
}
async function postJSON(url, body, method = 'POST') {
  return getJSON(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}

/* ---------------- navigation ---------------- */
const VIEW_META = {
  home: ['首页', '总览 · 排班与待发视频 · 好友'],
  accounts: ['账户', '当前账户 · 多账户切换 · 登录状态'],
  config: ['配置', '计划 · 视频 · AI · 数据库 · 高级与维护'],
  records: ['记录', '发送历史 · 分类统计 · 事件日志'],
  diagnostics: ['排查', '运行事件 · 失败归因 · 原始数据'],
};
function updateDirtyBar() {
  const anyDirty = Boolean(state.configDirty || (typeof tpState !== 'undefined' && tpState.dirty));
  const bar = $('#cfgDirtyBar');
  if (bar) bar.hidden = !anyDirty;
  document.body.classList.toggle('has-dirty-bar', anyDirty);
  const textEl = bar ? bar.querySelector('.cfg-dirty-bar-text span:last-child') : null;
  if (textEl) {
    textEl.textContent = !state.configDirty && (typeof tpState !== 'undefined' && tpState.dirty)
      ? '今日执行时间点有未保存的调整（点击保存生效）'
      : '当前账户有未保存的配置更改（跨分区统一保存）';
  }
}
function setConfigDirty(dirty) {
  state.configDirty = !!dirty;
  updateDirtyBar();
}
function confirmLeaveDirtyConfig() {
  if (!state.configDirty && !(typeof tpState !== 'undefined' && tpState.dirty)) return true;
  if (!window.confirm('当前配置有未保存的更改，确定放弃并离开？')) return false;
  if (typeof tpState !== 'undefined') tpState.dirty = false;
  setConfigDirty(false);
  return true;
}
function navigate(view) { queueMicrotask(emitHbState);
  if (!VIEW_META[view]) view = 'home';
  if (!hasAccounts() && view !== 'accounts') {
    if (state.accounts) toast('还没有账户，请先在「账户」页扫码添加', 'warn');
    view = 'accounts';
  }
  if (state.view === 'config' && view !== 'config' && !confirmLeaveDirtyConfig()) return;
  state.view = view;
  document.body.classList.toggle('diag-view', view === 'diagnostics');
  document.body.classList.toggle('records-view', view === 'records');
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('[data-view-panel]').forEach((p) => {
    const show = p.dataset.viewPanel === view;
    p.hidden = !show;
    if (show) {
      p.classList.remove('view-anim');
      void p.offsetWidth;
      p.classList.add('view-anim');
    }
  });
  const [title, sub] = VIEW_META[view];
  $('#pageTitle').textContent = title;
  $('#pageSub').textContent = sub;
  const homeTabs = document.getElementById('homeTabs');
  if (homeTabs) homeTabs.hidden = view !== 'home';
  const configNav = document.getElementById('configNav');
  if (configNav) configNav.hidden = view !== 'config';
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (view === 'home') loadHome();
  if (view === 'accounts') loadAccounts();
  if (view === 'config') loadConfigPage();
  if (view === 'records') loadRecords();
  if (view === 'diagnostics') loadDiagnostics();
}
function bindHintTips() {
  const pop = $('#hintPop');
  if (!pop) return;
  let current = null;
  let pinned = false;
  let hideTimer = null;
  let hideAnimation = null;
  const hide = (force = false) => {
    if (pinned && !force) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      pop.classList.remove('show');
      if (current) current.setAttribute('aria-expanded', 'false');
      hideAnimation = setTimeout(() => { pop.hidden = true; }, 180);
      current = null;
      pinned = false;
    }, 60);
  };
  const show = (el, keep = false) => {
    const text = el && el.dataset ? el.dataset.tip : '';
    if (!text) return;
    clearTimeout(hideTimer);
    clearTimeout(hideAnimation);
    if (current && current !== el) current.setAttribute('aria-expanded', 'false');
    current = el;
    pinned = !!keep;
    pop.textContent = text;
    pop.hidden = false;
    pop.classList.remove('show');
    const r = el.getBoundingClientRect();
    const pw = Math.min(340, pop.offsetWidth || 300);
    const ph = pop.offsetHeight || 80;
    const gap = 10;
    const canTop = r.top - ph - gap >= 8;
    const top = canTop ? r.top - ph - gap : r.bottom + gap;
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.left + r.width / 2 - pw / 2));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.dataset.placement = canTop ? 'top' : 'bottom';
    const arrow = Math.max(14, Math.min(pw - 14, r.left + r.width / 2 - left));
    pop.style.setProperty('--hint-arrow', Math.round(arrow) + 'px');
    el.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => pop.classList.add('show'));
  };
  document.addEventListener('pointerover', (e) => {
    const tip = e.target.closest && e.target.closest('.hint-tip');
    if (!tip) return;
    if (e.relatedTarget && tip.contains(e.relatedTarget)) return;
    show(tip, false);
  });
  document.addEventListener('pointerout', (e) => {
    const tip = e.target.closest && e.target.closest('.hint-tip');
    if (!tip) return;
    if (e.relatedTarget && tip.contains(e.relatedTarget)) return;
    hide();
  });
  document.addEventListener('focusin', (e) => {
    const tip = e.target.closest && e.target.closest('.hint-tip');
    if (tip) show(tip, false);
  });
  document.addEventListener('focusout', (e) => {
    if (e.target.closest && e.target.closest('.hint-tip')) hide();
  });
  document.addEventListener('click', (e) => {
    const tip = e.target.closest && e.target.closest('.hint-tip');
    if (tip) {
      e.preventDefault();
      e.stopPropagation();
      if (current === tip && pinned) hide(true);
      else show(tip, true);
      return;
    }
    if (pinned) hide(true);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) hide(true);
  });
  window.addEventListener('scroll', () => { if (!pop.hidden) hide(true); }, true);
  window.addEventListener('resize', () => { if (!pop.hidden) hide(true); });
}

function bindNav() {
  $$('.nav-item').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.view)));
  $$('[data-goto]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.configTab) state.configTab = b.dataset.configTab;
    navigate(b.dataset.goto);
  }));
}

/* ---------------- sidebar quick account switcher ---------------- */
function accountInitial(name) {
  const s = String(name == null ? '' : name).trim();
  return s ? Array.from(s)[0].toUpperCase() : '?';
}
function renderAcctMenu() {
  const list = $('#acctMenuList');
  if (!list) return;
  const focused = document.activeElement;
  const focusLabel = focused && focused.dataset ? focused.dataset.acctSwitch : null;
  const focusManage = focused && focused.id === 'acctMenuManage';
  const acc = state.accounts || { accounts: [], active: null };
  const accounts = Array.isArray(acc.accounts) ? acc.accounts : [];
  $('#acctMenuHint').textContent = accounts.length ? (accounts.length + ' 个') : '';
  if (!accounts.length) {
    list.innerHTML = '<div class="acct-menu-empty">还没有账户</div>';
    return;
  }
  list.innerHTML = accounts.map((a) => {
    const on = a.label === acc.active;
    const meta = (a.enabled ? '运行中' : '已暂停') + ' · ' + ((a.friends || []).length) + ' 位好友';
    return '<button class="acct-menu-item' + (on ? ' on' : '') + '" type="button" role="menuitemradio" aria-checked="' + on + '"'
      + ' data-acct-switch="' + esc(a.label) + '"' + (state.acctSwitching ? ' disabled' : '') + '>'
      + '<span class="acct-menu-ava" aria-hidden="true">' + esc(accountInitial(a.name || a.label)) + '</span>'
      + '<span class="acct-menu-info">'
      + '<span class="acct-menu-name" title="' + esc(a.name || a.label) + '">' + esc(a.name || a.label) + '</span>'
      + '<span class="acct-menu-meta"><span class="dot' + (a.enabled ? ' on' : '') + '"></span>' + esc(meta) + '</span>'
      + '</span>' + (on ? '<span class="acct-menu-check" aria-hidden="true">✓</span>' : '') + '</button>';
  }).join('');
  $$('[data-acct-switch]', list).forEach((b) => b.addEventListener('click', () => quickSwitchAccount(b.dataset.acctSwitch)));
  if (focusLabel) {
    const again = $$('[data-acct-switch]', list).find((b) => b.dataset.acctSwitch === focusLabel);
    if (again) again.focus();
  } else if (focusManage) {
    $('#acctMenuManage').focus();
  }
}
function onAcctMenuPointerDown(e) {
  const wrap = $('#sideAcctWrap');
  if (!wrap || !wrap.contains(e.target)) closeAcctMenu();
}
function onAcctMenuKeyDown(e) {
  if (e.key === 'Escape') { e.preventDefault(); closeAcctMenu(true); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = $$('.acct-menu-item:not([disabled]),.acct-menu-more', $('#acctMenu'));
  if (!items.length) return;
  const cur = items.indexOf(document.activeElement);
  let next = 0;
  if (e.key === 'End') next = items.length - 1;
  else if (e.key === 'ArrowDown') next = cur < 0 ? 0 : (cur + 1) % items.length;
  else if (e.key === 'ArrowUp') next = cur < 0 ? items.length - 1 : (cur - 1 + items.length) % items.length;
  e.preventDefault();
  items[next].focus();
}
async function openAcctMenu({ focusFirst = false } = {}) {
  const menu = $('#acctMenu');
  if (!menu || state.acctMenuOpen) return;
  state.acctMenuOpen = true;
  menu.hidden = false;
  $('#sideAccountBtn').setAttribute('aria-expanded', 'true');
  if (state.accounts) renderAcctMenu();
  document.addEventListener('pointerdown', onAcctMenuPointerDown, true);
  document.addEventListener('keydown', onAcctMenuKeyDown, true);
  if (focusFirst) {
    const target = $('.acct-menu-item.on') || $('.acct-menu-item');
    if (target) target.focus();
  }
  try {
    const acc = await getJSON('/api/accounts');
    state.accounts = acc;
    if (state.acctMenuOpen) {
      renderAcctMenu();
      if (focusFirst && document.activeElement === $('#sideAccountBtn')) {
        const target = $('.acct-menu-item.on') || $('.acct-menu-item');
        if (target) target.focus();
      }
    }
  } catch (e) {
    if (state.acctMenuOpen) $('#acctMenuList').innerHTML = '<div class="acct-menu-empty">加载失败：' + esc(e.message) + '</div>';
    toast('账户列表加载失败：' + e.message, 'bad');
  }
}
function closeAcctMenu(refocus = false) {
  if (!state.acctMenuOpen) return;
  state.acctMenuOpen = false;
  const menu = $('#acctMenu');
  if (menu) menu.hidden = true;
  $('#sideAccountBtn').setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', onAcctMenuPointerDown, true);
  document.removeEventListener('keydown', onAcctMenuKeyDown, true);
  if (refocus) $('#sideAccountBtn').focus();
}
async function quickSwitchAccount(label) {
  if (!label || state.acctSwitching) return;
  const acc = state.accounts || {};
  if (label === acc.active) { closeAcctMenu(); return; }
  if (state.view === 'config' && !confirmLeaveDirtyConfig()) { closeAcctMenu(); return; }
  state.acctSwitching = true;
  if (state.acctMenuOpen) renderAcctMenu();
  const target = (state.accounts && state.accounts.accounts || []).find((a) => a.label === label);
  try {
    const r = await postJSON('/api/accounts/switch', { label });
    state.acctSwitching = false;
    if (state.accounts) state.accounts.active = r.active || label;
    closeAcctMenu();
    resetMutualView();
    toast('已切换到 ' + (target && (target.name || target.label) || r.active || label), 'ok');
    state.config = null; state.cfgLoaded = false;
    const [next] = await Promise.all([getJSON('/api/accounts').catch(() => null), loadHome()]);
    if (next) {
      state.accounts = next;
      if (state.view === 'accounts') renderAccounts();
    }
    if (state.view === 'config') await loadConfigPage();
    else if (state.view === 'records') await loadRecords();
  } catch (e) {
    state.acctSwitching = false;
    toast('切换失败：' + e.message, 'bad');
    if (state.acctMenuOpen) renderAcctMenu();
  }
}
function bindSideAccount() {
  const btn = $('#sideAccountBtn');
  if (!btn) return;
  btn.onclick = () => {
    if (state.acctMenuOpen) closeAcctMenu();
    else openAcctMenu();
  };
  btn.addEventListener('keydown', (e) => {
    if (state.acctMenuOpen || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    openAcctMenu({ focusFirst: true });
  });
  $('#acctMenuManage').onclick = () => { closeAcctMenu(); navigate('accounts'); };
}

/* ---------------- home ---------------- */
function setPill(el, text, type = '') {
  el.textContent = text;
  el.className = 'pill' + (type ? ' ' + type : '');
}
function renderSidebar() { queueMicrotask(emitHbState);
  const d = state.data || {};
  const st = state.status || {};
  if (state.accounts && !hasAccounts()) {
    $('#sideAcct').textContent = '还没有账户';
    $('#sideFriend').textContent = '去「账户」页扫码添加';
    $('#sideDot').className = 'dot';
    return;
  }
  $('#sideAcct').textContent = d.accountName || d.account || '-';
  const friendNames = Array.isArray(d.friends) ? d.friends : (d.friend ? [d.friend] : []);
  $('#sideFriend').textContent = friendNames.length ? (friendNames.length + ' 位好友 · ' + friendNames.slice(0, 2).join('、') + (friendNames.length > 2 ? '…' : '')) : '未配置好友';
  const dot = $('#sideDot');
  dot.className = 'dot' + (st.enabled && st.scheduler && st.scheduler.running ? ' on' : '');
}
function renderTopbar() { queueMicrotask(emitHbState);
  const st = state.status || {};
  const d = state.data || {};
  if (state.accounts && !hasAccounts()) {
    setPill($('#svcPill'), '无账户', 'warn');
    $('#btnResume').style.display = 'none';
    $('#btnPause').style.display = 'none';
    $('#alert').className = 'alert';
    return;
  }
  const running = !!(st.scheduler && st.scheduler.running);
  const paused = st.enabled === false;
  if (!running) setPill($('#svcPill'), '服务未运行', 'bad');
  else if (paused) setPill($('#svcPill'), '已暂停', 'warn');
  else setPill($('#svcPill'), '运行中', 'ok');
  $('#btnResume').style.display = paused || !running ? '' : 'none';
  $('#btnPause').style.display = paused || !running ? 'none' : '';
  const alert = $('#alert');
  if (st.browser && st.browser.challenge) {
    alert.className = 'alert show';
    alert.textContent = '抖音要求人机验证：在「首页 → 实时画面」里完成验证后点「继续」。';
  } else {
    alert.className = 'alert';
  }
}
const MUTUAL_UI_TTL_MS = 10 * 60 * 1000;

/* ---------------- 慢递 ---------------- */
function slowCardWarning(slow) {
  if (!slow) return '';
  if (!slow.accountEnabled) return '账户已暂停，先点顶部「继续」';
  if (!slow.schedulerUp) return '后台调度未运行，慢递不会开始';
  if (!slow.friends || !slow.friends.length) return '先在账户页添加一位好友';
  if (slow.videoSource === 'recommend' && slow.sendMode === 'browser') return '推荐源需要把发送模式切到「纯 API 优先」';
  if (slow.videoSource === 'recommend' && (!slow.api || !slow.api.valid)) return '默认推荐需要可用的纯 API 会话';
  return '';
}

function slowLiveSub(st, paused) {
  if (paused) return '已发 ' + (st.sent || 0) + ' 条 · 点顶部「继续」后接着跑';
  if (st.status === 'pending') return '已下单，等调度器接手（通常几秒）';
  const next = Number(st.nextAt) || 0;
  if (!next) return '已发 ' + (st.sent || 0) + ' 条 · 等待下一条';
  const left = next - Date.now();
  let when;
  if (left <= 0) when = (Date.now() - next > 120000 ? '等待调度器…' : '马上');
  else if (left < 60000) when = '约 ' + Math.max(1, Math.round(left / 1000)) + ' 秒后';
  else when = '约 ' + Math.round(left / 60000) + ' 分钟后';
  return '已发 ' + (st.sent || 0) + ' / 上限 ' + (st.maxSends || 0) + ' 条 · 下一条 ' + slowClockText(next) + '（' + when + '）';
}

function renderSlow() {
  const slow = state.data && state.data.slow;
  const card = $('#slowCard');
  if (!slow || !card) return;
  const st = slow.state || null;
  const live = !!slow.live;
  const cfg = slow.config || {};
  const title = $('#slowTitle');
  const sub = $('#slowSub');
  const meta = $('#slowMeta');
  const warn = $('#slowWarn');
  card.classList.toggle('is-live', live);
  $('#slowLiveBox').hidden = !live;
  let titleText = '把喜欢的，慢慢递给你';
  let subText = '';
  let metaHtml = '';
  let warning = '';

  if (live && st) {
    const paused = st.status === 'paused';
    const remaining = paused && st.pausedAt
      ? Math.max(0, Number(st.endsAt) - Number(st.pausedAt))
      : Math.max(0, Number(st.endsAt) - Date.now());
    titleText = st.status === 'pending'
      ? '慢递准备中…'
      : (paused
        ? '慢递已暂停 · 倒计时冻结在 ' + slowDurationText(remaining)
        : '慢递中 · 还剩 ' + slowDurationText(remaining));
    $('#slowClock').textContent = slowDurationText(remaining);
    $('#slowClock').classList.toggle('paused', paused);
    $('#slowCount').textContent = '已发 ' + (st.sent || 0) + ' / 上限 ' + (st.maxSends || 0);
    subText = slowLiveSub(st, paused);
    metaHtml = '发给 <b>' + esc(st.friend || '—') + '</b>'
      + (st.friendUid ? ' <span class="muted">UID ' + esc(st.friendUid) + '</span>' : '');
    if (st.lastTitle) metaHtml += ' · 上一条 <b>' + slowDurationText(st.lastDurationMs) + '</b>《' + esc(String(st.lastTitle).slice(0, 26)) + '》';
    metaHtml += ' · 已读 <b>' + (st.readEnabled === false ? '关' : (st.lastReadOk === false ? '失败' : '开')) + '</b>';
    if (!slow.schedulerUp) warning = '后台调度未运行，慢递可能停住了';
  } else if (st) {
    titleText = ({
      done: '慢递已收束', stopped: '慢递已提前结束', blocked: '慢递停住了',
      exhausted: '候选发完了', expired: '慢递已过期',
    })[st.status] || '慢递已结束';
    const updatedAt = Date.parse(st.updatedAt || '');
    const at = st.lastAt || st.stoppedAt
      || (st.status === 'done' ? st.endsAt : (Number.isFinite(updatedAt) ? updatedAt : st.endsAt));
    subText = '共发 ' + (st.sent || 0) + ' 条 · ' + slowReasonText(st.doneReason || st.status) + (at ? ' · ' + slowClockText(at) : '');
    if (st.lastError && st.status !== 'done' && st.status !== 'stopped') subText += '：' + String(st.lastError).slice(0, 90);
    metaHtml = '上次发给 <b>' + esc(st.friend || '—') + '</b>'
      + (st.friendUid ? ' <span class="muted">UID ' + esc(st.friendUid) + '</span>' : '');
    warning = slowCardWarning(slow);
  } else {
    const est = slow.estimate || slowEstimateFor(cfg);
    const friendBit = cfg.friend ? '，隔几分钟发一条给 ' + cfg.friend : '';
    subText = '接下来 ' + slowMinutesText(cfg.durationMin) + friendBit + ' · 预计 ' + est.min + '–' + est.max + ' 条';
    metaHtml = '间隔 ' + slowGapText(cfg.minGapSec, cfg.maxGapSec) + ' · 不短于上条视频 +5 秒 · 上限 ' + (cfg.maxSends || 0) + ' 条';
    warning = slowCardWarning(slow);
  }
  const topBtn = $('#btnSlowTop');
  const topText = $('#slowTopText');
  if (topBtn && topText) {
    topBtn.classList.toggle('live', live);
    topBtn.classList.toggle('paused', !!(live && st && st.status === 'paused'));
    topText.textContent = live
      ? (st.status === 'paused' ? '慢递已暂停' : (st.status === 'pending' ? '慢递准备中' : '慢递中'))
      : (st ? '再来一次' : '开始慢递');
    topBtn.setAttribute('aria-label', live ? '查看慢递进度' : (st ? '再来一次慢递' : '开始慢递'));
  }
  const idleSide = $('#slowIdleSide');
  if (idleSide) idleSide.hidden = live;
  const idlePill = $('#slowIdlePill');
  if (idlePill) idlePill.textContent = st ? '已结束' : '未开始';
  title.textContent = titleText;
  sub.textContent = subText;
  meta.innerHTML = metaHtml;
  if (warn) { warn.textContent = warning; warn.hidden = !warning; }
  // The card is now a status banner; the primary entry lives in the top bar.
  $('#btnSlowStart').hidden = true;
  $('#btnSlowStop').hidden = !live;
  $('#btnSlowSetup').hidden = live;
  syncSendButtons();
}

function homeNextLabel(d) {
  if (!d) return '—';
  const ns = d.nextSend;
  const base = (ns && ns.label) || d.nextTime || '—';
  const at = ns && Number(ns.at);
  if (!at || at <= 0) return base;
  const left = at - Date.now();
  if (left <= 0) return left >= -120000 ? base + '（即将）' : base;
  if (left < 60000) return base + '（' + Math.max(1, Math.round(left / 1000)) + '秒后）';
  if (left < 3600000) return base + '（' + Math.max(1, Math.round(left / 60000)) + '分钟后）';
  const h = Math.floor(left / 3600000);
  const m = Math.round((left % 3600000) / 60000);
  return base + '（' + h + '小时' + (m > 0 ? m + '分' : '') + '后）';
}

function refreshHomeNext() {
  const el = $('#homeNext');
  if (el && state.data) el.textContent = homeNextLabel(state.data);
}

function tickSlow() {
  if (document.hidden || state.view !== 'home') return;
  refreshHomeNext();
  const slow = state.data && state.data.slow;
  if (!slow || !slow.live || !slow.state) return;
  const st = slow.state;
  if (st.status === 'paused' || st.status === 'pending') return;
  const remaining = Math.max(0, Number(st.endsAt) - Date.now());
  const text = slowDurationText(remaining);
  const clock = $('#slowClock');
  if (clock) clock.textContent = text;
  const title = $('#slowTitle');
  if (title) title.textContent = '慢递中 · 还剩 ' + text;
  const sub = $('#slowSub');
  if (sub) sub.textContent = slowLiveSub(st, false);
  if (remaining <= 0) renderSlow();
}

function syncSendButtons(forceDisabled = null) {
  const live = !!(state.data && state.data.slow && state.data.slow.live);
  const busy = forceDisabled == null ? !!state.sendJobPolling : !!forceDisabled;
  const sendNow = $('#btnSendNow');
  if (sendNow) sendNow.disabled = live || busy;
}

function slowFriendKey(f) {
  return f && (String(f.uid || f.userid || '') || ('name:' + f.name));
}

function slowFriendFromKey(friends, key) {
  const list = Array.isArray(friends) ? friends : [];
  const wanted = String(key || '');
  if (!wanted) return null;
  return list.find((f) => slowFriendKey(f) === wanted) || null;
}

function slowDraftFromConfig(cfg, friends) {
  const list = Array.isArray(friends) ? friends : [];
  const c = cfg || {};
  const wantedUid = String(c.friendUid || '').trim();
  const byUid = wantedUid ? list.find((f) => String(f.uid || f.userid || '') === wantedUid) : null;
  const byName = c.friend ? list.find((f) => f.name === c.friend) : null;
  const friend = byUid || byName || list[0] || null;
  return {
    durationMin: Number(c.durationMin) || 120,
    minGapSec: Number(c.minGapSec) || 180,
    maxGapSec: Number(c.maxGapSec) || 600,
    maxSends: Number(c.maxSends) || 60,
    readEnabled: c.readEnabled !== false,
    bufferSec: c.bufferSec == null ? 5 : Number(c.bufferSec),
    fallbackSec: c.fallbackSec == null ? 30 : Number(c.fallbackSec),
    friend: friend ? friend.name : '',
    friendUid: friend ? String(friend.uid || friend.userid || '') : '',
  };
}

function slowDraftFromInputs() {
  const prev = state.slowDraft || {};
  const num = (sel, fallback) => {
    const el = $(sel);
    if (!el || el.value === '') return fallback;
    const n = Number(el.value);
    return Number.isFinite(n) ? Math.round(n) : fallback;
  };
  const select = $('#slowFriend');
  const friend = select ? slowFriendFromKey(state.data && state.data.slow && state.data.slow.friends, select.value) : null;
  return {
    ...prev,
    durationMin: num('#slowDuration', prev.durationMin),
    minGapSec: num('#slowMinGap', prev.minGapSec),
    maxGapSec: num('#slowMaxGap', prev.maxGapSec),
    maxSends: num('#slowMaxSends', prev.maxSends),
    readEnabled: (() => {
      const el = $('#slowReadEnabled');
      return el ? el.classList.contains('on') : prev.readEnabled !== false;
    })(),
    friend: friend ? friend.name : prev.friend,
    friendUid: friend ? String(friend.uid || friend.userid || '') : prev.friendUid,
  };
}

function slowPanelWarning(slow, d) {
  if (!slow) return '慢递数据还没加载好';
  if (slow.live) return '已经有一条慢递在跑';
  if (!slow.accountEnabled) return '账户已暂停，先点顶部「继续」';
  if (!slow.schedulerUp) return '后台调度未运行，慢递不会开始';
  const hasFriend = (slow.friends || []).some((f) => (d.friendUid
    ? String(f.uid || f.userid || '') === d.friendUid
    : f.name === d.friend));
  if (!hasFriend) return '选一位收件人';
  if (!(d.durationMin >= 15 && d.durationMin <= 480)) return '时长需要在 15–480 分钟';
  if (!(d.minGapSec >= 10 && d.minGapSec <= 3600)) return '间隔下限需要在 10–3600 秒';
  if (!(d.maxGapSec >= 10 && d.maxGapSec <= 3600)) return '间隔上限需要在 10–3600 秒';
  if (d.maxGapSec < d.minGapSec) return '间隔上限不能小于下限';
  if (!(d.maxSends >= 1 && d.maxSends <= 200)) return '条数上限需要在 1–200';
  if (d.readEnabled !== false && slow.sendMode === 'browser') return '已读只支持纯 API 发送；先切到「纯 API 优先」或关闭顺便已读';
  if (slow.videoSource === 'recommend' && slow.sendMode === 'browser') return '推荐源需要把发送模式切到「纯 API 优先」';
  if (slow.videoSource === 'recommend' && (!slow.api || !slow.api.valid)) return '默认推荐需要可用的纯 API 会话';
  return '';
}

function updateSlowPanel(slow) {
  if (!state.slowPanelOpen) return;
  const d = slowDraftFromInputs();
  state.slowDraft = d;
  $$('#slowDurationChips [data-slow-duration]').forEach((b) => b.classList.toggle('active', Number(b.dataset.slowDuration) === d.durationMin));
  $$('#slowRhythmChips [data-slow-rhythm]').forEach((b) => {
    const parts = String(b.dataset.slowRhythm || '').split(',').map(Number);
    b.classList.toggle('active', parts[0] === d.minGapSec && parts[1] === d.maxGapSec);
  });
  const warning = slowPanelWarning(slow || (state.data && state.data.slow), d);
  const warn = $('#slowWarning');
  if (warn) { warn.textContent = warning; warn.hidden = !warning; }
  const preview = $('#slowPreview');
  if (preview) {
    if (d.maxGapSec < d.minGapSec) {
      preview.textContent = '间隔上限需要大于下限';
    } else {
      const est = slowEstimateFor(d);
      const friend = (slow && slow.friends || []).find((f) => (d.friendUid
        ? String(f.uid || f.userid || '') === d.friendUid
        : f.name === d.friend));
      preview.innerHTML = '预计 <b>' + est.min + '–' + est.max + '</b> 条，通常约 <b>' + est.typical + '</b> 条；'
        + '间隔 ' + slowGapText(d.minGapSec, d.maxGapSec) + '；不短于上条视频 +5 秒。'
        + (est.capped ? ' 受上限 <b>' + d.maxSends + '</b> 条约束。' : '')
        + ' 已读：<b>' + (d.readEnabled !== false ? '开' : '关') + '</b>。'
        + (friend && !friend.uid && !friend.userid ? ' <span class="bad">该好友没有 UID，改名后会失效；建议先刷新互关。</span>' : '');
    }
  }
  const hint = $('#slowPanelHint');
  if (hint) hint.textContent = '开始后日常计划会让路 · 上限 ' + d.maxSends + ' 条';
  const start = $('#slowPanelStart');
  if (start) start.disabled = !!warning;
}

function renderSlowPanel(slow, { reset = false } = {}) {
  if (!slow) return;
  if (reset || !state.slowDraft) state.slowDraft = slowDraftFromConfig(slow.config, slow.friends);
  const d = state.slowDraft;
  const friends = Array.isArray(slow.friends) ? slow.friends : [];
  const keys = friends.map((f) => slowFriendKey(f));
  let selectedKey = d.friendUid ? String(d.friendUid) : ('name:' + d.friend);
  if (!keys.includes(selectedKey)) {
    const byUid = d.friendUid ? friends.find((f) => String(f.uid || f.userid || '') === d.friendUid) : null;
    const byName = friends.find((f) => f.name === d.friend);
    const chosen = byUid || byName || friends[0] || null;
    d.friend = chosen ? chosen.name : '';
    d.friendUid = chosen ? String(chosen.uid || chosen.userid || '') : '';
    selectedKey = chosen ? slowFriendKey(chosen) : '';
  }
  const select = $('#slowFriend');
  if (select) {
    const option = (f) => '<option value="' + esc(slowFriendKey(f)) + '">'
      + esc(f.name) + (f.uid || f.userid ? ' · UID ' + esc(f.uid || f.userid) : ' · 无 UID')
      + (f.source === 'mutual' ? ' · 互关' : '')
      + (f.apiCapable ? ' · 纯 API' : '') + '</option>';
    const enabled = friends.filter((f) => f.source !== 'mutual');
    const mutuals = friends.filter((f) => f.source === 'mutual');
    select.innerHTML = friends.length
      ? (enabled.length ? '<optgroup label="发送好友">' + enabled.map(option).join('') + '</optgroup>' : '')
        + (mutuals.length ? '<optgroup label="互关（开始后加入发送好友）">' + mutuals.map(option).join('') + '</optgroup>' : '')
      : '<option value="">没有可用好友</option>';
    select.value = selectedKey;
    select.disabled = !friends.length;
  }
  $('#slowDuration').value = d.durationMin;
  $('#slowMinGap').value = d.minGapSec;
  $('#slowMaxGap').value = d.maxGapSec;
  $('#slowMaxSends').value = d.maxSends;
  const readEl = $('#slowReadEnabled');
  if (readEl) {
    const on = d.readEnabled !== false;
    readEl.classList.toggle('on', on);
    readEl.setAttribute('aria-checked', String(on));
  }
  const readState = $('#slowReadState');
  if (readState) readState.textContent = d.readEnabled !== false ? '开' : '关';
  const note = $('#slowFriendNote');
  if (note) {
    const counts = slow.counts || {};
    const total = friends.length;
    const extra = Number(counts.extra) || 0;
    const bits = ['共 <b>' + total + '</b> 位可选', '发送好友 <b>' + (Number(counts.enabled) || 0) + '</b> 位'];
    if (counts.mutual) bits.push('互关 <b>' + (Number(counts.mutual) || 0) + '</b> 位');
    if (extra) bits.push('其中 <b>' + extra + '</b> 位开始后自动加入发送好友');
    if (counts.disabled) bits.push((Number(counts.disabled) || 0) + ' 位已停用');
    note.innerHTML = bits.join(' · ');
  }
  updateSlowPanel(slow);
}

function slowTopAction() {
  const slow = state.data && state.data.slow;
  if (slow && slow.live) {
    if (state.view !== 'home') navigate('home');
    setTimeout(() => {
      const card = $('#slowCard');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
    return;
  }
  openSlowPanel();
}

function openSlowPanel() {
  const slow = state.data && state.data.slow;
  if (!slow) { toast('慢递数据还没加载好，稍后再试', 'warn'); return; }
  state.slowDraft = slowDraftFromConfig(slow.config, slow.friends);
  state.slowPanelOpen = true;
  $('#slowPanel').hidden = false;
  $('#slowBackdrop').hidden = false;
  document.body.style.overflow = 'hidden';
  renderSlowPanel(slow, { reset: true });
  setTimeout(() => { const el = $('#slowDuration'); if (el) el.focus(); }, 30);
  getJSON('/api/slow').then((d) => {
    if (!state.slowPanelOpen || !d || !d.config) return;
    state.data.slow = d;
    renderSlowPanel(d);
  }).catch(() => {});
}

function closeSlowPanel() {
  if (!state.slowPanelOpen && $('#slowPanel').hidden) return;
  state.slowPanelOpen = false;
  $('#slowPanel').hidden = true;
  $('#slowBackdrop').hidden = true;
  document.body.style.overflow = '';
}

async function pollSlowStart() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    await loadHome();
    const s = state.data && state.data.slow;
    if (!s) return;
    if (!s.live) return;
    if (s.state && (Number(s.state.sent) > 0 || s.state.status !== 'pending')) return;
  }
}

async function startSlow() {
  const slow = state.data && state.data.slow;
  const d = slowDraftFromInputs();
  state.slowDraft = d;
  const warning = slowPanelWarning(slow, d);
  if (warning) { toast(warning, 'warn'); return; }
  const btn = $('#slowPanelStart');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '开始中…';
  try {
    await postJSON('/api/slow/start', { account: state.data.account, ...d });
    closeSlowPanel();
    toast('慢递已开始，等第一条…', 'ok');
    await loadHome();
    pollSlowStart().catch(() => {});
  } catch (e) {
    toast('开始失败：' + e.message, 'bad');
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function stopSlow() {
  if (!window.confirm('提前收束这次慢递？当前这条发完就停。')) return;
  try {
    await postJSON('/api/slow/stop', { account: state.data.account });
    toast('已收束慢递', 'ok');
    await loadHome();
  } catch (e) {
    toast('收束失败：' + e.message, 'bad');
  }
}

function renderHome() {
  const d = state.data || {};
  const st = state.status || {};
  const api = state.api || {};
  const plan = d.todayPlan || 0;
  // Schedule progress counts only planned shares; manual sends show up in the records page.
  const done = d.schedule ? (d.schedule.sent || 0) : (d.todayDone || 0);
  const left = Math.max(0, plan - done);
  $('#homeDone').textContent = done;
  $('#homePlan').textContent = plan;
  if ($('#homePerFriendNote')) {
    const fLen = Array.isArray(d.friends) ? d.friends.length : 0;
    const perFriend = d.perFriendPlan || (d.schedule && d.schedule.perFriendTotal) || 0;
    $('#homePerFriendNote').textContent = fLen > 1 && perFriend > 0
      ? `${fLen} 位好友 · 每人 ${perFriend} 条（共 ${plan} 条）`
      : (fLen === 1 && perFriend > 0 ? `1 位好友 · ${plan} 条/天` : '');
  }
  const sends = d.sends || [];
  const rateDen = d.totalSends != null ? Number(d.totalSends) : sends.length;
  const rateNum = d.totalOkSends != null ? Number(d.totalOkSends) : sends.filter((s) => s.ok).length;
  $('#statRate').textContent = rateDen ? Math.round((rateNum / rateDen) * 100) + '%' : '-';
  $('#statFail').textContent = (d.todayTimeline || []).filter((t) => t.status === 'failed').length;
  const topBucket = Object.entries(d.bucketStats || {}).sort((a, b) => b[1] - a[1])[0];
  $('#statTop').textContent = topBucket ? topBucket[0] : '-';
  $('#statTotal').textContent = d.totalSends ?? '-';
  $('#homeLeft').textContent = left;
  $('#homeNext').textContent = homeNextLabel(d);
  $('#homeTotal').textContent = d.totalSends ?? '-';
  $('#homeUpdated').textContent = d.generatedAt ? timeOf(d.generatedAt) : '-';
  $('#homeBar').style.width = (plan ? Math.min(100, (done / plan) * 100) : 0) + '%';
  setPill($('#homeEnabled'), d.enabled ? '运行中' : '已暂停', d.enabled ? 'ok' : 'warn');

  if (api.present) {
    setPill($('#homeApiPill'), api.valid ? '会话可用' : '会话过期', api.valid ? 'ok' : 'bad');
    $('#homeApiMode').textContent = '纯 API（零浏览器）';
    $('#homeApiSession').textContent = api.valid ? ('可用 · ' + (api.ageHours ?? '-') + 'h 前') : (api.reason || '不可用');
    $('#homeApiFriend').textContent = (d.friends || []).length + ' 位账户好友 / ' + (api.friendCount || 0) + ' 个会话好友';
  } else {
    setPill($('#homeApiPill'), '未配置会话', 'warn');
    $('#homeApiMode').textContent = '纯 API（零浏览器）';
    $('#homeApiSession').textContent = '未导入 / 未刷新';
    $('#homeApiFriend').textContent = (d.friends || []).length + ' 位账户好友';
  }
  renderSlow();

  patchHTML($('#homeTimeline'), d.todayTimeline && d.todayTimeline.length
    ? d.todayTimeline.map((t) => {
      const mark = t.status === 'done' ? ' ✓' : (t.status === 'failed' ? ' ✗' : (t.status === 'deferred' ? ' 让路' : ''));
      const canJump = t.status === 'pending' && t.id;
      const cls = 'chip ' + t.status + (canJump ? ' is-clickable' : '');
      const title = canJump ? '点击前往排班泳道与待发视频' : (t.reason || '');
      const attrs = canJump ? ' data-home-tp-id="' + esc(t.id) + '" role="button" tabindex="0"' : '';
      const fPrefix = t.friend ? (t.friend + ' · ') : '';
      return '<span class="' + cls + '"' + attrs + ' title="' + esc(title) + '">' + esc(fPrefix + t.time) + (t.manual ? ' · 已调' : '') + mark + '</span>';
    }).join('')
    : '<span class="muted">今天还没有触发计划（暂停中或未配置）</span>');
  const buckets = Object.entries(d.bucketStats || {}).sort((a, b) => b[1] - a[1]);
  patchHTML($('#homeBuckets'), buckets.length ? buckets.map(([k, v]) => '<span class="chip">' + esc(k) + ' · ' + v + '</span>').join('') : '<span class="muted">暂无记录</span>');

  patchHTML($('#homeRows'), (d.sends || []).slice(0, 5).map((s) => {
    const full = s.toast || (s.ok ? '成功' : '失败');
    const result = !s.ok ? '失败' : (/自然分享/.test(full) ? '自然分享' : (/HTTP API/.test(full) ? 'API' : full));
    return '<tr>'
      + '<td class="muted">' + esc(s.local) + '</td>'
      + '<td><span class="tag">' + esc(s.bucket) + '</span></td>'
      + '<td class="title-cell" title="' + esc(s.title) + '">' + esc(s.title) + '</td>'
      + '<td class="muted">' + esc(s.friend || '-') + '</td>'
      + '<td class="' + (s.ok ? 'ok' : 'bad') + '" title="' + esc(full) + '">' + esc(result) + '</td>'
      + '</tr>';
  }).join('') || '<tr><td colspan="5" class="empty">还没有发送记录</td></tr>');
  renderSidebar();
  renderTopbar();
  $('#footTime').textContent = '最近刷新 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
}
function arFmtSecHuman(sec) {
  const n = Math.round(Number(sec));
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 60) return n + '秒';
  const m = Math.floor(n / 60);
  const s = n % 60;
  return s ? (m + '分' + s + '秒') : (m + '分钟');
}
function arCollectFriends(d) {
  const cfg = (d && d.config) || {};
  const options = Array.isArray(d && d.friends) ? d.friends : [];
  const seen = new Set();
  const out = [];
  for (const f of options) {
    const uid = String(f.uid || f.userid || '');
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    out.push({ uid, name: f.name || uid });
  }
  for (const f of cfg.friends || []) {
    const uid = String(f.uid || '');
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    out.push({ uid, name: f.name || uid });
  }
  return out;
}
function arSyncDraftFromServer(force = false) {
  const d = state.autoRead;
  if (!d) return;
  const cfg = d.config || {};
  const minSec = Number(cfg.minSec ?? ((cfg.minMin || 10) * 60));
  const maxSec = Number(cfg.maxSec ?? ((cfg.maxMin || 60) * 60));
  const winSec = Number(cfg.windowIntervalSec ?? ((cfg.windowIntervalMin || 15) * 60));
  if (!force && state.autoReadDraft && state.autoReadDraft.dirty) return;
  const card = $('#autoReadCard');
  if (!force && card && card.contains(document.activeElement) && document.activeElement && document.activeElement.tagName === 'INPUT') return;
  state.autoReadDraft = {
    dirty: false,
    enabled: !!cfg.enabled,
    selectedUids: (cfg.friends || []).map((f) => String(f.uid || '')).filter(Boolean),
    minStr: String(minSec),
    maxStr: String(maxSec),
    windowEnabled: !!cfg.windowEnabled,
    windowStart: cfg.windowStart || '09:00',
    windowEnd: cfg.windowEnd || '23:00',
    winIntStr: String(winSec),
    outside: cfg.outside === 'pause' ? 'pause' : 'random',
  };
}
function arValidationError(draft) {
  if (!draft) return '';
  const a = Number(draft.minStr);
  const b = Number(draft.maxStr);
  const w = Number(draft.winIntStr);
  if (!draft.windowEnabled) {
    if (!Number.isFinite(a) || a < 5 || a > 43200) return '最小间隔需在 5–43200 秒之间';
    if (!Number.isFinite(b) || b < 5 || b > 43200) return '最大间隔需在 5–43200 秒之间';
    if (b < a) return '最大值（' + b + '秒）不能小于最小值（' + a + '秒）';
  } else {
    if (!Number.isFinite(w) || w < 5 || w > 43200) return '固定间隔需在 5–43200 秒之间';
  }
  if (draft.enabled && !draft.selectedUids.length) return '请先选择至少 1 位好友';
  return '';
}
function tickAutoReadCountdown() {
  const el = $('#autoReadCountdown');
  if (!el) return;
  const d = state.autoRead;
  const cfg = (d && d.config) || {};
  const st = (d && d.state) || {};
  if (!cfg.enabled || !st.nextAt) { el.textContent = ''; return; }
  const dueMs = Date.parse(st.nextAt);
  if (!Number.isFinite(dueMs)) { el.textContent = ''; return; }
  const sec = Math.max(0, Math.round((dueMs - Date.now()) / 1000));
  if (sec <= 0) { el.textContent = '即将触发检查…'; return; }
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  el.textContent = (m > 0 ? (m + '分' + String(s).padStart(2, '0') + '秒') : (s + '秒')) + '后检查';
}
function renderAutoRead({ syncInputs = true } = {}) {
  const d = state.autoRead;
  if (!d || !$('#autoReadCard')) return;
  if (!state.autoReadDraft) arSyncDraftFromServer(true);
  const draft = state.autoReadDraft;
  const cfg = d.config || {};
  const st = d.state || {};
  const selected = new Set(draft.selectedUids);

  const body = $('#autoReadBody');
  const toggleBtn = $('#autoReadTogglePanel');
  if (body) body.hidden = !state.autoReadExpanded;
  if (toggleBtn) {
    toggleBtn.textContent = state.autoReadExpanded ? '收起节奏 ▴' : '调节奏 ▾';
    toggleBtn.setAttribute('aria-expanded', String(!!state.autoReadExpanded));
  }

  $$('#autoReadCard [data-ar-mode]').forEach((b) => {
    b.classList.toggle('on', (b.dataset.arMode === 'window') === draft.windowEnabled);
  });
  $('#autoReadPanelRandom').hidden = draft.windowEnabled;
  $('#autoReadPanelWindow').hidden = !draft.windowEnabled;

  if (syncInputs) {
    const card = $('#autoReadCard');
    const focused = card.contains(document.activeElement) ? document.activeElement : null;
    if (focused !== $('#autoReadMinSec')) $('#autoReadMinSec').value = draft.minStr;
    if (focused !== $('#autoReadMaxSec')) $('#autoReadMaxSec').value = draft.maxStr;
    if (focused !== $('#autoReadWindowIntervalSec')) $('#autoReadWindowIntervalSec').value = draft.winIntStr;
    if (focused !== $('#autoReadWindowStart')) $('#autoReadWindowStart').value = draft.windowStart;
    if (focused !== $('#autoReadWindowEnd')) $('#autoReadWindowEnd').value = draft.windowEnd;
  }

  $$('#autoReadCard .auto-read-preset').forEach((b) => {
    const [a, c] = String(b.dataset.arRange || '').split(',');
    b.classList.toggle('on', draft.minStr === a && draft.maxStr === c);
  });
  $$('#autoReadCard .auto-read-outside-btn').forEach((b) => {
    b.classList.toggle('on', b.dataset.arOutside === draft.outside);
  });
  if ($('#autoReadOutsideHint')) $('#autoReadOutsideHint').textContent = (draft.minStr || '?') + '–' + (draft.maxStr || '?');

  const rHint = $('#autoReadRandomHint');
  if (rHint) {
    const hA = arFmtSecHuman(draft.minStr);
    const hB = arFmtSecHuman(draft.maxStr);
    rHint.textContent = (hA && hB && (Number(draft.minStr) >= 60 || Number(draft.maxStr) >= 60)) ? ('（约 ' + hA + '–' + hB + '）') : '';
  }
  const wHint = $('#autoReadWinHint');
  if (wHint) {
    const hW = arFmtSecHuman(draft.winIntStr);
    wHint.textContent = (hW && Number(draft.winIntStr) >= 60) ? ('（约 ' + hW + '）') : '';
  }

  const sw = $('#autoReadSwitch');
  sw.classList.toggle('on', !!draft.enabled);
  sw.setAttribute('aria-checked', String(!!draft.enabled));
  const label = $('#autoReadSwitchState');
  label.textContent = draft.enabled ? '开' : '关';
  label.style.color = draft.enabled ? 'var(--ok)' : 'var(--dim2)';

  const pill = $('#autoReadStatePill');
  if (pill) {
    if (cfg.enabled && (cfg.friends || []).length) {
      pill.className = 'pill ok';
      pill.textContent = cfg.windowEnabled ? '分时段运行中' : '随机运行中';
    } else {
      pill.className = 'pill';
      pill.textContent = '已暂停';
    }
  }
  const nowBtn = $('#autoReadNow');
  if (nowBtn) nowBtn.disabled = !selected.size;

  const curMinS = cfg.minSec ?? ((cfg.minMin || 10) * 60);
  const curMaxS = cfg.maxSec ?? ((cfg.maxMin || 60) * 60);
  const curWinS = cfg.windowIntervalSec ?? ((cfg.windowIntervalMin || 15) * 60);
  const summaryEl = $('#autoReadSummaryText');
  if (summaryEl) {
    summaryEl.textContent = cfg.windowEnabled
      ? (cfg.windowStart + '–' + cfg.windowEnd + ' 每 ' + curWinS + ' 秒' + (cfg.outside === 'pause' ? '（外暂停）' : '（外随机）'))
      : ('随机 ' + curMinS + '–' + curMaxS + ' 秒');
  }

  const err = arValidationError(draft);
  const errEl = $('#autoReadErr');
  if (errEl) {
    errEl.hidden = !err;
    errEl.textContent = err;
  }
  const dirtyBar = $('#autoReadDirtyBar');
  if (dirtyBar) dirtyBar.hidden = !draft.dirty;
  if ($('#autoReadSave')) $('#autoReadSave').disabled = !!err;

  const results = Array.isArray(st.friends) ? st.friends : [];
  const okCount = results.filter((f) => f.ok).length;
  const bits = [];
  if (!selected.size) {
    bits.push('在下方列表中打开任意好友的「自动已读」开关，再开启自动已读总开关');
  } else {
    if (!cfg.enabled) bits.push('当前已关闭');
    if (st.lastCheckAt) bits.push('上次检查 ' + dateTimeOf(st.lastCheckAt));
    if (results.length) bits.push('已读 ' + okCount + '/' + results.length + ' 位');
    if (st.lastError) bits.push('<span class="bad">部分失败：' + esc(st.lastError) + '</span>');
    if (st.nextAt && cfg.enabled) bits.push('下次 ' + dateTimeOf(st.nextAt));
    if (cfg.windowEnabled) {
      bits.push('已生效：' + esc(cfg.windowStart) + '–' + esc(cfg.windowEnd) + ' 每 ' + esc(curWinS) + ' 秒'
        + (cfg.outside === 'pause' ? '；时段外暂停' : '；时段外随机'));
    } else {
      bits.push('已生效：随机 ' + esc(curMinS) + '–' + esc(curMaxS) + ' 秒');
    }
  }
  $('#autoReadStatus').innerHTML = bits.join(' · ');
  tickAutoReadCountdown();
  renderUnifiedFriends();
}
async function loadAutoRead() {
  try {
    const d = await getJSON('/api/auto-read');
    state.autoRead = d;
    arSyncDraftFromServer(false);
    renderAutoRead({ syncInputs: !(state.autoReadDraft && state.autoReadDraft.dirty) });
  } catch (e) { /* keep the last card state */ }
}
async function saveAutoRead(notify = false) {
  const d = state.autoRead;
  const draft = state.autoReadDraft;
  if (!d || !draft) return;
  const err = arValidationError(draft);
  if (err) {
    toast(err, 'warn');
    renderAutoRead({ syncInputs: false });
    return;
  }
  const byUid = new Map(arCollectFriends(d).map((f) => [f.uid, f.name]));
  const friendsPayload = draft.selectedUids.map((uid) => ({ uid, name: byUid.get(uid) || uid }));
  try {
    const r = await postJSON('/api/auto-read', {
      enabled: !!draft.enabled,
      friends: friendsPayload,
      minSec: Math.round(Number(draft.minStr)),
      maxSec: Math.round(Number(draft.maxStr)),
      windowEnabled: !!draft.windowEnabled,
      windowStart: draft.windowStart || '09:00',
      windowEnd: draft.windowEnd || '23:00',
      windowIntervalSec: Math.round(Number(draft.winIntStr)),
      outside: draft.outside === 'pause' ? 'pause' : 'random',
    });
    state.autoRead = r;
    arSyncDraftFromServer(true);
    renderAutoRead({ syncInputs: true });
    if (notify) toast(draft.enabled ? '自动已读已开启并保存' : '自动已读节奏已保存', 'ok');
  } catch (e) {
    toast('保存自动已读失败：' + e.message, 'bad');
  }
}
async function saveAutoReadFriendsImmediate(nextUids, nameHints = {}, msg = '') {
  const d = state.autoRead || {};
  const cfg = d.config || {};
  const byUid = new Map(arCollectFriends(d).map((f) => [f.uid, f.name]));
  const seen = new Set();
  const cleanUids = (Array.isArray(nextUids) ? nextUids : []).map((u) => String(u || '').trim()).filter((u) => {
    if (!/^\d+$/.test(u) || seen.has(u)) return false;
    seen.add(u);
    return true;
  });
  const wasEnabled = !!(state.autoReadDraft ? state.autoReadDraft.enabled : cfg.enabled);
  const nextEnabled = cleanUids.length ? wasEnabled : false;
  const friendsPayload = cleanUids.map((uid) => ({ uid, name: nameHints[uid] || byUid.get(uid) || uid }));
  try {
    const r = await postJSON('/api/auto-read', {
      enabled: nextEnabled,
      friends: friendsPayload,
    });
    state.autoRead = r;
    if (state.autoReadDraft) {
      state.autoReadDraft.selectedUids = (r.config && Array.isArray(r.config.friends) ? r.config.friends : [])
        .map((f) => String(f.uid || '')).filter(Boolean);
      state.autoReadDraft.enabled = !!(r.config && r.config.enabled);
    } else {
      arSyncDraftFromServer(true);
    }
    renderAutoRead({ syncInputs: false });
    if (wasEnabled && !cleanUids.length) toast('已取消最后一位，自动已读已暂停', 'ok');
    else if (msg) toast(msg, 'ok');
  } catch (e) {
    toast('更新自动已读对象失败：' + e.message, 'bad');
  }
}
async function autoReadNow() {
  const draft = state.autoReadDraft;
  const selected = draft ? draft.selectedUids.length : 0;
  if (!selected) { toast('先在下方开启至少一位好友的「自动已读」', 'warn'); return; }
  if (draft && draft.dirty && !arValidationError(draft)) await saveAutoRead(false);
  const status = $('#autoReadStatus');
  if (status) status.innerHTML = '正在标记已读…';
  try {
    const r = await postJSON('/api/auto-read/now', {});
    state.autoRead = r;
    renderAutoRead({ syncInputs: !(state.autoReadDraft && state.autoReadDraft.dirty) });
    toast(r.ok ? '已读请求成功；好友端会显示已读' : ('已读失败：' + (r.error || '未知错误')), r.ok ? 'ok' : 'bad');
  } catch (e) {
    toast('已读请求失败：' + e.message, 'bad');
    await loadAutoRead();
  }
}
async function loadHome() {
  try {
    const [data, status, api] = await Promise.all([
      getJSON('/api/data'), getJSON('/api/status'), getJSON('/api/api-session').catch(() => null),
    ]);
    const previousAccount = state.data && state.data.account;
    state.data = data; state.status = status; state.api = api;
    if (previousAccount && data.account !== previousAccount) {
      resetMutualView();
      state.autoReadDraft = null;
      state.queueData = null;
      state.queueFriendFilter = 'all';
      state.queueFocusedPointId = null;
      state.config = null;
      state.homeScheduleDirty = false;
      state.homeScheduleHydratedAccount = null;
    }
    renderHome();
    loadHomeEvents();
    loadFriends().catch(() => {});
    loadMutualCacheOnly().catch(() => {});
    loadAutoRead().catch(() => {});
    loadHomeScheduleConfig().catch(() => {});
    if (!state.queueBusy) loadTodayVideos().catch(() => {});
  } catch (e) {
    if (e.status === 409 && e.result && e.result.code === 'no-account') {
      // Another tab deleted every account: fall back to the 账户 page empty state quietly.
      state.accounts = { accounts: [], active: null, noAccount: true };
      state.data = null; state.api = null;
      renderAccounts(); renderTopbar(); renderSidebar();
      if (state.view !== 'accounts') navigate('accounts');
      return;
    }
    toast('首页加载失败：' + e.message, 'bad');
  }
}
const DIAG_TITLES = {
  'pool-ai-generalize': 'AI 扩充分类',
  sent: '发送成功',
  'sent-api': 'API 发送成功',
  'manual-send': '手动操作',
  'day-plan': '生成今日计划',
  replan: '重排今日计划',
  'feed-captured': '捕获 feed',
  'feed-missing': '缺少 feed',
  'api-send-error': 'API 发送失败',
  'api-send-rejected': 'API 发送被拒',
  'api-session-invalid': '会话已失效',
  'docker-session-refresh': '抖音会话刷新',
  'captcha-blocked': '验证码/风控拦截',
  'send-failed': '发送失败',
  'slot-missed': '错过计划',
  'friend-add': '添加好友',
  'account-switch': '切换账户',
  'config-update': '配置更新',
  'ai-action': 'AI 执行配置',
  'natural-text': '自然分享文字',
  'natural-share': '自然分享',
  'schedule-plan': '生成今日计划',
  'schedule-send': '发送成功',
  'schedule-trigger-done': '触发点完成',
  'schedule-trigger-skipped': '触发点跳过',
  'schedule-trigger-aborted': '触发点中止',
  'schedule-retry': '发送重试',
  'schedule-done': '今日计划完成',
  'schedule-reset': '重置今日计划',
  'schedule-state-sync': '计划状态同步',
  'schedule-config': '计划配置更新',
  'schedule-mail': '计划邮箱',
  'ai-rank': 'AI 排序',
  'ai-fallback': 'AI 回退',
  'dedup-exhausted': '候选已发完',
  'slow-request': '慢递下单',
  'slow-start': '慢递开始',
  'slow-send': '慢递发送',
  'slow-read': '慢递 · 会话已读',
  'slow-read-fail': '慢递 · 已读失败',
  'daily-read': '排班 · 会话已读',
  'daily-read-fail': '排班 · 已读失败',
  'auto-read': '自动已读 · 已读请求',
  'auto-read-fail': '自动已读 · 失败',
  'auto-read-config': '自动已读 · 配置',
  'slow-retry': '慢递重试',
  'slow-fail': '慢递失败',
  'slow-preempt': '慢递让路',
  'slow-done': '慢递收束',
  'slow-stop': '慢递提前结束',
  'slow-stop-request': '慢递收束请求',
  'slow-paused': '慢递暂停',
  'slow-resumed': '慢递继续',
  'slow-blocked': '慢递被拦下',
  'slow-exhausted': '慢递候选发完',
  'slow-expired': '慢递过期',
  'slow-skip': '慢递跳过迟到的发送',
  'mutual-sync': '互关同步',
  'mutual-sync-error': '互关同步失败',
};
function diagTime(ts, full = false) {
  if (!ts) return '-';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts).slice(0, 19).replace('T', ' ');
  return d.toLocaleString('zh-CN', full
    ? { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
    : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}
function diagCategory(event, tone) {
  const e = String(event || '').toLowerCase();
  if (tone === 'error') return 'error';
  if (/(send|sent|manual-send|slot-missed|retry|natural-)/.test(e)) return 'send';
  if (/(pool|plan|replan|humanize|account|friend|ban|schedule|ai|config|slow|mutual)/.test(e)) return 'config';
  if (/(session|feed|browser|server|connect)/.test(e)) return 'connection';
  return 'system';
}
function diagTone(event) {
  const e = String(event || '').toLowerCase();
  if (/(fail|error|invalid|blocked|captcha|rejected|missing|denied|超时)/.test(e)) return 'error';
  if (/(retry|missed|paused|fallback|warn|exhausted)/.test(e)) return 'warn';
  if (/(sent|captured|ready|resumed|ok|done|added|success)/.test(e)) return 'ok';
  return 'info';
}
function accountDisplay(label) {
  if (!label) return '';
  const d = state.data || {};
  if (d.account === label && d.accountName) return d.accountName;
  const list = (state.accounts && state.accounts.accounts) || [];
  const hit = list.find((a) => a.label === label);
  return hit ? (hit.name || hit.label) : label;
}
function diagInfo(e) {
  const event = String((e && e.event) || 'unknown');
  let data = {};
  try { data = typeof e.payload === 'string' ? JSON.parse(e.payload) : (e.payload || {}); } catch (err) { data = {}; }
  const tone = event === 'docker-session-refresh' && typeof data.ok === 'boolean'
    ? (data.ok ? 'ok' : 'error')
    : diagTone(event);
  const category = diagCategory(event, tone);
  let title = DIAG_TITLES[event] || event.replace(/[-_]+/g, ' ');
  let summary = '';
  if (event === 'pool-ai-generalize') {
    const added = Array.isArray(data.added) ? data.added : [];
    summary = (data.account ? '账户 ' + accountDisplay(data.account) + ' · ' : '') + '「' + (data.parent || '分类') + '」新增 ' + added.length + ' 个子分类' + (added.length ? '：' + added.slice(0, 6).join('、') + (added.length > 6 ? '…' : '') : '');
  } else if (event === 'humanize-delay') {
    summary = '计划 ' + (data.at || '—') + ' · 额外等待 ' + Math.round(Number(data.jitterMs || 0) / 1000) + ' 秒 · 发送前停 ' + (Number(data.preSendMs || 0) / 1000).toFixed(1) + ' 秒';
  } else if (event === 'sent' || event === 'sent-api' || event === 'natural-share') {
    summary = '发给 ' + (data.friend || '—') + (data.title ? ' · ' + String(data.title).slice(0, 90) : '');
  } else if (event === 'natural-text') {
    summary = (data.friend ? '发给 ' + data.friend + ' · ' : '') + (data.text || '已发送一条附言');
  } else if (event === 'manual-send') {
    summary = (data.dry ? '只试选片' : '立即发送') + (data.friend ? ' · ' + data.friend : '') + (data.title ? ' · ' + String(data.title).slice(0, 80) : '');
  } else if (event === 'api-send-error' || event === 'api-send-rejected' || event === 'send-failed') {
    summary = [
      data.account ? '发送账号 ' + accountDisplay(data.account) : '',
      data.friend ? '收件人 ' + data.friend : '',
      data.error || data.reason || data.statusMessage || '发送失败，查看原始数据',
    ].filter(Boolean).join(' · ');
  } else if (event === 'docker-session-refresh') {
    if (typeof data.ok === 'boolean') title += data.ok ? '成功' : '失败';
    summary = [
      data.account ? '账户 ' + accountDisplay(data.account) : '',
      data.automatic ? '自动刷新' : '手动刷新',
      data.error,
    ].filter(Boolean).join(' · ');
  } else if (event === 'api-session-invalid') {
    summary = data.message || '会话失效，需要重新导出或刷新纯 API 会话。';
  } else if (event === 'feed-captured') {
    summary = '推荐流 feed 已捕获' + (data.feedUrl ? ' · ' + String(data.feedUrl).slice(0, 80) : '');
  } else if (event === 'feed-missing') {
    summary = '当前会话没有捕获到推荐流 feed，推荐源不可用。';
  } else if (event === 'day-plan' || event === 'replan') {
    summary = (data.count != null ? '生成 ' + data.count + ' 个发送时刻' : '今日计划已更新') + (data.times ? ' · ' + (Array.isArray(data.times) ? data.times.join('、') : String(data.times).slice(0, 80)) : '');
  } else if (event === 'schedule-plan') {
    summary = '共 ' + ((Array.isArray(data.points) ? data.points.length : 0)) + ' 个触发点' + (Array.isArray(data.points) && data.points.length ? '：' + data.points.join('、') : '');
  } else if (event === 'schedule-send') {
    summary = '触发点 ' + (data.trigger || '—') + ' · 第 ' + (data.n ?? '-') + '/' + (data.count ?? '-') + ' 条' + (data.title ? ' · ' + String(data.title).slice(0, 80) : '');
  } else if (event === 'schedule-trigger-done') {
    summary = '触发点 ' + (data.trigger || '—') + ' 完成（' + (data.sent ?? 0) + '/' + (data.count ?? 0) + ' 条）';
  } else if (event === 'schedule-trigger-skipped') {
    summary = '触发点 ' + (data.trigger || '—') + ' 跳过 · ' + (data.reason === 'late-resume' ? '中断超过 10 分钟' : '错过开始超过 30 分钟') + (data.lateMin != null ? '（晚 ' + data.lateMin + ' 分钟）' : '');
  } else if (event === 'schedule-trigger-aborted') {
    summary = '触发点 ' + (data.trigger || '—') + ' 中止 · ' + (data.error || '发送失败');
  } else if (event === 'schedule-done') {
    summary = '今日计划结束：已发 ' + (data.sent ?? 0) + '/' + (data.total ?? 0) + ' 条';
  } else if (event === 'schedule-reset') {
    summary = (data.reason === 'regenerate' ? '重排' : '手动') + '重置今日计划' + (data.forceNow ? ' · 立即开始' : '');
  } else if (event === 'schedule-config') {
    summary = '触发点 ' + (data.points ?? 0) + ' 个 · 今日已发 ' + (data.sent ?? 0) + ' 条';
  } else if (event === 'schedule-retry') {
    summary = '触发点 ' + (data.trigger || '—') + ' 重试 · ' + (data.error || '发送失败');
  } else if (event === 'friend-add') {
    summary = '添加好友：' + (data.name || data.friend || '—');
  } else if (event === 'account-switch') {
    summary = '从「' + accountDisplay(data.from) + '」切换到「' + accountDisplay(data.to) + '」';
  } else if (event === 'ai-rank') {
    const bits = [];
    if (data.kept != null) bits.push('保留 ' + data.kept + ' 个候选');
    const filtered = /^filtered\s+(\d+)$/i.exec(String(data.reason || ''));
    if (filtered) bits.push('过滤 ' + filtered[1] + ' 个');
    else if (data.reason === 'all-filtered') bits.push('候选被全部过滤');
    else if (data.reason === 'kept') bits.push('已排序');
    if (data.source === 'pool') bits.push('视频池');
    else if (data.source === 'recommend') bits.push('默认推荐');
    if (data.via === 'panel') bits.push('面板选片');
    summary = bits.join(' · ') || 'AI 排序完成';
  } else if (event === 'ai-fallback') {
    const reasons = {
      off: 'AI 未开启',
      'ai-not-configured': 'AI 未配置',
      'empty-ai-output': 'AI 返回空结果',
      'ai-cache-empty': 'AI 缓存为空',
    };
    summary = reasons[data.reason] || (data.reason ? '原因：' + String(data.reason).slice(0, 120) : 'AI 未参与本次选片');
    if (data.mode) summary += ' · 模式 ' + data.mode;
  } else if (event === 'dedup-exhausted') {
    summary = '候选都已发送过，已停止重复发送' + (data.pool ? ' · ' + data.pool : '') + (data.source === 'recommend' ? ' · 默认推荐' : '');
  } else if (event.startsWith('slow-')) {
    const d = data || {};
    const reason = d.reason ? slowReasonText(d.reason) : '';
    if (event === 'slow-request') {
      summary = (d.friend ? '发给 ' + d.friend + ' · ' : '') + d.durationMin + ' 分钟 · 间隔 ' + d.minGapSec + '–' + d.maxGapSec + ' 秒 · 上限 ' + d.maxSends + ' 条'
        + ' · 已读 ' + (d.readEnabled === false ? '关' : '开');
    } else if (event === 'slow-start') {
      summary = (d.friend ? '发给 ' + d.friend + ' · ' : '') + d.durationMin + ' 分钟 · 到 ' + diagTime(d.endsAt, true) + ' 结束'
        + ' · 已读 ' + (d.readEnabled === false ? '关' : '开');
    } else if (event === 'slow-send') {
      summary = '第 ' + (d.n ?? '-') + '/' + (d.maxSends ?? '-') + ' 条'
        + (d.title ? ' · ' + String(d.title).slice(0, 50) : '')
        + ' · 上条 ' + slowDurationText(d.durationMs)
        + ' · 间隔 ' + slowDurationText(d.gapMs)
        + (d.floored ? '（按视频时长+5s 让路）' : '');
    } else if (event === 'slow-read') {
      summary = '已读目标会话' + (d.conversationId ? ' · ' + String(d.conversationId).slice(0, 46) : '');
    } else if (event === 'slow-read-fail') {
      summary = d.error || '已读失败（不影响发送）';
    } else if (event === 'daily-read') {
      summary = '排班发送后已读' + (d.friend ? ' · ' + d.friend : '') + (d.conversationId ? ' · ' + String(d.conversationId).slice(0, 40) : '');
    } else if (event === 'daily-read-fail') {
      summary = d.error || '排班已读失败（不影响发送）';
    } else if (event === 'auto-read') {
      summary = '自动已读' + (d.friend ? ' · ' + d.friend : '') + (d.friendUid ? ' · UID ' + d.friendUid : '');
    } else if (event === 'auto-read-fail') {
      summary = d.error || '自动已读失败';
    } else if (event === 'auto-read-config') {
      summary = (d.enabled ? '开启' : '关闭') + (d.friend ? ' · ' + d.friend : '') + (d.friendUid ? ' · UID ' + d.friendUid : '');
    } else if (event === 'slow-retry' || event === 'slow-fail') {
      summary = '第 ' + (d.n ?? '-') + ' 条 · ' + (d.kind || '发送失败') + (d.error ? ' · ' + d.error : '');
    } else if (event === 'slow-preempt') {
      summary = (d.count ?? 0) + ' 个日常触发点让路' + (Array.isArray(d.points) && d.points.length ? '：' + d.points.slice(0, 6).join('、') : '');
    } else if (event === 'slow-skip') {
      summary = '迟到 ' + (d.lateMin ?? '-') + ' 分钟，重新抽间隔，不补发';
    } else if (event === 'slow-paused' || event === 'slow-resumed') {
      summary = '已发 ' + (d.sent ?? 0) + ' 条 · ' + (event === 'slow-paused' ? '倒计时冻结' : '继续');
    } else if (event === 'slow-stop-request') {
      summary = '面板点了提前收束';
    } else if (event === 'slow-done' || event === 'slow-stop' || event === 'slow-blocked' || event === 'slow-exhausted' || event === 'slow-expired') {
      summary = '已发 ' + (d.sent ?? 0) + ' 条 · ' + (reason || event) + (d.error ? ' · ' + d.error : '');
    } else {
      summary = JSON.stringify(d).slice(0, 220);
    }
  } else if (event === 'mutual-sync') {
    summary = '关注 ' + (data.following ?? '-') + ' · 粉丝 ' + (data.followers ?? '-') + ' · 互关 ' + (data.mutual ?? '-')
      + ' · 更新 ' + (data.renamed ?? 0) + ' 个昵称'
      + (data.linked ? '、补 ' + data.linked + ' 个 UID' : '')
      + (data.conflicts ? ' · ' + data.conflicts + ' 个冲突' : '')
      + (Array.isArray(data.errors) && data.errors.length ? ' · ' + data.errors.join('；') : '');
  } else if (event === 'mutual-sync-error') {
    summary = data.error || '自动同步失败';
  } else if (event === 'config-update' || event === 'ai-action') {
    summary = data.summary || data.action || '配置已更新';
  } else {
    const compactData = { ...data };
    if (compactData.account) compactData.account = accountDisplay(compactData.account);
    const compact = JSON.stringify(compactData);
    summary = compact && compact !== '{}' ? compact.slice(0, 220) : (e.payload ? String(e.payload).slice(0, 220) : '无详细数据');
  }
  const raw = JSON.stringify(data, null, 2);
  return { event, title, summary, tone, category, time: diagTime(e.ts), fullTime: diagTime(e.ts, true), raw: raw === '{}' ? String(e.payload || '') : raw };
}
function renderEvents(events) {
  return (events || []).map((e) => {
    const x = diagInfo(e);
    return '<div class="diag-mini tone-' + x.tone + '">'
      + '<span class="mini-dot"></span>'
      + '<div><b>' + esc(x.title) + '</b><span title="' + esc(x.summary) + '">' + esc(x.summary) + '</span></div>'
      + '<time>' + esc(x.time) + '</time>'
      + '</div>';
  }).join('') || '<span class="muted">暂无事件</span>';
}
async function loadHomeEvents() {
  try {
    const d = await getJSON('/api/events?limit=5');
    patchHTML($('#homeEvents'), renderEvents(d.events || []));
  } catch (e) { /* ignore */ }
}
function diagFiltered() {
  const q = ($('#diagSearch') ? $('#diagSearch').value : '').trim().toLowerCase();
  const f = $('#diagFilter') ? $('#diagFilter').value : 'all';
  return (state.diagEvents || []).map(diagInfo).filter((x) => {
    if (f !== 'all' && x.category !== f) return false;
    if (!q) return true;
    return (x.event + ' ' + x.title + ' ' + x.summary + ' ' + x.raw).toLowerCase().includes(q);
  });
}
function renderDiagnostics() {
  const all = (state.diagEvents || []).map(diagInfo);
  const errors = all.filter((x) => x.tone === 'error').length;
  if ($('#diagTotal')) $('#diagTotal').textContent = all.length + ' 条事件';
  if ($('#diagErrors')) $('#diagErrors').textContent = errors + ' 个异常';
  if ($('#diagUpdated')) $('#diagUpdated').textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const list = diagFiltered();
  if ($('#diagCount')) $('#diagCount').textContent = '显示 ' + list.length + ' / ' + all.length;
  const box = $('#diagList');
  if (!box) return;
  if (!list.length) {
    state.diagSelectedIdx = -1;
    box.innerHTML = '<div class="diag-empty">没有匹配的事件</div>';
    window.dispatchEvent(new CustomEvent('hb:diag-select', { detail: { item: null, openSheet: false } }));
    emitHbState();
    return;
  }
  if (typeof state.diagSelectedIdx !== 'number' || state.diagSelectedIdx < 0 || state.diagSelectedIdx >= list.length) {
    state.diagSelectedIdx = 0;
  }
  box.innerHTML = list.map((x, idx) => '<article class="diag-item tone-' + x.tone + (idx === state.diagSelectedIdx ? ' is-selected' : '') + '" data-diag-idx="' + idx + '">'
    + '<div class="diag-rail"><span class="diag-dot"></span></div>'
    + '<div class="diag-content"><div class="diag-head"><span class="diag-title">' + esc(x.title) + '</span>'
    + '<span class="diag-code">' + esc(x.event) + '</span><time class="diag-time" title="' + esc(x.fullTime) + '">' + esc(x.fullTime) + '</time></div>'
    + '<div class="diag-summary">' + esc(x.summary) + '</div>'
    + (x.raw ? '<details class="diag-raw"><summary>原始数据</summary><pre>' + esc(x.raw) + '</pre></details>' : '')
    + '</div></article>').join('');
  box.querySelectorAll('.diag-item[data-diag-idx]').forEach((node) => {
    node.addEventListener('click', (ev) => {
      if (ev.target && ev.target.closest('details,summary,pre,a,button')) return;
      const idx = Number(node.dataset.diagIdx);
      state.diagSelectedIdx = idx;
      box.querySelectorAll('.diag-item.is-selected').forEach((el) => el.classList.remove('is-selected'));
      node.classList.add('is-selected');
      window.dispatchEvent(new CustomEvent('hb:diag-select', { detail: { item: list[idx] || null, openSheet: true } }));
    });
  });
  window.dispatchEvent(new CustomEvent('hb:diag-select', { detail: { item: list[state.diagSelectedIdx] || null, openSheet: false } }));
  emitHbState();
}
async function loadDiagnostics() {
  const box = $('#diagList');
  if (box && !state.diagEvents) box.innerHTML = '<div class="empty">加载中…</div>';
  try {
    const d = await getJSON('/api/events?limit=200');
    state.diagEvents = d.events || [];
    renderDiagnostics();
  } catch (e) {
    if (box) box.innerHTML = '<div class="diag-empty">事件读取失败：' + esc(e.message) + '</div>';
    toast('排查事件读取失败：' + e.message, 'bad');
  }
}
function bindDiagnosticsActions() {
  if ($('#diagSearch')) $('#diagSearch').addEventListener('input', renderDiagnostics);
  if ($('#diagFilter')) $('#diagFilter').addEventListener('change', renderDiagnostics);
  if ($('#diagRefresh')) $('#diagRefresh').onclick = () => loadDiagnostics();
}

/* quick API send */

/* send now */
function setSendButtonsDisabled(disabled) {
  syncSendButtons(disabled);
}
async function triggerSendNow() {
  if (state.sendJobPolling) return;
  setSendButtonsDisabled(true);
  try {
    const out = await postJSON('/api/send-now', {});
    if (!out.ok) throw new Error(out.error || '触发失败');
    const total = (out.job && out.job.total) || (state.data && Array.isArray(state.data.friends) ? state.data.friends.length : 0);
    toast(total > 1 ? `已触发发送，将依次发给 ${total} 位好友…` : '已触发发送，正在执行…', 'ok');
    pollSendJob();
  } catch (e) {
    setSendButtonsDisabled(false);
    toast('触发失败：' + e.message, 'bad');
  }
}
async function pollSendJob() {
  if (state.sendJobPolling) return;
  state.sendJobPolling = true;
  setSendButtonsDisabled(true);
  const btn = $('#btnSendNow');
  try {
    let maxLoops = 80;
    for (let i = 0; i < maxLoops; i++) {
      const d = await getJSON('/api/send-now');
      const j = d.job || {};
      if (j.total > 1) maxLoops = Math.max(maxLoops, j.total * 40);
      if (j.status === 'running') {
        if (btn) {
          btn.textContent = j.total > 1
            ? `发送中 (${Math.min(j.completed + 1, j.total)}/${j.total})…`
            : '发送中…';
        }
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      if (j.status === 'done') {
        const r = j.result || {};
        const t = (r.target && r.target.name) || '';
        if (r.total > 1 && r.partial) {
          toast(`已发 ${r.sentCount}/${r.total} 位好友（${t}），失败 ${r.failedCount} 位：${r.error || '部分失败'}`, 'bad');
        } else if (r.total > 1) {
          toast(`已发送给 ${r.sentCount} 位好友（${t}）`, 'ok');
        } else {
          toast('已发送' + (t ? '给 ' + t : '') + ' · ' + (r.toast || '成功'), 'ok');
        }
      } else if (j.status === 'failed') {
        toast('发送失败：' + ((j.result && (j.result.error || j.result.reason)) || '未知原因'), 'bad');
      }
      break;
    }
  } catch (e) { /* ignore */ }
  if (btn) btn.textContent = '立即发送一次';
  setSendButtonsDisabled(false);
  state.sendJobPolling = false;
  loadHome();
}

/* ---------------- accounts ---------------- */
async function loadAccounts() {
  try {
    const [acc, st] = await Promise.all([getJSON('/api/accounts'), getJSON('/api/status').catch(() => null)]);
    state.accounts = acc;
    if (st) state.status = st;
    if (!hasAccounts()) {
      // Deleted down to zero: drop per-account state so no stale account data leaks into views.
      state.data = null; state.api = null; state.config = null; state.cfgLoaded = false;
    }
    renderAccounts();
    if (state.acctMenuOpen) renderAcctMenu();
    renderTopbar(); renderSidebar();
    if (hasAccounts()) {
      loadMutualCacheOnly().catch(() => {});
      loadApiSession(acc.active).catch(() => {});
    }
  } catch (e) { toast('账户加载失败：' + e.message, 'bad'); }
}
function renderAccounts() {
  const acc = state.accounts || { accounts: [], active: null };
  const active = acc.accounts.find((a) => a.label === acc.active) || acc.accounts[0];
  const dockerLogin = acc.dockerLogin === true;
  const reconnect = $('#acctReconnect');
  reconnect.hidden = !dockerLogin || !active;
  reconnect.onclick = active ? () => openLoginWorkspace({ label: active.label }, active.name || active.label) : null;
  $('#newAcctQr').disabled = false;
  $('#newAcctLoginHint').textContent = dockerLogin ? '在网页里用抖音 App 扫码登录' : '应用内扫码登录，不依赖外部浏览器';
  $('#newAcctLoginNote').textContent = dockerLogin ? '确认账号并保存会话后，新账户会以暂停状态添加。' : '新账户默认暂停，扫码登录后自动识别昵称并保存会话。';
  if (active) {
    $('#acctTitle').textContent = active.name || active.label;
    $('#acctLabelSub').textContent = (active.friends || []).length + ' 位好友 · ' + active.port + ' 端口 · ' + (active.enabled ? '运行中' : '已暂停');
    $('#acctFriend').textContent = (active.friends || []).join('、') || '未配置';
    $('#acctPort').textContent = active.port;
    $('#acctBands').textContent = (active.points ?? 0) + ' 个';
    $('#acctSends').textContent = active.sends + ' 条';
    $('#acctProfile').textContent = active.profile || '-';
    $('#acctRename').value = active.name || active.label;
    setPill($('#acctPill'), active.enabled ? '运行中' : '已暂停', active.enabled ? 'ok' : 'warn');
  } else {
    $('#acctTitle').textContent = '还没有账户';
    $('#acctLabelSub').textContent = '扫码添加一个抖音账户后，这里会显示账户信息';
    $('#acctFriend').textContent = '-';
    $('#acctPort').textContent = '-';
    $('#acctBands').textContent = '-';
    $('#acctSends').textContent = '-';
    $('#acctProfile').textContent = '-';
    $('#acctRename').value = '';
    setPill($('#acctPill'), '无账户', 'warn');
  }
  const sessionCard = $('#apiSessionCard');
  if (sessionCard) sessionCard.hidden = !active;
  const sessionBtn = $('#acctSessionBtn');
  if (sessionBtn) sessionBtn.disabled = !active;
  $('#acctDetectName').disabled = !active;
  $('#acctRenameBtn').disabled = !active;
  const list = acc.accounts || [];
  const rows = list.map((a) => {
    const isActive = a.label === acc.active;
    const displayName = a.name || a.label;
    const loginBadge = dockerLogin && {
      'ready': ['会话已保存', 'ok'],
      'needs-login': ['需要登录', 'warn'],
      'refreshing': ['正在刷新会话', 'blue'],
    }[a.loginState];
    return '<div class="account-row' + (isActive ? ' active' : '') + '">'
      + '<div class="avatar">' + esc(String(displayName).slice(0, 1).toUpperCase()) + '</div>'
      + '<div class="account-main"><div class="account-name">' + esc(displayName) + (isActive ? ' <span class="pill blue" style="margin-left:6px">面板当前</span>' : '')
      + (a.enabled ? ' <span class="pill ok" style="margin-left:6px">运行中</span>' : ' <span class="pill warn" style="margin-left:6px">已暂停</span>')
      + (loginBadge ? ' <span class="pill ' + loginBadge[1] + '" title="' + esc(a.loginError || loginBadge[0]) + '">' + loginBadge[0] + '</span>' : '') + '</div>'
      + '<div class="account-meta">好友 ' + esc((a.friends || []).join('、') || '-') + ' · 端口 ' + a.port + ' · ' + (a.points ?? 0) + ' 个触发点 · ' + a.sends + ' 条</div></div>'
      + '<div class="account-actions">'
      + (dockerLogin ? '<button class="btn soft sm" type="button" data-account-relogin="' + esc(a.label) + '">重新登录</button>' : '')
      + (isActive ? '<button class="btn ghost sm" disabled>面板已选</button>' : '<button class="btn sm" data-switch="' + esc(a.label) + '">切到面板</button>')
      + '<button class="btn ghost sm" data-acc-enable="' + esc(a.label) + '" data-value="' + (a.enabled ? '0' : '1') + '">' + (a.enabled ? '暂停' : '继续') + '</button>'
      + '<button class="btn danger sm" data-acc-del="' + esc(a.label) + '" data-acc-name="' + esc(displayName) + '">删除</button>'
      + '</div></div>';
  }).join('');
  $('#acctList').innerHTML = rows || '<div class="empty">还没有账户，先用这里的「扫码添加账户」添加一个</div>';
  $$('[data-account-relogin]', $('#acctList')).forEach((button) => button.onclick = () => {
    const label = button.dataset.accountRelogin;
    openLoginWorkspace({ label }, list.find((account) => account.label === label)?.name || label);
  });
  $$('[data-switch]').forEach((b) => b.addEventListener('click', () => switchAccount(b.dataset.switch)));
  $$('[data-acc-enable]').forEach((b) => b.addEventListener('click', () => setAccountEnabled(b.dataset.accEnable, b.dataset.value === '1')));
  $$('[data-acc-del]').forEach((b) => b.addEventListener('click', () => deleteAccount(b.dataset.accDel, b.dataset.accName)));
}

async function deleteAccount(label, name) {
  const isActive = state.accounts && state.accounts.active === label;
  const isLast = !state.accounts || (state.accounts.accounts || []).length <= 1;
  const tip = '确定删除账户「' + (name || label) + '」？\n将清理该账户的排班配置、好友列表与纯 API 会话。'
    + (isLast ? '\n（这是最后一个账户，删除后面板将没有任何账户，需要重新扫码添加）'
      : (isActive ? '\n（删除后将自动切换到其他账户）' : ''));
  if (!window.confirm(tip)) return;
  try {
    await postJSON('/api/accounts', { label }, 'DELETE');
    state.config = null;
    state.cfgLoaded = false;
    resetMutualView();
    toast('已删除账户「' + (name || label) + '」', 'ok');
    await loadAccounts();
    if (hasAccounts()) {
      await loadHome();
    } else {
      // Back to the 账户 page empty state; other views are gated on having an account.
      state.data = null;
      state.api = null;
      if (state.view !== 'accounts') navigate('accounts');
    }
  } catch (e) { toast('删除失败：' + e.message, 'bad'); }
}

async function setAccountEnabled(label, enabled) {
  try {
    await postJSON('/api/accounts/enable', { label, enabled });
    toast((enabled ? '已启用 ' : '已暂停 ') + label, 'ok');
    await loadAccounts();
  } catch (e) { toast('操作失败：' + e.message, 'bad'); }
}

let mutualCache = null;
function resetMutualView() {
  mutualCache = null;
  state.mutualCache = null;
  state.mutualLoading = false;
  state.mutualError = '';
  state.mutualTab = 'mutual';
  state.mutualSearch = '';
  if (state.mutualSyncPoll) { clearTimeout(state.mutualSyncPoll); state.mutualSyncPoll = null; }
  const search = document.getElementById('mutualSearch');
  if (search) search.value = '';
}

function scheduleMutualPoll(active, attempt = 0) {
  if (state.mutualSyncPoll) { clearTimeout(state.mutualSyncPoll); state.mutualSyncPoll = null; }
  if (!active || attempt >= 18) return;
  const expectedLabel = state.data && state.data.account;
  state.mutualSyncPoll = setTimeout(async () => {
    state.mutualSyncPoll = null;
    if ((state.data && state.data.account) !== expectedLabel) return;
    try {
      const d = await getJSON('/api/accounts/mutual-friends');
      if ((state.data && state.data.account) !== expectedLabel) return;
      mutualCache = d;
      state.mutualCache = d;
      if (!d.syncing) {
        await Promise.all([loadFriendRows(), loadAutoRead()]);
      }
      renderUnifiedFriends();
      if (d.syncing) scheduleMutualPoll(true, attempt + 1);
    } catch (e) {}
  }, 2000);
}

function mutualActiveList(cache = mutualCache) {
  if (!cache) return [];
  if (state.mutualTab === 'following') return Array.isArray(cache.followingList) ? cache.followingList : [];
  if (state.mutualTab === 'followers') return Array.isArray(cache.followerList) ? cache.followerList : [];
  if (state.mutualTab === 'analysis') return [];
  return Array.isArray(cache.mutual) ? cache.mutual : [];
}

async function loadFriendRows() {
  try {
    const d = await getJSON('/api/friends');
    state.friendRows = Array.isArray(d.friends) ? d.friends : [];
  } catch (e) {
    state.friendRows = Array.isArray(state.friendRows) ? state.friendRows : [];
  }
  return state.friendRows;
}

function renderMutualSyncBadge(cache = mutualCache) {
  const pill = document.getElementById('mutualSyncBadge');
  const txt = document.getElementById('mutualSyncText');
  if (!pill || !txt) return;
  if (cache && cache.syncing) {
    pill.className = 'sync-pill syncing';
    txt.textContent = '正在后台自动同步…';
    return;
  }
  if (cache && cache.fetchedAt) {
    const t = timeOf(cache.fetchedAt);
    if (cache.syncError && cache.stale) {
      pill.className = 'sync-pill warn';
      txt.textContent = '自动同步待重试 · 上次 ' + t;
      pill.title = cache.syncError;
    } else {
      pill.className = 'sync-pill ok';
      txt.textContent = '自动同步 · ' + t + ' 已更新';
      pill.title = '每 ' + (cache.syncHours || 6) + ' 小时及登录/切号时自动刷新';
    }
    return;
  }
  if (cache && cache.syncError) {
    pill.className = 'sync-pill warn';
    txt.textContent = cache.hasSession === false ? '等待扫码/会话就绪后同步' : '自动同步待重试';
    pill.title = cache.syncError;
    return;
  }
  if (cache && cache.hasSession === false) {
    pill.className = 'sync-pill';
    txt.textContent = '登录后自动同步';
    pill.title = '扫码或导出会话后将自动拉取互关与粉丝';
    return;
  }
  pill.className = 'sync-pill';
  txt.textContent = '准备自动同步…';
}

async function loadMutualCacheOnly() {
  const label = state.data && state.data.account;
  const fetched = mutualCache && mutualCache.fetchedAt ? Date.parse(mutualCache.fetchedAt) : 0;
  const fresh = Number.isFinite(fetched) && fetched > 0 && (Date.now() - fetched) < MUTUAL_UI_TTL_MS;
  if (mutualCache && mutualCache.label === label && fresh && !mutualCache.syncing) {
    await loadFriendRows();
    renderUnifiedFriends();
    return;
  }
  try {
    const d = await getJSON('/api/accounts/mutual-friends');
    mutualCache = d;
    state.mutualCache = d;
    state.mutualError = d.syncError || '';
    await loadFriendRows();
    renderUnifiedFriends();
    scheduleMutualPoll(!!d.syncing, 0);
  } catch (e) {
    renderUnifiedFriends();
  }
}

function buildUnifiedDirectory() {
  const cache = mutualCache || {};
  const mutualArr = Array.isArray(cache.mutual) ? cache.mutual : [];
  const followingArr = Array.isArray(cache.followingList) ? cache.followingList : [];
  const followerArr = Array.isArray(cache.followerList) ? cache.followerList : [];
  const rows = Array.isArray(state.friendRows) ? state.friendRows : [];
  const arCfg = (state.autoRead && state.autoRead.config) || {};
  const arSelectedList = Array.isArray(arCfg.friends) ? arCfg.friends : [];

  const mutualUids = new Set(mutualArr.map((u) => String(u.uid || '').trim()).filter(Boolean));
  const syncedUids = new Set();
  [...mutualArr, ...followingArr, ...followerArr].forEach((u) => {
    const uid = String(u && u.uid || '').trim();
    if (uid) syncedUids.add(uid);
  });

  const rowByUid = new Map();
  const rowByName = new Map();
  rows.forEach((r) => {
    const uid = String(r.userid || '').trim();
    if (uid) rowByUid.set(uid, r);
    if (r.name) rowByName.set(r.name, r);
  });

  const toEntry = (u) => {
    const uid = String((u && (u.uid || u.userid)) || '').trim();
    const name = String((u && u.name) || uid || '（无昵称）').trim();
    const row = (uid && rowByUid.get(uid)) || rowByName.get(name) || null;
    const isMutual = !!uid && mutualUids.has(uid);
    return {
      key: uid ? ('u:' + uid) : ('n:' + name),
      uid,
      name,
      row,
      sendEnabled: !!(row && row.enabled),
      mutual: isMutual,
      inSynced: !syncedUids.size || (!!uid && syncedUids.has(uid)),
    };
  };

  const dedup = (arr) => {
    const seen = new Set();
    const out = [];
    for (const u of arr) {
      const e = toEntry(u);
      if (seen.has(e.key)) continue;
      seen.add(e.key);
      out.push(e);
    }
    return out;
  };

  const allEntries = dedup([...mutualArr, ...followingArr, ...followerArr, ...rows, ...arSelectedList]);
  return {
    cache,
    mutualUids,
    mutualEntries: dedup(mutualArr),
    followingEntries: dedup(followingArr),
    followerEntries: dedup(followerArr),
    allEntries,
  };
}

function renderUnifiedFriends() {
  const cache = mutualCache;
  renderMutualSyncBadge(cache);

  const dir = buildUnifiedDirectory();
  const arCfg = (state.autoRead && state.autoRead.config) || {};
  const arSt = (state.autoRead && state.autoRead.state) || {};
  const arSelected = new Set((state.autoReadDraft ? state.autoReadDraft.selectedUids : (arCfg.friends || []).map((f) => String(f.uid || ''))).filter(Boolean));
  const arResultByUid = new Map((Array.isArray(arSt.friends) ? arSt.friends : []).map((f) => [String(f.uid || ''), f]));

  const sendActive = dir.allEntries.filter((e) => e.sendEnabled);
  const readActive = dir.allEntries.filter((e) => e.uid && arSelected.has(e.uid));
  const activeUnion = dir.allEntries.filter((e) => e.sendEnabled || (e.uid && arSelected.has(e.uid)));

  if ($('#friendCountPill')) $('#friendCountPill').textContent = '投递 ' + sendActive.length + ' · 已读 ' + readActive.length;
  if ($('#cfgHeroFriends')) $('#cfgHeroFriends').textContent = sendActive.length;

  if ($('#mutualTabMutual')) $('#mutualTabMutual').textContent = cache && cache.cached ? dir.mutualEntries.length : '-';
  if ($('#mutualTabActive')) $('#mutualTabActive').textContent = activeUnion.length;
  if ($('#mutualTabFollowing')) $('#mutualTabFollowing').textContent = cache && cache.cached ? (cache.followingTotal ?? dir.followingEntries.length) : '-';
  if ($('#mutualTabFollowers')) $('#mutualTabFollowers').textContent = cache && cache.cached ? (cache.followersTotal ?? dir.followerEntries.length) : '-';
  $$('#mutualTabs [data-mutual-tab]').forEach((b) => b.classList.toggle('active', b.dataset.mutualTab === state.mutualTab));

  const sumLeft = $('#friendsSummaryLeft');
  if (sumLeft) {
    if (!sendActive.length && !readActive.length) {
      sumLeft.innerHTML = '<span class="muted">暂无启用对象，打开下方任意好友的「投递视频」或「自动已读」开关即可生效</span>';
    } else {
      const sendHtml = sendActive.length
        ? ('<span>投递：</span>' + sendActive.map((e) => '<span class="friends-chip send"><span class="cdot"></span><span>' + esc(e.name) + '</span>'
          + (e.uid ? '<span class="tail">' + esc(e.uid.slice(-4)) + '</span>' : '')
          + '<button class="cx" type="button" title="停用视频投递" data-u-chip-send-off="' + esc(e.uid) + '" data-u-id="' + (e.row ? e.row.id : '') + '" data-u-name="' + esc(e.name) + '">×</button></span>').join(''))
        : '';
      const readHtml = readActive.length
        ? ('<span style="' + (sendActive.length ? 'margin-left:6px' : '') + '">已读：</span>' + readActive.map((e) => '<span class="friends-chip read"><span class="cdot"></span><span>' + esc(e.name) + '</span>'
          + '<span class="tail">' + esc(e.uid.slice(-4)) + '</span>'
          + '<button class="cx" type="button" title="取消自动已读" data-u-chip-read-off="' + esc(e.uid) + '" data-u-name="' + esc(e.name) + '">×</button></span>').join(''))
        : '';
      sumLeft.innerHTML = sendHtml + readHtml;
    }
  }

  const searchBox = $('#mutualSearchBox');
  if (searchBox) searchBox.hidden = state.mutualTab === 'analysis';

  const box = $('#mutualList');
  if (!box) return;
  if (state.mutualTab === 'analysis') {
    if (!cache || !cache.cached) {
      box.innerHTML = '<div class="friend-select-empty">' + (cache && cache.syncing ? '正在后台自动同步互关与粉丝列表…' : '暂无同步数据，登录或会话就绪后会自动同步。') + '</div>';
      return;
    }
    const a = cache.analysis || {};
    const stat = (k, v, unit) => '<div class="ma"><div class="k">' + k + '</div><div class="v">' + (v == null ? '-' : v) + (unit ? '<small>' + unit + '</small>' : '') + '</div></div>';
    box.innerHTML = '<div class="mutual-analysis">'
      + stat('关注', a.following ?? cache.following, '人')
      + stat('粉丝', a.followers ?? cache.followers, '人')
      + stat('互关', a.mutual ?? dir.mutualEntries.length, '人')
      + stat('互关率', a.mutualRate, '%')
      + stat('关注未回关', a.followingOnly, '人')
      + stat('粉丝未关注', a.followerOnly, '人')
      + stat('关注总数', cache.followingTotal, '人')
      + stat('粉丝总数', cache.followersTotal, '人')
      + '</div>'
      + '<div class="field-note" style="padding:0 10px 10px">'
      + '互关按 UID 自动计算；系统每 ' + (cache.syncHours || 6) + ' 小时自动更新。'
      + (cache.complete && cache.complete.followers === false ? ' 粉丝列表未读全，相关数字偏小。' : '')
      + (cache.errors && cache.errors.length ? ' 部分警告：' + esc(cache.errors.join('；')) : '')
      + '</div>';
    return;
  }

  let source = dir.mutualEntries;
  if (state.mutualTab === 'active') source = activeUnion;
  else if (state.mutualTab === 'following') source = dir.followingEntries;
  else if (state.mutualTab === 'followers') source = dir.followerEntries;

  if (!source.length && state.mutualTab === 'mutual' && dir.allEntries.length && !(cache && cache.cached)) {
    source = dir.allEntries;
  }

  const q = String(state.mutualSearch || '').trim().toLowerCase();
  const filtered = source
    .filter((e) => !q || e.name.toLowerCase().includes(q) || e.uid.includes(q))
    .slice()
    .sort((a, b) => {
      const sa = (a.sendEnabled ? 2 : 0) + (a.uid && arSelected.has(a.uid) ? 1 : 0);
      const sb = (b.sendEnabled ? 2 : 0) + (b.uid && arSelected.has(b.uid) ? 1 : 0);
      return sb - sa;
    });

  if (!filtered.length) {
    if (cache && cache.syncing) {
      box.innerHTML = '<div class="friend-select-empty">正在后台自动同步关注与粉丝列表…</div>';
    } else {
      box.innerHTML = '<div class="friend-select-empty">' + (q ? '没有匹配「' + esc(q) + '」的好友' : (cache && !cache.cached ? '等待会话就绪后自动同步好友列表。' : '当前分类暂无好友。')) + '</div>';
    }
    return;
  }

  const shown = filtered.slice(0, 300);
  box.innerHTML = '<div class="friends-list-head"><span>好友</span><span></span><span>投递视频</span><span>自动已读</span></div>'
    + shown.map((e) => {
      const sOn = !!e.sendEnabled;
      const rOn = !!(e.uid && arSelected.has(e.uid));
      const res = e.uid ? arResultByUid.get(e.uid) : null;
      const dotCls = res ? (res.ok ? 'ok' : 'bad') : '';
      const dotTip = res ? (res.ok ? ('上次已读成功 ' + timeOf(res.lastReadAt)) : ('上次已读失败：' + (res.error || '未知'))) : '';
      const tags = [];
      if (!e.uid) tags.push('<span class="tag warn">无 UID</span>');
      else if (cache && cache.cached && !e.mutual) tags.push('<span class="tag">非互关</span>');
      if (e.row && !e.inSynced) {
        tags.push('<button class="btn ghost sm" type="button" data-u-del="' + e.row.id + '" title="从发送记录中清理">移除</button>');
      }
      return '<div class="friend-u-row">'
        + '<div class="friend-u-main">'
        + '<span class="friend-u-name" title="' + esc(e.name) + '">' + esc(e.name) + '</span>'
        + (e.uid ? '<span class="friend-u-uid">UID ' + esc(e.uid) + '</span>' : '')
        + '</div>'
        + '<div class="friend-u-tags">' + tags.join('') + '</div>'
        + '<div class="friend-u-cell">'
        + '<button class="u-switch ' + (sOn ? 'on-send' : '') + '" type="button" role="switch" aria-checked="' + sOn + '"'
        + ' data-u-send="' + esc(e.uid) + '" data-u-id="' + (e.row ? e.row.id : '') + '" data-u-name="' + esc(e.name) + '" data-u-mutual="' + (e.mutual ? '1' : '0') + '"'
        + ' title="' + (sOn ? '点击停用视频投递' : '点击开启视频投递') + '"></button>'
        + '</div>'
        + '<div class="friend-u-cell">'
        + '<span class="ar-dot' + (dotCls ? ' ' + dotCls : '') + '" title="' + esc(dotTip) + '"></span>'
        + '<button class="u-switch ' + (rOn ? 'on-read' : '') + '" type="button" role="switch" aria-checked="' + rOn + '"'
        + (e.uid ? '' : ' disabled title="无 UID 无法自动已读"')
        + ' data-u-read="' + esc(e.uid) + '" data-u-name="' + esc(e.name) + '"'
        + ' title="' + (e.uid ? (rOn ? '点击取消自动已读' : '点击加入自动已读') : '无 UID 无法自动已读') + '"></button>'
        + '</div>'
        + '</div>';
    }).join('')
    + (filtered.length > shown.length ? '<div class="mutual-people-more">只显示前 ' + shown.length + ' 条，共 ' + filtered.length + ' 条；用搜索缩小范围。</div>' : '');
}

async function toggleUnifiedSend({ id, uid, name, enabled, isMutual }) {
  try {
    const r = await postJSON('/api/friends', {
      id: id ? Number(id) : undefined,
      userid: uid || undefined,
      name: name || undefined,
      enabled: !!enabled,
    }, 'PATCH');
    state.friendRows = Array.isArray(r.friends) ? r.friends : state.friendRows;
    renderUnifiedFriends();
    await Promise.all([
      loadHome(),
      loadHomeScheduleConfig({ force: true }).catch(() => {}),
      loadTodayVideos().catch(() => {}),
    ]);
    if (enabled && !isMutual && mutualCache && mutualCache.cached) {
      toast('已开启投递「' + name + '」（提示：非互关好友可能受抖音私信限制）', 'ok');
    } else {
      toast((enabled ? '已开启投递：' : '已停用投递：') + name, 'ok');
    }
  } catch (e) {
    toast('操作失败：' + e.message, 'bad');
  }
}

async function deleteUnifiedFriend(id) {
  if (!window.confirm('从当前账户清理这条旧好友记录？')) return;
  try {
    const r = await getJSON('/api/friends/' + id, { method: 'DELETE' });
    state.friendRows = Array.isArray(r.friends) ? r.friends : state.friendRows;
    renderUnifiedFriends();
    await Promise.all([
      loadHome(),
      loadHomeScheduleConfig({ force: true }).catch(() => {}),
      loadTodayVideos().catch(() => {}),
    ]);
    toast('已移除旧好友记录', 'ok');
  } catch (e) {
    toast('移除失败：' + e.message, 'bad');
  }
}

let loginPollTimer = null;
let loginWorkspace = null;

async function requestLoginWorkspace(action, { id, body, keepalive = false } = {}) {
  const query = id ? '?id=' + encodeURIComponent(id) : '';
  const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive } : {};
  return getJSON('/api/login-workspace/' + action + query, options);
}

function workspaceTerminal(workspace) {
  return ['ready', 'error', 'cancelled'].includes(workspace.state);
}

function workspaceDesktopUrl(workspace) {
  if (!workspace.novncUrl || !['waiting', 'challenge'].includes(workspace.state)) return '';
  try {
    const url = new URL(workspace.novncUrl, location.origin);
    const path = '/login-desktop/' + encodeURIComponent(workspace.id) + '/';
    return url.origin === location.origin && url.pathname.startsWith(path) ? url.href : '';
  } catch (e) { return ''; }
}

function clearWorkspaceQr(workspace) {
  if (workspace.qrUrl) URL.revokeObjectURL(workspace.qrUrl);
  workspace.qrUrl = '';
  const qr = $('#dockerLoginQr');
  qr.hidden = true;
  qr.removeAttribute('src');
}

async function loadWorkspaceQr(workspace) {
  if (!workspace.id || workspace.qrLoading || Date.now() < (workspace.nextQrAt || 0)) return;
  workspace.qrLoading = true;
  workspace.nextQrAt = Date.now() + 3500;
  try {
    const response = await fetch('/api/login-workspace/qr?id=' + encodeURIComponent(workspace.id), { cache: 'no-store' });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) return;
    const blob = await response.blob();
    if (loginWorkspace !== workspace || workspace.state !== 'waiting') return;
    clearWorkspaceQr(workspace);
    workspace.qrUrl = URL.createObjectURL(blob);
    const qr = $('#dockerLoginQr');
    qr.src = workspace.qrUrl;
    qr.hidden = false;
    $('#dockerLoginQrHint').textContent = '请用抖音 App 扫码，随后回到此页保存会话。';
  } catch (e) {
    // The browser can return a QR on the next poll once it has finished loading.
  } finally {
    workspace.qrLoading = false;
  }
}

function clearWorkspaceExportFrame(workspace) {
  if (workspace.exportFrameUrl) URL.revokeObjectURL(workspace.exportFrameUrl);
  workspace.exportFrameUrl = '';
  const image = $('#dockerLoginExportFrame');
  image.hidden = true;
  image.removeAttribute('src');
  $('#dockerLoginExportHint').hidden = true;
}

async function loadWorkspaceExportFrame(workspace) {
  if (!workspace.screenAvailable || workspace.exportFrameLoading) return;
  workspace.exportFrameLoading = true;
  try {
    const response = await fetch('/api/login-workspace/export-screen?id=' + encodeURIComponent(workspace.id), {
      cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/jpeg')) return;
    const blob = await response.blob();
    if (loginWorkspace !== workspace || workspace.state !== 'exporting') return;
    if (workspace.exportFrameUrl) URL.revokeObjectURL(workspace.exportFrameUrl);
    workspace.exportFrameUrl = URL.createObjectURL(blob);
    const image = $('#dockerLoginExportFrame');
    image.src = workspace.exportFrameUrl;
    image.hidden = false;
    $('#dockerLoginExportHint').hidden = true;
  } catch (e) {
    // A navigation or browser shutdown can interrupt a frame. Keep the last image.
  } finally {
    workspace.exportFrameLoading = false;
  }
}

function renderLoginWorkspace(workspace) {
  const messages = {
    starting: '正在启动抖音浏览器…',
    waiting: '等待扫码登录',
    challenge: '请打开验证画面，完成抖音要求的验证。',
    'logged-in': '扫码成功，请核对账号并保存会话。',
    exporting: '已登录，正在准备发送会话…',
    ready: '登录完成，发送会话已保存。',
    error: '登录工作区未完成。',
    cancelled: '登录工作区已关闭。',
  };
  const nextStatus = messages[workspace.state] || messages.starting;
  const status = $('#dockerLoginStatus');
  if (status.textContent !== nextStatus) status.textContent = nextStatus;
  const error = $('#dockerLoginError');
  const errorText = workspace.error || workspace.actionError || '';
  if (error.textContent !== errorText) error.textContent = errorText;
  error.hidden = !errorText;
  const notice = $('#dockerLoginNotice');
  notice.textContent = workspace.notice || '';
  notice.hidden = !workspace.notice;

  const waiting = workspace.state === 'waiting';
  if (!waiting) clearWorkspaceQr(workspace);
  if (!workspace.qrUrl) $('#dockerLoginQrHint').textContent = '正在等待二维码。二维码未出现或已过期时，可打开验证画面。';
  const desktopUrl = workspaceDesktopUrl(workspace);
  const remoteShown = !!desktopUrl && workspace.showRemote;
  const exporting = workspace.state === 'exporting';
  const keepExportFrame = exporting || (workspace.state === 'error' && !!workspace.exportFrameUrl);
  if (!keepExportFrame) clearWorkspaceExportFrame(workspace);
  if (exporting) {
    $('#dockerLoginExportHint').hidden = !!workspace.exportFrameUrl;
    loadWorkspaceExportFrame(workspace);
  }
  $('#dockerLoginQrBox').hidden = !waiting || remoteShown;
  $('#dockerLoginDialog').dataset.remote = String(remoteShown || keepExportFrame);
  const remote = $('#dockerLoginRemote');
  remote.hidden = !remoteShown;
  if (remoteShown && remote.getAttribute('src') !== desktopUrl) remote.src = desktopUrl;
  if (!remoteShown && remote.hasAttribute('src')) remote.removeAttribute('src');
  const toggleRemote = $('#dockerLoginToggleRemote');
  toggleRemote.hidden = !desktopUrl;
  toggleRemote.textContent = remoteShown ? '关闭验证画面' : '打开验证画面';
  toggleRemote.setAttribute('aria-expanded', String(remoteShown));
  if (waiting && !remoteShown && workspace.qrAvailable !== false) loadWorkspaceQr(workspace);

  const account = $('#dockerLoginAccount');
  account.hidden = !workspace.uid || !['logged-in', 'exporting', 'ready'].includes(workspace.state);
  account.textContent = workspace.uid ? (workspace.nickname || '已登录的抖音账号') + ' · UID ' + workspace.uid : '';
  const confirm = workspace.state === 'logged-in' && workspace.requiresConfirmation;
  $('#dockerLoginConfirm').hidden = !confirm;
  const finish = $('#dockerLoginFinish');
  finish.hidden = workspace.state !== 'logged-in';
  finish.disabled = !!workspace.pending || !workspace.uid;
  finish.textContent = confirm ? '确认绑定此 UID' : '保存会话';
  const close = $('#dockerLoginClose');
  close.textContent = workspace.state === 'ready' ? '完成' : workspaceTerminal(workspace) ? '关闭' : '取消';
  close.disabled = !!workspace.closing || !!workspace.pending || workspace.state === 'exporting';
}

function scheduleWorkspacePoll(workspace) {
  clearTimeout(workspace.timer);
  if (loginWorkspace !== workspace || workspaceTerminal(workspace)) return;
  workspace.timer = setTimeout(async () => {
    const revision = workspace.revision;
    try {
      const status = await requestLoginWorkspace('status', { id: workspace.id });
      if (loginWorkspace !== workspace || revision !== workspace.revision) return;
      if (status.state !== workspace.state || status.uid !== workspace.uid) workspace.actionError = '';
      Object.assign(workspace, { error: '', uid: undefined, nickname: undefined, requiresConfirmation: false, novncUrl: '' }, status);
      renderLoginWorkspace(workspace);
      if (workspace.state === 'ready') {
        const msg = $('#newAcctMsg');
        if (!workspace.relogin) msg.textContent = '已添加「' + (workspace.nickname || workspace.label) + '」并保存会话。';
        await Promise.all([loadAccounts(), loadHome()]);
        if (state.view === 'accounts' || state.view === 'config') await loadApiSession();
      }
    } catch (e) {
      if (loginWorkspace !== workspace || revision !== workspace.revision) return;
      if (e.status === 404 || e.status === 410) workspace.state = 'cancelled';
      workspace.error = e.message;
      renderLoginWorkspace(workspace);
    } finally {
      if (revision === workspace.revision) scheduleWorkspacePoll(workspace);
    }
  }, 1600);
}

async function openLoginWorkspace(input, accountName) {
  if (loginWorkspace) return;
  const workspace = { state: 'starting', revision: 0, closing: false, pending: false, relogin: !!input.label };
  loginWorkspace = workspace;
  const dialog = $('#dockerLoginDialog');
  $('#dockerLoginTitle').textContent = accountName ? '重新登录「' + accountName + '」' : '扫码添加账户';
  renderLoginWorkspace(workspace);
  dialog.showModal();
  try {
    const status = await requestLoginWorkspace('start', { body: input });
    if (loginWorkspace !== workspace) {
      if (status.id) await requestLoginWorkspace('cancel', { body: { id: status.id }, keepalive: true });
      return;
    }
    Object.assign(workspace, status);
    renderLoginWorkspace(workspace);
    scheduleWorkspacePoll(workspace);
  } catch (e) {
    if (loginWorkspace !== workspace) return;
    Object.assign(workspace, { state: 'error', error: e.message });
    renderLoginWorkspace(workspace);
  }
}

async function finishLoginWorkspace() {
  const workspace = loginWorkspace;
  if (!workspace || workspace.pending || workspace.state !== 'logged-in' || !workspace.uid) return;
  workspace.pending = true;
  workspace.actionError = '';
  workspace.revision++;
  clearTimeout(workspace.timer);
  renderLoginWorkspace(workspace);
  try {
    const body = { id: workspace.id };
    if (workspace.requiresConfirmation) body.confirmUid = workspace.uid;
    const status = await requestLoginWorkspace('finish', { body });
    if (loginWorkspace !== workspace) return;
    Object.assign(workspace, { error: '' }, status);
  } catch (e) {
    if (loginWorkspace !== workspace) return;
    if (e.result?.requiresConfirmation) Object.assign(workspace, e.result);
    else workspace.actionError = e.message;
  } finally {
    if (loginWorkspace === workspace) {
      workspace.pending = false;
      renderLoginWorkspace(workspace);
      scheduleWorkspacePoll(workspace);
    }
  }
}

async function closeLoginWorkspace() {
  const workspace = loginWorkspace;
  if (!workspace || workspace.closing || workspace.pending || workspace.state === 'exporting') return;
  if (workspace.id && !workspaceTerminal(workspace)) {
    workspace.closing = true;
    workspace.revision++;
    clearTimeout(workspace.timer);
    renderLoginWorkspace(workspace);
    try {
      await requestLoginWorkspace('cancel', { body: { id: workspace.id } });
    } catch (e) {
      if (e.status !== 404 && e.status !== 410) {
        Object.assign(workspace, { closing: false, error: e.message });
        renderLoginWorkspace(workspace);
        scheduleWorkspacePoll(workspace);
        return;
      }
    }
  }
  clearTimeout(workspace.timer);
  clearWorkspaceQr(workspace);
  clearWorkspaceExportFrame(workspace);
  $('#dockerLoginRemote').removeAttribute('src');
  loginWorkspace = null;
  $('#dockerLoginDialog').close();
}

async function detectAccountName(label) {
  try {
    const r = await postJSON('/api/accounts/detect-name', { label });
    if (r.loggedIn) {
      toast('已识别：' + (r.nickname || r.accountName || label), 'ok', 5000);
      await loadAccounts();
      await loadHome();
    } else {
      toast(r.reason || '尚未登录', 'warn');
    }
    return r;
  } catch (e) {
    toast('识别失败：' + e.message, 'bad');
    return { ok: false, error: e.message };
  }
}

function pollAccountLogin(label) {
  if (loginPollTimer) clearInterval(loginPollTimer);
  let ticks = 0;
  const msg = document.getElementById('newAcctMsg');
  loginPollTimer = setInterval(async () => {
    ticks++;
    try {
      const d = await postJSON('/api/accounts/detect-name', { label });
      if (d.loggedIn) {
        clearInterval(loginPollTimer);
        loginPollTimer = null;
        if (msg) msg.textContent = '登录成功：' + (d.nickname || d.accountName || label) + '（账户已添加）';
        toast('扫码成功：' + (d.nickname || d.accountName || label), 'ok', 7000);
        await loadAccounts();
        await loadHome();
        return;
      }
    } catch (e) { /* ignore */ }
    if (ticks % 4 === 0 && msg) msg.textContent = '等待扫码登录…（也可以点「识别抖音昵称」手动检测）';
    if (ticks >= 100) {
      clearInterval(loginPollTimer);
      loginPollTimer = null;
      if (msg) msg.textContent = '未检测到登录，可在账户页点「识别抖音昵称」重试';
      toast('等待登录超时，可稍后手动识别昵称', 'warn', 6000);
    }
  }, 3000);
}

function pollQrBridgeStatus(label) {
  if (loginPollTimer) clearInterval(loginPollTimer);
  let ticks = 0;
  const msg = document.getElementById('newAcctMsg');
  loginPollTimer = setInterval(async () => {
    ticks++;
    try {
      const d = await getJSON('/api/accounts/qr-status?label=' + encodeURIComponent(label));
      if (d.status === 'capturing') {
        if (msg) msg.textContent = '已登录「' + (d.nickname || label) + '」，正在同步会话信息…';
        return;
      }
      if (d.status === 'done') {
        clearInterval(loginPollTimer);
        loginPollTimer = null;
        const display = d.nickname || d.accountName || label;
        if (msg) msg.textContent = '登录成功：' + display + '（已保存纯 API 会话）';
        toast('扫码成功：' + display, 'ok', 7000);
        await Promise.all([loadAccounts(), loadHome()]);
        return;
      }
      if (d.status === 'closed') {
        clearInterval(loginPollTimer);
        loginPollTimer = null;
        if (msg) msg.textContent = '扫码窗口已关闭；如需继续可再次点击「扫码添加账户」或使用纯 API 识别昵称';
        return;
      }
    } catch (e) { /* ignore */ }
    if (ticks >= 180) {
      clearInterval(loginPollTimer);
      loginPollTimer = null;
      if (msg) msg.textContent = '等待扫码超时，可重新打开扫码或手动识别昵称';
      toast('等待登录超时', 'warn', 6000);
    }
  }, 1500);
}

async function qrAddAccount() {
  const msg = document.getElementById('newAcctMsg');
  const name = document.getElementById('newAcctName').value.trim();
  const friend = document.getElementById('newAcctFriend').value.trim();
  const port = Number(document.getElementById('newAcctPort').value) || undefined;
  if (state.accounts?.dockerLogin === true) {
    msg.textContent = '';
    await openLoginWorkspace({ name, friend, port });
    return;
  }
  msg.textContent = '正在创建账户并打开扫码窗口…';
  try {
    const r = await postJSON('/api/accounts/add-qr', { name, friend, port });
    if (!r.ok) throw new Error(r.error || '创建失败');
    await Promise.all([loadAccounts(), loadHome()]);
    if (r.mode === 'electron') {
      msg.textContent = '已在应用内打开抖音扫码窗口，请用手机抖音 App 扫码登录…';
      toast('请在应用内置窗口中扫码登录抖音', 'ok', 7000);
      pollQrBridgeStatus(r.account.label);
      return;
    }
    msg.textContent = '已创建「' + (r.account.name || r.account.label) + '」，当前处于独立网页模式，请导入或刷新纯 API 会话';
    pollAccountLogin(r.account.label);
  } catch (e) {
    msg.textContent = '扫码添加失败：' + e.message;
    toast('扫码添加失败：' + e.message, 'bad');
  }
}

async function switchAccount(label) {
  if (state.view === 'config' && !confirmLeaveDirtyConfig()) return;
  if (!window.confirm('把面板切换到账户「' + label + '」查看？其他账户会继续按各自排班发送。')) return;
  try {
    const r = await postJSON('/api/accounts/switch', { label });
    toast('已切换到 ' + r.active, 'ok');
    state.config = null; state.cfgLoaded = false;
    resetMutualView();
    await loadAccounts(); await loadHome();
  } catch (e) { toast('切换失败：' + e.message, 'bad'); }
}

/* ---------------- config ---------------- */
function localToday() {
  return new Date().toLocaleDateString('sv-SE');
}
function timeLabel(ms) {
  const n = Number(ms);
  return n > 0 ? new Date(n).toLocaleTimeString('zh-CN', { hour12: false }) : '-';
}
function hhmmMin(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
function spanDurationText(from, to) {
  const a = hhmmMin(from);
  const b = hhmmMin(to);
  if (a === null || b === null || b <= a) return '需晚于开始';
  const diff = b - a;
  if (diff >= 60 && diff % 60 === 0) return (diff / 60) + ' 小时';
  if (diff >= 60) return Math.floor(diff / 60) + 'h ' + (diff % 60) + 'm';
  return diff + ' 分钟';
}
function scheduleRow(p, idx = 0) {
  const point = p && typeof p === 'object' ? p : {};
  const mode = point.mode === 'random' ? 'random' : 'fixed';
  return '<div class="schedrow" data-mode="' + mode + '" data-spread="true">'
    + '<span class="sched-idx">' + String(idx + 1).padStart(2, '0') + '</span>'
    + '<div class="seg sched-mode-seg" role="group" aria-label="触发方式">'
    + '<button class="sched-mode-btn' + (mode === 'fixed' ? ' on' : '') + '" type="button" data-sched-mode="fixed">固定时刻</button>'
    + '<button class="sched-mode-btn' + (mode === 'random' ? ' on' : '') + '" type="button" data-sched-mode="random">随机时段</button>'
    + '</div>'
    + '<select data-sk="mode" hidden>'
    + '<option value="fixed"' + (mode === 'fixed' ? ' selected' : '') + '>固定时间</option>'
    + '<option value="random"' + (mode === 'random' ? ' selected' : '') + '>时间范围</option>'
    + '</select>'
    + '<span class="sched-time">'
    + '<input class="single" type="time" data-sk="time" value="' + esc(point.time || '09:00') + '">'
    + '<span class="range">'
    + '<input type="time" data-sk="from" value="' + esc(point.from || '12:00') + '">'
    + '<span class="muted">至</span>'
    + '<input type="time" data-sk="to" value="' + esc(point.to || '14:00') + '">'
    + '<span class="sched-span-badge">' + esc(spanDurationText(point.from || '12:00', point.to || '14:00')) + '</span>'
    + '</span>'
    + '</span>'
    + '<div class="sched-stepper">'
    + '<button class="sched-step-btn" type="button" data-sched-step="-1" aria-label="减少每人条数">−</button>'
    + '<input type="number" min="1" max="50" data-sk="count" value="' + esc(point.count ?? 3) + '" aria-label="每人发送条数">'
    + '<span class="sched-step-unit">条/人</span>'
    + '<button class="sched-step-btn" type="button" data-sched-step="1" aria-label="增加每人条数">+</button>'
    + '</div>'
    + '<button class="sched-del" data-delpoint type="button" aria-label="删除该排班" title="删除该排班">删除</button>'
    + '</div>';
}
function renderSchedule(points) {
  const list = Array.isArray(points) && points.length ? points : [{ mode: 'fixed', time: '09:00', count: 3 }];
  $('#schedulePoints').innerHTML = list.map((p, i) => scheduleRow(p, i)).join('');
}
function scheduleRowMode(row) {
  return row && row.querySelector('[data-sk="mode"]') && row.querySelector('[data-sk="mode"]').value === 'random'
    ? 'random'
    : 'fixed';
}
function syncScheduleRow(row) {
  if (!row) return;
  const mode = scheduleRowMode(row);
  row.dataset.mode = mode;
  $$('[data-sched-mode]', row).forEach((b) => b.classList.toggle('on', b.dataset.schedMode === mode));
  const badge = row.querySelector('.sched-span-badge');
  if (badge && mode === 'random') {
    const from = row.querySelector('[data-sk="from"]') ? row.querySelector('[data-sk="from"]').value : '';
    const to = row.querySelector('[data-sk="to"]') ? row.querySelector('[data-sk="to"]').value : '';
    badge.textContent = spanDurationText(from, to);
  }
}
function syncFloorSwitchFromSelect() {
  const sel = $('#c_floor');
  const sw = $('#c_floor_switch');
  const st = $('#c_floor_state');
  const wrap = $('#c_fallback_wrap');
  const on = !sel || sel.value !== 'false';
  if (sw) {
    sw.classList.toggle('on', on);
    sw.setAttribute('aria-checked', String(on));
  }
  if (st) {
    st.textContent = on ? '开启' : '关闭';
    st.style.color = on ? 'var(--ok)' : 'var(--dim2)';
  }
  if (wrap) wrap.classList.toggle('is-off', !on);
  if ($('#c_fallback')) $('#c_fallback').disabled = !on;
}
function scheduleDraft() {
  const num = (sel, dflt) => {
    const el = $(sel);
    if (!el || el.value === '') return dflt;
    const n = Number(el.value);
    return Number.isFinite(n) ? n : dflt;
  };
  let points = $$('.schedrow').map((row) => {
    const mode = scheduleRowMode(row);
    const val = (sel) => (row.querySelector(sel) ? row.querySelector(sel).value : '');
    const count = Math.min(50, Math.max(1, Math.round(Number(val('[data-sk="count"]')) || 1)));
    return mode === 'random'
      ? { mode, from: val('[data-sk="from"]'), to: val('[data-sk="to"]'), count, spread: true }
      : { mode, time: val('[data-sk="time"]'), count };
  }).filter((p) => (p.mode === 'random' ? !!(p.from && p.to) : !!p.time));
  if (!points.length) points = [{ mode: 'fixed', time: '09:00', count: 3 }];
  return {
    points,
    minSec: Math.min(600, Math.max(1, Math.round(num('#c_min_sec', 10)))),
    maxSec: Math.min(600, Math.max(1, Math.round(num('#c_max_sec', 50)))),
    floor: !$('#c_floor') || $('#c_floor').value === 'true',
    fallbackSec: Math.min(600, Math.max(0, Math.round(num('#c_fallback', 15)))),
  };
}
function nextScheduleTime() {
  const used = new Set($$('.schedrow')
    .filter((r) => scheduleRowMode(r) === 'fixed')
    .map((r) => r.querySelector('[data-sk="time"]').value)
    .filter(Boolean));
  for (let h = 9; h <= 23; h++) {
    const t = String(h).padStart(2, '0') + ':00';
    if (!used.has(t)) return t;
  }
  return '09:00';
}
function nextScheduleRange() {
  const occupied = $$('.schedrow')
    .filter((r) => scheduleRowMode(r) === 'random')
    .map((r) => [hhmmMin(r.querySelector('[data-sk="from"]').value), hhmmMin(r.querySelector('[data-sk="to"]').value)])
    .filter(([a, b]) => a !== null && b !== null && b > a)
    .sort((x, y) => x[0] - y[0]);
  const overlaps = (a, b) => occupied.some(([oa, ob]) => a < ob && b > oa);
  const candidates = [['08:30', '10:30'], ['11:00', '13:00'], ['14:00', '16:30'], ['17:30', '19:30'], ['20:00', '22:30'], ['06:00', '08:00']];
  for (const [f, t] of candidates) {
    if (!overlaps(hhmmMin(f), hhmmMin(t))) return { from: f, to: t };
  }
  let cursor = 6 * 60;
  for (const [oa, ob] of occupied) {
    if (oa - cursor >= 60) {
      const a = Math.max(0, cursor + 5);
      const b = Math.min(oa - 5, a + 120);
      if (b - a >= 30) return { from: tpToHm(a), to: tpToHm(b) };
    }
    cursor = Math.max(cursor, ob);
  }
  const tailA = Math.min(23 * 60, cursor + 5);
  const tailB = Math.min(23 * 60 + 45, tailA + 120);
  if (tailB - tailA >= 20) return { from: tpToHm(tailA), to: tpToHm(tailB) };
  return { from: '12:00', to: '14:00' };
}
function scheduleConflict() {
  const rows = $$('.schedrow');
  const fixed = rows.filter((r) => scheduleRowMode(r) === 'fixed').map((r) => r.querySelector('[data-sk="time"]').value);
  const dupFixed = fixed.find((t, i) => t && fixed.indexOf(t) !== i);
  if (dupFixed) return '固定时间 ' + dupFixed + ' 重复了，请调整后再保存';
  const ranges = rows.filter((r) => scheduleRowMode(r) === 'random').map((r, i) => {
    const from = r.querySelector('[data-sk="from"]').value;
    const to = r.querySelector('[data-sk="to"]').value;
    const a = hhmmMin(from);
    const b = hhmmMin(to);
    return { from, to, a, b, idx: i, label: from + '–' + to };
  });
  const bad = ranges.find((r) => r.a === null || r.b === null || r.b <= r.a);
  if (bad) return '时间范围 ' + (bad.label || '') + ' 的结束时间要晚于开始时间';
  const tooShort = ranges.find((r) => (r.b - r.a) < 20);
  if (tooShort) return '随机区间 ' + tooShort.label + ' 时长至少需要 20 分钟';
  const sorted = [...ranges].sort((x, y) => x.a - y.a);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].a < sorted[i - 1].b) {
      return '区间 ' + sorted[i - 1].label + ' 与 ' + sorted[i].label + ' 重叠，请调整使区间互不重叠';
    }
  }
  return '';
}
function updateScheduleHint() {
  const rows = $$('.schedrow');
  rows.forEach((r, i) => {
    const idx = r.querySelector('.sched-idx');
    if (idx) idx.textContent = String(i + 1).padStart(2, '0');
    syncScheduleRow(r);
  });
  const conflict = scheduleConflict();
  const conflictBox = $('#schedConflictNote');
  if (conflictBox) {
    conflictBox.hidden = !conflict;
    conflictBox.textContent = conflict;
  }
  const fixedSeen = new Set();
  const validRanges = [];
  rows.forEach((r) => {
    if (scheduleRowMode(r) !== 'random') return;
    const a = hhmmMin(r.querySelector('[data-sk="from"]').value);
    const b = hhmmMin(r.querySelector('[data-sk="to"]').value);
    if (a !== null && b !== null && b > a) validRanges.push({ r, a, b });
  });
  const overlapRows = new Set();
  validRanges.sort((x, y) => x.a - y.a);
  for (let i = 1; i < validRanges.length; i += 1) {
    if (validRanges[i].a < validRanges[i - 1].b) {
      overlapRows.add(validRanges[i - 1].r);
      overlapRows.add(validRanges[i].r);
    }
  }
  const rowErrors = rows.map((r) => {
    const mode = scheduleRowMode(r);
    if (mode === 'fixed') {
      const t = r.querySelector('[data-sk="time"]').value;
      const bad = !t || fixedSeen.has(t);
      if (t) fixedSeen.add(t);
      r.classList.toggle('is-invalid', bad);
      return bad;
    }
    const from = r.querySelector('[data-sk="from"]').value;
    const to = r.querySelector('[data-sk="to"]').value;
    const a = hhmmMin(from);
    const b = hhmmMin(to);
    const bad = a === null || b === null || (b - a) < 20 || overlapRows.has(r);
    r.classList.toggle('is-invalid', bad);
    return bad;
  });

  const plan = scheduleDraft();
  syncFloorSwitchFromSelect();
  const minRaw = $('#c_min_sec') ? Number($('#c_min_sec').value) : plan.minSec;
  const maxRaw = $('#c_max_sec') ? Number($('#c_max_sec').value) : plan.maxSec;
  const minVal = Math.min(plan.minSec, plan.maxSec);
  const maxVal = Math.max(plan.minSec, plan.maxSec);
  const avg = Math.round((minVal + maxVal) / 2);
  const per = Math.max(1, Math.round(plan.floor ? Math.max(avg, plan.fallbackSec) : avg));
  const totalCount = plan.points.reduce((sum, p) => sum + p.count, 0);

  if ($('#rhythmSummary')) {
    if (Number.isFinite(minRaw) && Number.isFinite(maxRaw) && minRaw > maxRaw) {
      $('#rhythmSummary').innerHTML = '<span class="bad">下限大于上限，保存时会自动按 ' + minVal + '–' + maxVal + ' 秒处理</span>';
    } else {
      $('#rhythmSummary').textContent = '每条随机等待 ' + minVal + '–' + maxVal + ' 秒（均值约 ' + avg + ' 秒）' + (plan.floor ? ' · 且不短于上条视频' : '');
    }
  }
  $$('#rhythmPresets [data-rhythm]').forEach((b) => {
    const [a, c] = String(b.dataset.rhythm || '').split(',').map(Number);
    b.classList.toggle('active', a === minRaw && c === maxRaw);
  });
  const activeFriendsCount = Array.isArray(state.data && state.data.friends)
    ? state.data.friends.length
    : ((state.config && state.config.friendCount) || 1);
  const effectiveFriends = Math.max(1, activeFriendsCount);
  const grandTotal = totalCount * effectiveFriends;
  if ($('#planModePill')) {
    $('#planModePill').textContent = activeFriendsCount > 1
      ? `${plan.points.length} 段 · 每人 ${totalCount} 条/天（${activeFriendsCount} 位好友共 ${grandTotal} 条）`
      : `${plan.points.length} 段 · ${totalCount} 条/天`;
    $('#planModePill').className = 'pill ' + (conflict ? 'bad' : 'blue');
  }

  const hint = $('#scheduleHint');
  if (hint) {
    const snap = state.config && state.config.scheduleState;
    let progress = '';
    if (snap && snap.day === localToday() && Array.isArray(snap.points)) {
      const sent = snap.points.reduce((n, p) => n + (Number(p.sent) || 0), 0);
      const total = snap.points.reduce((n, p) => n + (Number(p.count) || 0), 0);
      const settled = snap.points.filter((p) => p.status === 'skipped' || p.status === 'aborted').length;
      const active = snap.points[snap.active];
      if (snap.status === 'done') {
        progress = ' · 今日已完成 ' + sent + '/' + total + (settled ? '（' + settled + ' 个触发点跳过/中止）' : '');
      } else if (active) {
        const label = active.status === 'running' && Number(active.nextAt) > 0
          ? '下一次 ' + timeLabel(active.nextAt)
          : '下一个 ' + (active.mode === 'random' ? (active.from + '–' + active.to) : active.time);
        progress = ' · 今日已发 ' + sent + '/' + total + ' · ' + label;
      }
    } else {
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const upcoming = plan.points.find((p) => (hhmmMin(p.mode === 'random' ? p.from : p.time) ?? 9999) >= nowMin);
      progress = upcoming
        ? ' · 下个触发：' + (upcoming.mode === 'random' ? (upcoming.from + '–' + upcoming.to) : upcoming.time)
        : ' · 今日剩余点位已过';
    }
    const weekendOn = $('#c_weekend_switch') ? $('#c_weekend_switch').classList.contains('on') : true;
    const weekendNow = weekendOn && [0, 6].includes(new Date().getDay());
    hint.textContent = '约 ' + per + ' 秒/条' + (weekendNow ? ' · 今日周末：已切换随机集中时段' : progress);
  }
  if ($('#cfgHeroTotal')) $('#cfgHeroTotal').textContent = grandTotal;
}
function selectedPoolMap() {
  const map = {};
  $$('[data-pool]').forEach((c) => { map[c.dataset.pool] = c.checked; });
  return map;
}
function poolKeywordLabel(name, keyword) {
  const kw = String(keyword || '').trim();
  if (!kw || kw === name) return '';
  if (kw === '@acg') return '精选频道';
  return '搜 ' + kw;
}
function poolHierarchy(pools) {
  const list = Array.isArray(pools) ? pools : [];
  const byId = new Map(list.map((p) => [String(p.id), p]));
  const childrenByParent = new Map();
  const roots = [];
  for (const p of list) {
    if (p.parent_id != null && byId.has(String(p.parent_id))) {
      const pid = String(p.parent_id);
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(p);
    } else {
      roots.push(p);
    }
  }
  return { roots, childrenByParent };
}
function updatePoolCount() {
  const all = $$('[data-pool]');
  const checked = all.filter((c) => c.checked);
  const total = all.length;
  const sel = checked.length;
  const unsel = Math.max(0, total - sel);
  if ($('#poolCount')) {
    $('#poolCount').textContent = sel ? ('已选 ' + sel + ' / ' + total) : ('未选 (0 / ' + total + ')');
    $('#poolCount').className = 'pill ' + (sel ? 'blue' : 'warn');
  }
  if ($('#poolModalCount')) {
    $('#poolModalCount').textContent = '已选 ' + sel + ' / ' + total;
    $('#poolModalCount').className = 'pill ' + (sel ? 'blue' : 'warn');
  }
  if ($('#poolTabAll')) $('#poolTabAll').textContent = String(total);
  if ($('#poolTabSel')) $('#poolTabSel').textContent = String(sel);
  if ($('#poolTabUnsel')) $('#poolTabUnsel').textContent = String(unsel);
  if ($('#poolHint')) $('#poolHint').textContent = '已选 ' + sel + ' / ' + total + ' 个分类 · 勾选后点「保存设置」生效';
  const summary = $('#poolSummary');
  if (summary) {
    const map = selectedPoolMap();
    const { roots, childrenByParent } = poolHierarchy(state.pools);
    const items = [];
    for (const p of roots) {
      const children = childrenByParent.get(String(p.id)) || [];
      if (children.length) {
        const groupTotal = 1 + children.length;
        const onCount = (map[p.name] ? 1 : 0) + children.filter((c) => map[c.name]).length;
        if (onCount > 0) items.push({ name: p.name, count: onCount, total: groupTotal, full: onCount === groupTotal, single: false });
      } else if (map[p.name]) {
        items.push({ name: p.name, count: 1, total: 1, full: true, single: true });
      }
    }
    if (!items.length) {
      summary.innerHTML = '<span class="pool-summary-empty">尚未启用任何视频分类 · 点击这里挑选分类</span>';
    } else {
      const visibleItems = items.slice(0, 14);
      const rest = items.length - visibleItems.length;
      summary.innerHTML = visibleItems.map((it) => (
        '<span class="pool-sum-chip' + (it.full ? ' is-full' : '') + '"><b>' + esc(it.name) + '</b>'
        + (it.single ? '' : '<span>' + (it.full ? ('全 ' + it.total + ' 项') : (it.count + '/' + it.total)) + '</span>')
        + '</span>'
      )).join('') + (rest > 0 ? '<span class="pool-sum-chip is-more">+' + rest + ' 个分组</span>' : '');
    }
  }
}
function poolBulkTargets() {
  const query = ($('#poolSearch') ? $('#poolSearch').value : '').trim();
  const filter = state.poolFilter || 'all';
  if (!query && filter === 'all') return $$('#poolList [data-pool]');
  const targets = [];
  $$('#poolList .pool-tile:not([hidden]) [data-pool]').forEach((c) => targets.push(c));
  $$('#poolList .pool-group-card:not([hidden])').forEach((card) => {
    const parentInp = card.querySelector('.pool-parent-toggle [data-pool]');
    const qLower = query.toLowerCase();
    const parentName = String(card.dataset.poolName || '').toLowerCase();
    const parentKw = String(card.dataset.poolKw || '').toLowerCase();
    const parentMatchesQ = !qLower || parentName.includes(qLower) || parentKw.includes(qLower);
    if (parentInp && parentMatchesQ && (filter === 'all' || (filter === 'selected' ? parentInp.checked : !parentInp.checked))) {
      targets.push(parentInp);
    }
    $$('.pool-child:not([hidden]) [data-pool]', card).forEach((c) => targets.push(c));
  });
  return targets;
}
function updatePoolBulkButtons() {
  const allBtn = $('#poolAll');
  const noneBtn = $('#poolNone');
  if (!allBtn || !noneBtn) return;
  const targets = poolBulkTargets();
  allBtn.disabled = !targets.length || targets.every((c) => c.checked);
  noneBtn.disabled = !targets.length || targets.every((c) => !c.checked);
}
function syncPoolItemVisuals() {
  $$('#poolList .pool-tile').forEach((tile) => {
    const inp = tile.querySelector('[data-pool]');
    tile.classList.toggle('is-checked', !!(inp && inp.checked));
  });
  $$('#poolList .pool-child').forEach((chip) => {
    const inp = chip.querySelector('[data-pool]');
    chip.classList.toggle('is-checked', !!(inp && inp.checked));
  });
  $$('#poolList .pool-group-card').forEach((card) => {
    const parentToggle = card.querySelector('.pool-parent-toggle');
    const parentInput = parentToggle ? parentToggle.querySelector('[data-pool]') : null;
    const childInputs = $$('.pool-child [data-pool]', card);
    const checkedChildren = childInputs.filter((c) => c.checked).length;
    let tri = 'none';
    if (parentInput) {
      if (childInputs.length > 0) {
        if (checkedChildren === childInputs.length && parentInput.checked) tri = 'all';
        else if (checkedChildren === 0 && !parentInput.checked) tri = 'none';
        else tri = 'part';
      } else {
        tri = parentInput.checked ? 'all' : 'none';
      }
      parentInput.indeterminate = tri === 'part';
      parentInput.dataset.tri = tri;
    }
    if (parentToggle) {
      parentToggle.classList.toggle('is-checked', tri === 'all');
      parentToggle.classList.toggle('is-partial', tri === 'part');
    }
    const inputs = $$('[data-pool]', card);
    const onCount = inputs.filter((c) => c.checked).length;
    const totalCount = inputs.length;
    const stat = card.querySelector('.pool-group-stat');
    if (stat) {
      stat.textContent = onCount + ' / ' + totalCount;
      stat.classList.toggle('is-all', tri === 'all');
      stat.classList.toggle('is-part', tri === 'part');
    }
  });
  updatePoolBulkButtons();
}
function updatePoolExpandAllBtn() {
  const btn = $('#poolExpandAll');
  if (!btn) return;
  const groups = $$('#poolList .pool-group-card:not([hidden])');
  const query = ($('#poolSearch') ? $('#poolSearch').value : '').trim();
  if (!groups.length || query) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  const anyOpen = groups.some((g) => !g.classList.contains('is-collapsed'));
  btn.textContent = anyOpen ? '收起分组' : '展开分组';
}
function applyPoolFilters() {
  const searchInput = $('#poolSearch');
  const query = (searchInput ? searchInput.value : '').trim().toLowerCase();
  const filter = state.poolFilter || 'all';
  const filtered = Boolean(query || filter !== 'all');
  if ($('#poolSearchClear')) $('#poolSearchClear').hidden = !query;
  $$('#poolFilterSeg [data-pool-filter]').forEach((b) => {
    const on = b.dataset.poolFilter === filter;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  const matchesQuery = (el) => {
    if (!query) return true;
    const name = String(el.dataset.poolName || '').toLowerCase();
    const kw = String(el.dataset.poolKw || '').toLowerCase();
    return name.includes(query) || kw.includes(query);
  };
  const matchesTab = (checked) => filter === 'all' || (filter === 'selected' ? checked : !checked);
  let visibleGroups = 0;
  $$('#poolList .pool-group-card').forEach((card) => {
    const groupName = card.dataset.groupName || '';
    const parentToggle = card.querySelector('.pool-parent-toggle');
    const parentInput = parentToggle ? parentToggle.querySelector('[data-pool]') : null;
    const parentMatchesQ = matchesQuery(card);
    const parentMatchesTab = matchesTab(!!(parentInput && parentInput.checked));
    let anyChildVisible = false;
    $$('.pool-child', card).forEach((childEl) => {
      const inp = childEl.querySelector('[data-pool]');
      const qOk = !query || parentMatchesQ || matchesQuery(childEl);
      const tOk = matchesTab(!!(inp && inp.checked));
      const showChild = qOk && tOk;
      childEl.hidden = !showChild;
      if (showChild) anyChildVisible = true;
    });
    const showGroup = (parentMatchesQ && parentMatchesTab) || anyChildVisible;
    card.hidden = !showGroup;
    if (showGroup) visibleGroups++;
    const expanded = query ? anyChildVisible : state.poolOpen.has(groupName);
    card.classList.toggle('is-collapsed', !expanded);
    const childrenWrap = card.querySelector('.pool-children');
    if (childrenWrap) childrenWrap.hidden = !expanded;
    const expBtn = card.querySelector('[data-pool-expand]');
    if (expBtn) expBtn.setAttribute('aria-expanded', String(expanded));
  });
  const groupSec = $('#poolGroupSection');
  if (groupSec) groupSec.hidden = visibleGroups === 0;
  let visibleTiles = 0;
  $$('#poolList .pool-tile').forEach((tile) => {
    const inp = tile.querySelector('[data-pool]');
    const showTile = matchesQuery(tile) && matchesTab(!!(inp && inp.checked));
    tile.hidden = !showTile;
    if (showTile) visibleTiles++;
  });
  const baseSec = $('#poolBaseSection');
  if (baseSec) baseSec.hidden = visibleTiles === 0;
  const empty = $('#poolEmptyState');
  if (empty) empty.hidden = (visibleGroups + visibleTiles) > 0;
  if ($('#poolAll')) $('#poolAll').textContent = filtered ? '全选当前' : '全选';
  if ($('#poolNone')) $('#poolNone').textContent = filtered ? '取消当前' : '取消全选';
  updatePoolBulkButtons();
  updatePoolExpandAllBtn();
}
function setPoolFilter(next) {
  state.poolFilter = ['all', 'selected', 'unselected'].includes(next) ? next : 'all';
  if (state.poolFilter !== 'all') {
    $$('#poolList .pool-group-card').forEach((card) => {
      const groupName = card.dataset.groupName;
      if (!groupName) return;
      const anyMatch = $$('.pool-child [data-pool]', card).some((inp) => (state.poolFilter === 'selected' ? inp.checked : !inp.checked));
      if (anyMatch) state.poolOpen.add(groupName);
    });
  }
  applyPoolFilters();
}
function setPoolFeedback(text = '', tone = 'info', withAiConfig = false) {
  const box = $('#poolFeedback');
  if (!box) return;
  if (!text) {
    box.hidden = true;
    box.innerHTML = '';
    box.className = 'pool-feedback';
    return;
  }
  box.hidden = false;
  box.className = 'pool-feedback ' + (tone === 'ok' || tone === 'bad' ? tone : '');
  box.innerHTML = '<span>' + esc(text)
    + (withAiConfig ? ' <button class="pool-ai-link" type="button" data-pool-open-ai="1">前往「03 AI」配置 ↗</button>' : '')
    + '</span><button class="pool-feedback-close" type="button" aria-label="关闭提示">×</button>';
}
function updatePoolAiStatus() {
  const el = $('#poolAiStatus');
  if (!el) return;
  const ai = state.ai;
  if (!ai || !ai.config) { el.innerHTML = ''; return; }
  if (ai.config.enabled && ai.config.hasApiKey) {
    el.innerHTML = '<span>就绪 · ' + esc(ai.config.model || 'AI') + '</span>';
  } else {
    el.innerHTML = '<button class="pool-ai-link" type="button" data-pool-open-ai="1">AI 未配置 · 去开启 ↗</button>';
  }
}
function openAiSettingsFromPool() {
  togglePoolPanel(false);
  activateConfigTab('ai', { scroll: true });
  setTimeout(() => {
    const det = document.querySelector('#sec-ai details');
    if (det) det.open = true;
  }, 60);
}
function poolEnabledMap(pools, selection = null) {
  const prev = selection || ($$('[data-pool]').length ? selectedPoolMap() : null);
  const map = {};
  (pools || []).forEach((p) => { map[p.name] = prev && Object.prototype.hasOwnProperty.call(prev, p.name) ? !!prev[p.name] : !!p.enabled; });
  return map;
}
function renderPoolDropdown(selection = null) {
  const list = $('#poolList');
  if (!list) return;
  const pools = Array.isArray(state.pools) ? state.pools : [];
  if (!(state.poolOpen instanceof Set)) state.poolOpen = new Set();
  const enabled = poolEnabledMap(pools, selection);
  const batch = !!state.poolBatch;
  const pickHtml = (name) => (batch
    ? '<label class="pool-pick" title="选择以批量删除"><input type="checkbox" data-pool-pick="' + esc(name) + '"' + (state.poolPick.has(name) ? ' checked' : '') + '></label>'
    : '');
  const { roots, childrenByParent } = poolHierarchy(pools);
  const groupedRoots = [];
  const baseRoots = [];
  for (const p of roots) {
    const children = childrenByParent.get(String(p.id)) || [];
    if (children.length) groupedRoots.push({ parent: p, children });
    else baseRoots.push(p);
  }
  const chevronSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';
  let html = '';
  if (groupedRoots.length) {
    const totalGroupItems = groupedRoots.reduce((sum, g) => sum + 1 + g.children.length, 0);
    html += '<section class="pool-section" id="poolGroupSection">'
      + '<div class="pool-section-head"><span class="pool-section-title">专题分组</span>'
      + '<span class="pool-section-meta">' + groupedRoots.length + ' 个分组 · 共 ' + totalGroupItems + ' 项 · 支持整组勾选</span></div>'
      + '<div class="pool-groups">';
    for (const { parent: p, children } of groupedRoots) {
      const open = state.poolOpen.has(p.name);
      const kwTag = poolKeywordLabel(p.name, p.keyword);
      html += '<div class="pool-group-card' + (open ? '' : ' is-collapsed') + '" data-group-name="' + esc(p.name) + '" data-pool-name="' + esc(p.name) + '" data-pool-kw="' + esc(p.keyword || '') + '">'
        + '<div class="pool-group-head">'
        + '<div class="pool-group-left">'
        + '<button class="pool-expand" type="button" data-pool-expand="' + esc(p.name) + '" aria-expanded="' + String(open) + '" title="展开或收起子类">' + chevronSvg + '</button>'
        + '<label class="pool-parent-toggle" title="' + esc(p.keyword ? '主分类搜索词：' + p.keyword : p.name) + '">'
        + '<input type="checkbox" data-pool="' + esc(p.name) + '"' + (enabled[p.name] ? ' checked' : '') + '>'
        + '<span class="pool-parent-name">' + esc(p.name) + '</span>'
        + (kwTag ? '<span class="pool-kw-tag">' + esc(kwTag) + '</span>' : '')
        + '</label>'
        + '<span class="pool-group-stat">0 / 0</span>'
        + '</div>'
        + '<div class="pool-group-actions">'
        + '<button class="btn ghost sm pool-group-bulk" type="button" data-pool-add-child="' + esc(p.name) + '" title="在该分组下手动添加子分类">+ 子类</button>'
        + '<button class="pool-ai-btn" type="button" data-pool-ai="' + esc(p.name) + '" title="让 AI 扩展「' + esc(p.name) + '」的子分类" aria-label="AI 扩展 ' + esc(p.name) + '"><span aria-hidden="true">✨</span><span class="pool-ai-label">AI 扩展</span></button>'
        + pickHtml(p.name)
        + '<button class="pool-del-btn" type="button" data-pool-del="' + esc(p.name) + '" title="删除分类「' + esc(p.name) + '」" aria-label="删除分类 ' + esc(p.name) + '">×</button>'
        + '</div></div>'
        + '<div class="pool-children"' + (open ? '' : ' hidden') + '>'
        + children.map((c) => (
          '<div class="pool-child pool-child-wrap" data-pool-name="' + esc(c.name) + '" data-pool-kw="' + esc(c.keyword || '') + '">'
          + '<label class="pool-child-main" title="' + esc(c.keyword && c.keyword !== c.name ? ('搜索词：' + c.keyword) : c.name) + '">'
          + '<input type="checkbox" data-pool="' + esc(c.name) + '"' + (enabled[c.name] ? ' checked' : '') + '>'
          + '<span class="pool-item-name">' + esc(c.name) + '</span>'
          + '</label>'
          + pickHtml(c.name)
          + '<button class="pool-del-btn" type="button" data-pool-del="' + esc(c.name) + '" title="删除子分类「' + esc(c.name) + '」" aria-label="删除子分类 ' + esc(c.name) + '">×</button>'
          + '</div>'
        )).join('')
        + '</div></div>';
    }
    html += '</div></section>';
  }
  const parentSel = $('#poolNewParent');
  if (parentSel) {
    const prevVal = parentSel.value;
    parentSel.innerHTML = '<option value="">作为大分类（顶级）</option>'
      + roots.map((r) => '<option value="' + esc(r.name) + '">添加到「' + esc(r.name) + '」下</option>').join('');
    if (prevVal && roots.some((r) => r.name === prevVal)) parentSel.value = prevVal;
  }
  if (baseRoots.length) {
    html += '<section class="pool-section" id="poolBaseSection">'
      + '<div class="pool-section-head"><span class="pool-section-title">基础分类</span>'
      + '<span class="pool-section-meta">' + baseRoots.length + ' 项 · 点右侧 ✨ 可让 AI 细分子分类</span></div>'
      + '<div class="pool-tiles">';
    for (const p of baseRoots) {
      const kwTag = poolKeywordLabel(p.name, p.keyword);
      html += '<div class="pool-tile" data-pool-name="' + esc(p.name) + '" data-pool-kw="' + esc(p.keyword || '') + '">'
        + '<label class="pool-tile-main" title="' + esc(p.keyword && p.keyword !== p.name ? ('搜索词：' + p.keyword) : p.name) + '">'
        + '<input type="checkbox" data-pool="' + esc(p.name) + '"' + (enabled[p.name] ? ' checked' : '') + '>'
        + '<span class="pool-tile-text"><span class="pool-item-name">' + esc(p.name) + '</span>'
        + (kwTag ? '<span class="pool-kw-inline">' + esc(kwTag) + '</span>' : '')
        + '</span></label>'
        + pickHtml(p.name)
        + '<button class="pool-tile-ai" type="button" data-pool-ai="' + esc(p.name) + '" title="让 AI 扩展「' + esc(p.name) + '」的子分类" aria-label="AI 扩展 ' + esc(p.name) + '">✨</button>'
        + '<button class="pool-del-btn" type="button" data-pool-del="' + esc(p.name) + '" title="删除分类「' + esc(p.name) + '」" aria-label="删除分类 ' + esc(p.name) + '">×</button>'
        + '</div>';
    }
    html += '</div></section>';
  }
  html += '<div class="pool-empty" id="poolEmptyState" hidden>'
    + '<span>没有找到符合当前条件的分类</span>'
    + '<button class="btn soft sm" id="poolResetFilter" type="button">查看全部分类</button>'
    + '</div>';
  list.innerHTML = html;
  syncPoolItemVisuals();
  applyPoolFilters();
  updatePoolCount();
  syncPoolBatchBar();
}
async function loadPools({ preserveSelection = false } = {}) {
  try {
    const d = await getJSON('/api/pools');
    state.pools = Array.isArray(d.pools) ? d.pools : [];
  } catch (e) {
    state.pools = Object.keys((state.config && state.config.pools) || {}).map((name, idx) => ({ id: idx + 1, name, keyword: name, enabled: !!(state.config.pools[name]) }));
  }
  if (!(state.poolOpen instanceof Set)) state.poolOpen = new Set();
  if (state.poolPick instanceof Set) {
    const names = new Set(state.pools.map((p) => p.name));
    for (const n of [...state.poolPick]) if (!names.has(n)) state.poolPick.delete(n);
  }
  for (const p of state.pools) {
    if (p.parent_id != null && p.enabled) {
      const parent = state.pools.find((x) => String(x.id) === String(p.parent_id));
      if (parent) state.poolOpen.add(parent.name);
    }
  }
  const initialMap = preserveSelection ? null : Object.fromEntries(state.pools.map((p) => [p.name, !!p.enabled]));
  renderPoolDropdown(initialMap);
}
function togglePoolPanel(open) {
  const panel = $('#poolPanel');
  const trigger = $('#poolTrigger');
  const backdrop = $('#poolBackdrop');
  if (!panel || !trigger) return;
  const next = open == null ? panel.hidden : !!open;
  panel.hidden = !next;
  if (backdrop) backdrop.hidden = !next;
  document.body.classList.toggle('pool-open', next);
  document.body.style.overflow = next ? 'hidden' : '';
  trigger.setAttribute('aria-expanded', String(next));
  if (next) {
    setPoolFeedback('');
    updatePoolAiStatus();
    if ($('#poolAddBar')) $('#poolAddBar').hidden = true;
    if ($('#poolSearch') && $('#poolSearch').value) $('#poolSearch').value = '';
    state.poolFilter = 'all';
    applyPoolFilters();
    updatePoolCount();
    setTimeout(() => { const input = $('#poolSearch'); if (input) input.focus(); }, 30);
  } else {
    if (state.poolBatch) setPoolBatch(false);
    if (panel.contains(document.activeElement)) trigger.focus();
  }
}
async function createTopPool() {
  const nameEl = $('#poolNewName');
  const kwEl = $('#poolNewKeyword');
  const parentEl = $('#poolNewParent');
  const btn = $('#poolAddSubmit');
  const name = nameEl ? nameEl.value.trim() : '';
  const keyword = kwEl ? kwEl.value.trim() : '';
  const parentName = parentEl ? parentEl.value.trim() : '';
  if (!name) { setPoolFeedback('请输入分类名称', 'bad'); if (nameEl) nameEl.focus(); return; }
  const before = selectedPoolMap();
  if (btn) btn.disabled = true;
  try {
    const account = (state.config && state.config.account) || (state.accounts && state.accounts.active) || undefined;
    const d = await postJSON('/api/pools', { name, keyword, parentName: parentName || undefined, account });
    state.pools = Array.isArray(d.pools) ? d.pools : state.pools;
    const createdName = (d.pool && d.pool.name) || name;
    const merged = { ...before, [createdName]: true };
    if (parentName) {
      merged[parentName] = true;
      state.poolOpen.add(parentName);
    }
    if (nameEl) nameEl.value = '';
    if (kwEl) kwEl.value = '';
    if (parentEl) parentEl.value = '';
    if ($('#poolAddBar')) $('#poolAddBar').hidden = true;
    if ($('#poolSearch')) $('#poolSearch').value = '';
    state.poolFilter = 'all';
    renderPoolDropdown(merged);
    const kindLabel = parentName ? ('子分类「' + createdName + '」（归属 ' + parentName + '）') : ('大分类「' + createdName + '」');
    setPoolFeedback('已新增' + kindLabel + '并勾选（搜索词：' + ((d.pool && d.pool.keyword) || createdName) + '）', 'ok');
    toast('已新增' + kindLabel, 'ok');
    setTimeout(() => {
      const selector = parentName ? '#poolGroupSection [data-pool-name="' + createdName + '"]' : '#poolBaseSection .pool-tile';
      const tile = $$(selector).find((el) => el.dataset.poolName === createdName);
      if (tile) {
        tile.classList.add('is-just-added');
        setTimeout(() => tile.classList.remove('is-just-added'), 1600);
        tile.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 20);
  } catch (e) {
    setPoolFeedback('添加失败：' + (e.message || '未知错误'), 'bad');
    toast('添加失败：' + (e.message || '未知错误'), 'bad');
  } finally {
    if (btn) btn.disabled = false;
  }
}
function poolChildCount(name) {
  const pools = state.pools || [];
  const pool = pools.find((p) => p.name === name);
  if (!pool) return { pool: null, childCount: 0 };
  return { pool, childCount: pools.filter((p) => String(p.parent_id) === String(pool.id)).length };
}

// Remove one or more pools (parents cascade to their children server-side). Subcategories are
// deleted without a confirmation dialog; only a batch that includes a parent asks once.
async function removePools(names) {
  const before = selectedPoolMap();
  const account = (state.config && state.config.account) || (state.accounts && state.accounts.active) || undefined;
  try {
    const d = await postJSON('/api/pools', { names, account }, 'DELETE');
    state.pools = Array.isArray(d.pools) ? d.pools : state.pools;
    const removed = new Set([...(d.deletedNames || d.names || []), ...(d.children || [])]);
    if (state.config && state.config.pools) {
      for (const n of removed) delete state.config.pools[n];
    }
    for (const n of removed) {
      delete before[n];
      state.poolPick.delete(n);
    }
    renderPoolDropdown(before);
    const text = removed.size === 1 ? ('已删除「' + [...removed][0] + '」') : ('已删除 ' + removed.size + ' 个分类');
    setPoolFeedback(text, 'ok');
    toast(text, 'ok');
    return true;
  } catch (e) {
    const msg = '删除失败：' + (e.message || '未知错误');
    setPoolFeedback(msg, 'bad');
    toast(msg, 'bad');
    return false;
  }
}

async function deleteCustomPool(name) {
  const pools = state.pools || [];
  const { pool, childCount } = poolChildCount(name);
  if (!pool) return;
  if (pools.length - (1 + childCount) < 1) {
    toast('至少保留一个视频分类，无法全部删除', 'warn');
    return;
  }
  if (childCount) {
    const ok = window.confirm('删除分类「' + name + '」将同时删除其下属 ' + childCount + ' 个子分类，确定继续？');
    if (!ok) return;
  }
  await removePools([name]);
}

function setPoolBatch(on) {
  state.poolBatch = !!on;
  if (!on) state.poolPick.clear();
  renderPoolDropdown(selectedPoolMap());
  syncPoolBatchBar();
}

function syncPoolBatchBar() {
  const bar = $('#poolBatchBar');
  if (bar) bar.hidden = !state.poolBatch;
  const toggle = $('#poolBatchToggle');
  if (toggle) {
    toggle.textContent = state.poolBatch ? '退出批量' : '批量删除';
    toggle.classList.toggle('is-active', !!state.poolBatch);
  }
  const count = $('#poolBatchCount');
  if (count) count.textContent = state.poolPick.size ? ('已选 ' + state.poolPick.size + ' 项') : '勾选要删除的分类';
  const del = $('#poolBatchDelete');
  if (del) del.disabled = !state.poolPick.size;
}

async function deleteSelectedPools() {
  const names = [...state.poolPick];
  if (!names.length) return;
  const parents = names.filter((n) => poolChildCount(n).childCount > 0);
  if (parents.length) {
    const shown = parents.slice(0, 3).join('、') + (parents.length > 3 ? ' 等' : '');
    if (!window.confirm('选中的分组「' + shown + '」会连同子分类一起删除，确定继续？')) return;
  }
  const ok = await removePools(names);
  if (ok) setPoolBatch(false);
}
function poolAiOffsetLabel(val) {
  const n = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
  if (n <= 30) return '精准 ' + n + '%';
  if (n <= 70) return '均衡 ' + n + '%';
  return '发散 ' + n + '%';
}
function readPoolAiOffset() {
  const el = $('#poolAiOffset');
  if (el) return Math.max(0, Math.min(100, Math.round(Number(el.value) || 0)));
  try {
    const saved = Number(localStorage.getItem('dyf_pool_ai_offset'));
    if (Number.isFinite(saved)) return Math.max(0, Math.min(100, Math.round(saved)));
  } catch (e) {}
  return 50;
}
function syncPoolAiOffsetUI(val) {
  const n = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
  if ($('#poolAiOffset')) $('#poolAiOffset').value = String(n);
  if ($('#poolAiOffsetVal')) $('#poolAiOffsetVal').textContent = poolAiOffsetLabel(n);
}
async function generalizePool(parent) {
  const btn = $$('[data-pool-ai]').find((b) => b.dataset.poolAi === parent);
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = btn.classList.contains('pool-ai-btn')
      ? '<span class="pool-spin" aria-hidden="true"></span><span>生成中…</span>'
      : '<span class="pool-spin" aria-hidden="true"></span>';
  }
  const before = selectedPoolMap();
  try {
    const hint = $('#poolAiHint') ? $('#poolAiHint').value.trim() : '';
    const offset = readPoolAiOffset();
    const account = (state.config && state.config.account) || (state.accounts && state.accounts.active) || undefined;
    const d = await postJSON('/api/pools/generalize', { parent, hint, offset, account });
    state.pools = Array.isArray(d.pools) ? d.pools : state.pools;
    const addedNames = (d.categories || []).map((c) => c.name);
    const merged = { ...before };
    for (const name of addedNames) merged[name] = true;
    merged[parent] = true;
    state.poolOpen.add(parent);
    if ($('#poolSearch')) $('#poolSearch').value = '';
    state.poolFilter = 'all';
    renderPoolDropdown(merged);
    const angleNote = d.angle ? ('（偏移 ' + (d.offset ?? offset) + '% · ' + d.angle + '）') : '';
    const okMsg = 'AI 为「' + parent + '」新增 ' + addedNames.length + ' 个子分类' + angleNote + '：' + addedNames.join('、');
    setPoolFeedback(okMsg, 'ok');
    toast('AI 新增 ' + addedNames.length + ' 个子分类，已保存', 'ok');
    setTimeout(() => {
      const list = $('#poolList');
      const group = $$('.pool-group-card').find((g) => g.dataset.groupName === parent);
      if (group) {
        group.classList.add('is-just-added');
        setTimeout(() => group.classList.remove('is-just-added'), 1600);
      }
      if (list && group) group.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 20);
  } catch (e) {
    const msg = e.message || '未知错误';
    setPoolFeedback('AI 扩展失败：' + msg, 'bad', /AI 未启用|API Key|缺少/i.test(msg));
    toast('AI 泛化失败：' + msg, 'bad');
    if (btn) { btn.disabled = false; btn.innerHTML = originalHtml; }
  }
}
const FILTER_DEFAULTS = { likes: 1000, comments: 10, favorites: 5, shares: 1 };
const FILTER_SWITCHES = ['age', 'likes', 'comments', 'favorites', 'shares'];
function filterEnabled(name) {
  const sw = $('#sw_' + name);
  return !!(sw && sw.classList.contains('on'));
}
function setFilterSwitch(name, on, { fillDefault = false } = {}) {
  const sw = $('#sw_' + name);
  const row = document.querySelector('[data-filter-row="' + name + '"]');
  if (!sw || !row) return;
  const enabled = !!on;
  sw.classList.toggle('on', enabled);
  sw.setAttribute('aria-checked', String(enabled));
  row.classList.toggle('is-off', !enabled);
  row.querySelectorAll('input').forEach((input) => {
    input.disabled = !enabled;
    if (enabled && fillDefault && !(Number(input.value) > 0)) {
      if (name === 'age') input.value = input.id === 'c_vmax' ? '7' : '30';
      else input.value = String(FILTER_DEFAULTS[name] || 0);
    }
  });
  updateMetricFiltersUI();
}
function updateMetricFiltersUI() {
  const pill = $('#metricPill');
  if (!pill) return;
  const ageOn = filterEnabled('age');
  const pool = !$('#c_source') || $('#c_source').value !== 'recommend';
  const ageEl = pool ? $('#c_vmax') : $('#c_rmax');
  const ageVal = ageEl ? Number(ageEl.value) : 0;
  const ageText = ageOn ? ('时效 ' + (ageVal > 0 ? ageVal + ' 天' : '不限')) : '时效不限';
  const onCount = ['likes', 'comments', 'favorites', 'shares'].filter(filterEnabled).length;
  pill.textContent = ageText + ' · ' + (onCount ? onCount + ' 项门槛' : '互动不限');
  pill.className = 'pill ' + (ageOn || onCount ? 'blue' : '');
}
function initFilterSwitches() {
  FILTER_SWITCHES.forEach((name) => {
    const sw = $('#sw_' + name);
    if (!sw) return;
    const toggle = () => {
      const next = !filterEnabled(name);
      setFilterSwitch(name, next, { fillDefault: next });
      if (state.cfgLoaded) setConfigDirty(true);
    };
    sw.addEventListener('click', toggle);
    sw.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); }
    });
  });
}
function parseBanWords(input) {
  const raw = Array.isArray(input) ? input.join('\n') : String(input == null ? '' : input);
  const seen = new Set();
  const out = [];
  for (const part of raw.split(/[\n\r,，;；]+/)) {
    const w = part.trim();
    if (!w || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= 200) break;
  }
  return out;
}
function getBanWords() {
  return parseBanWords($('#c_ban') ? $('#c_ban').value : '');
}
function renderBanWords() {
  const words = getBanWords();
  const box = $('#banChips');
  if ($('#banCountPill')) {
    $('#banCountPill').textContent = words.length + ' 个';
    $('#banCountPill').className = 'pill ' + (words.length ? 'blue' : '');
  }
  if ($('#banClearBtn')) $('#banClearBtn').hidden = !words.length;
  const set = new Set(words);
  $$('#banPresets [data-ban-preset]').forEach((b) => {
    const w = b.dataset.banPreset;
    const on = set.has(w);
    b.classList.toggle('is-added', on);
    b.textContent = (on ? '✓ ' : '+ ') + w;
  });
  if (!box) return;
  box.innerHTML = words.length
    ? words.map((w) => '<span class="ban-chip"><span>' + esc(w) + '</span><button class="ban-chip-del" type="button" data-ban-del="' + esc(w) + '" aria-label="移除屏蔽词 ' + esc(w) + '">×</button></span>').join('')
    : '<span class="ban-empty">暂无屏蔽词；命中视频标题或作者昵称时会自动跳过。</span>';
}
function setBanWords(list, { dirty = false } = {}) {
  const words = parseBanWords(list);
  if ($('#c_ban')) $('#c_ban').value = words.join('\n');
  renderBanWords();
  if (dirty && state.cfgLoaded) setConfigDirty(true);
}
function addBanWordsFromText(text) {
  const incoming = parseBanWords(text);
  if (!incoming.length) return 0;
  const current = getBanWords();
  const merged = parseBanWords([...current, ...incoming]);
  const added = merged.length - current.length;
  setBanWords(merged, { dirty: added > 0 });
  return added;
}
function setEnabledState(on) {
  const el = $('#c_enabled');
  if (el) el.value = on ? 'true' : 'false';
  if (state.config) state.config.enabled = !!on;
}
function updateSourceUI() {
  if (!$('#c_source')) return;
  const src = $('#c_source').value === 'recommend' ? 'recommend' : 'pool';
  const isRec = src === 'recommend';
  $$('#sourceGrid [data-source]').forEach((b) => {
    const on = b.dataset.source === src;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const feedBadge = $('#sourceFeedBadge');
  if (feedBadge) {
    const hasFeed = !!(state.api && state.api.hasFeedUrl);
    feedBadge.textContent = state.api ? (hasFeed ? '已捕获 feed' : '未捕获 feed') : '检查中…';
    feedBadge.className = 'pill ' + (!state.api ? '' : (hasFeed ? 'ok' : 'warn'));
  }
  const pill = $('#configSourcePill');
  if (pill) {
    pill.textContent = isRec ? '默认推荐' : '视频池';
    pill.className = 'pill ' + (isRec ? 'blue' : '');
  }
  $$('.pool-only').forEach((el) => { if (el.id !== 'poolBlock') el.hidden = isRec; });
  $$('.recommend-only').forEach((el) => { el.hidden = !isRec; });
  const poolBlock = $('#poolBlock');
  if (poolBlock) poolBlock.hidden = false;
  const poolHint = $('#poolSourceHint');
  if (poolHint) poolHint.hidden = !isRec;
  const note = $('#sourceNote');
  if (note) {
    if (isRec) {
      const missing = state.api && !state.api.hasFeedUrl;
      note.innerHTML = '<span>抖音默认推荐：读取「推荐」tab 个性化流（纯 API）。'
        + (missing ? '当前会话尚未捕获推荐 feed，请先去导入或刷新会话。' : '下方视频池分类仍可编辑，切回视频池后生效。')
        + '</span>'
        + (missing ? '<button class="pool-ai-link" type="button" data-goto-config-tab="advanced">前往「05 高级与维护」配置会话 ↗</button>' : '');
    } else {
      note.innerHTML = '<span>视频池搜索：按下方已选分类的关键词轮换挑片，内容更可控；每个分类会轮换基础关键词和同类变体。</span>';
    }
  }
  const account = state.config && (state.config.accountName || state.config.account);
  let hint = account ? ('独立保存 · ' + account) : '仅作用于当前账户';
  if (isRec && state.api && !state.api.hasFeedUrl) {
    hint = '推荐源已选，但当前会话未捕获到 feed（在「05 高级与维护」导入或刷新会话）';
  }
  if ($('#configHint')) $('#configHint').textContent = hint;
  if ($('#ageSourceHint')) {
    $('#ageSourceHint').textContent = isRec ? '推荐流 0–365 天（0=不限）' : '池搜索 1–30 天';
  }
  updateMetricFiltersUI();
}
function collectConfig() {
  const plan = scheduleDraft();
  const pools = {};
  $$('[data-pool]').forEach((c) => { pools[c.dataset.pool] = c.checked; });
  return {
    account: state.accounts && state.accounts.active ? state.accounts.active : undefined,
    enabled: $('#c_enabled').value === 'true',
    schedulePoints: plan.points,
    scheduleRandomMode: ($('#c_random_mode') && $('#c_random_mode').value === 'shared') ? 'shared' : 'independent',
    burstMinSec: plan.minSec,
    burstMaxSec: plan.maxSec,
    burstDurationFloor: plan.floor,
    burstFallbackSec: plan.fallbackSec,
    videoSource: $('#c_source').value,
    filterAgeEnabled: filterEnabled('age'),
    filterLikesEnabled: filterEnabled('likes'),
    filterCommentsEnabled: filterEnabled('comments'),
    filterFavoritesEnabled: filterEnabled('favorites'),
    filterSharesEnabled: filterEnabled('shares'),
    filterMinLikes: Number($('#c_min_likes').value) || 0,
    filterMinComments: Number($('#c_min_comments').value) || 0,
    filterMinFavorites: Number($('#c_min_favorites').value) || 0,
    filterMinShares: Number($('#c_min_shares').value) || 0,
    poolDelayMs: Number($('#c_pdelay').value),
    naturalShare: $('#c_natural').value === 'true',
    naturalText: $('#c_natural_text_switch') ? $('#c_natural_text_switch').classList.contains('on') : true,
    dailyReadEnabled: $('#c_daily_read_switch') ? $('#c_daily_read_switch').classList.contains('on') : true,
    weekendRandomEnabled: $('#c_weekend_switch') ? $('#c_weekend_switch').classList.contains('on') : true,
    maxVideoAgeDays: Number($('#c_vmax').value),
    recommendMaxAgeDays: Number($('#c_rmax').value),
    pools,
    banWords: getBanWords(),
  };
}
const CONFIG_TABS = ['video', 'ai', 'database', 'advanced'];
function setRandomModeUI(mode) {
  const next = mode === 'shared' ? 'shared' : 'independent';
  if ($('#c_random_mode')) $('#c_random_mode').value = next;
  $$('#randomModeSeg [data-random-mode]').forEach((b) => {
    b.classList.toggle('on', b.dataset.randomMode === next);
  });
}
function setNaturalTextSwitch(on) {
  const el = $('#c_natural_text_switch');
  if (!el) return;
  el.classList.toggle('on', !!on);
  el.setAttribute('aria-checked', String(!!on));
  el.title = on ? '关闭后自然分享只发视频' : '开启后在视频后发送 AI 文字附言';
  const state = $('#c_natural_text_state');
  if (state) { state.textContent = on ? '开启' : '关闭'; state.style.color = on ? 'var(--ok)' : 'var(--dim2)'; }
}
function setDailyReadSwitch(on) {
  const el = $('#c_daily_read_switch');
  if (!el) return;
  el.classList.toggle('on', !!on);
  el.setAttribute('aria-checked', String(!!on));
  const state = $('#c_daily_read_state');
  if (state) { state.textContent = on ? '开启' : '关闭'; state.style.color = on ? 'var(--ok)' : 'var(--dim2)'; }
}
function setWeekendSwitch(on) {
  const el = $('#c_weekend_switch');
  if (!el) return;
  el.classList.toggle('on', !!on);
  el.setAttribute('aria-checked', String(!!on));
  const state = $('#c_weekend_state');
  if (state) { state.textContent = on ? '开启' : '关闭'; state.style.color = on ? 'var(--ok)' : 'var(--dim2)'; }
}
function activateConfigTab(tab, { scroll = false } = {}) {
  if (tab === 'plan') {
    navigate('home');
    switchHomeTab('queue');
    return;
  }
  if (tab === 'connection') tab = 'advanced';
  if (!CONFIG_TABS.includes(tab)) tab = 'video';
  state.configTab = tab;
  $$('#configNav [data-config-tab]').forEach((b) => {
    const on = b.dataset.configTab === tab;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on && b.scrollIntoView) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  $$('#view-config .settings-card').forEach((sec) => {
    const on = sec.id === 'sec-' + tab;
    sec.hidden = !on;
    sec.classList.remove('config-section-enter');
    if (on) { void sec.offsetWidth; sec.classList.add('config-section-enter'); }
  });
  const extra = $('#eventsCfg');
  if (extra) extra.hidden = tab !== 'advanced';
  if (scroll) {
    const section = document.getElementById('sec-' + tab);
    const header = document.querySelector('.topbar');
    const mobileHeader = document.querySelector('.hb-mobile-header');
    const mobileH = mobileHeader ? mobileHeader.getBoundingClientRect().height : 0;
    const offset = mobileH + (header ? header.getBoundingClientRect().height : 140) + 12;
    if (section) {
      const top = section.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    }
  }
}
const CONFIG_PRESETS = {
  conservative: {
    label: '保守（3条/天）',
    schedulePoints: [
      { mode: 'random', from: '12:00', to: '13:30', count: 1 },
      { mode: 'random', from: '20:30', to: '22:30', count: 2 },
    ],
    burstMinSec: 30, burstMaxSec: 90, burstDurationFloor: true, burstFallbackSec: 25, poolDelayMs: 3500,
  },
  balanced: {
    label: '均衡（6条/天）',
    schedulePoints: [
      { mode: 'random', from: '09:30', to: '11:30', count: 2 },
      { mode: 'random', from: '14:30', to: '17:00', count: 2 },
      { mode: 'random', from: '20:30', to: '22:30', count: 2 },
    ],
    burstMinSec: 15, burstMaxSec: 50, burstDurationFloor: true, burstFallbackSec: 15, poolDelayMs: 2500,
  },
  active: {
    label: '活跃（10条/天）',
    schedulePoints: [
      { mode: 'fixed', time: '09:30', count: 2 },
      { mode: 'random', from: '12:00', to: '13:30', count: 2 },
      { mode: 'random', from: '16:00', to: '18:00', count: 3 },
      { mode: 'random', from: '20:30', to: '22:30', count: 3 },
    ],
    burstMinSec: 12, burstMaxSec: 40, burstDurationFloor: true, burstFallbackSec: 15, poolDelayMs: 2000,
  },
};
function applyConfigPreset(key) {
  const p = CONFIG_PRESETS[key];
  if (!p) { toast('先选择一个预设模板', 'warn'); return; }
  renderSchedule(p.schedulePoints);
  $('#c_min_sec').value = p.burstMinSec;
  $('#c_max_sec').value = p.burstMaxSec;
  $('#c_floor').value = p.burstDurationFloor ? 'true' : 'false';
  $('#c_fallback').value = p.burstFallbackSec;
  $('#c_pdelay').value = p.poolDelayMs;
  syncFloorSwitchFromSelect();
  updateScheduleHint();
  state.homeScheduleDirty = true;
  setConfigDirty(true);
  toast('已填充「' + p.label + '」预设，点击「保存设置」生效', 'ok');
}
function renderCopyAccountOptions() {
  const sel = $('#cfgCopyFrom');
  const btn = $('#cfgCopyBtn');
  if (!sel || !btn) return;
  const cur = (state.config && state.config.account) || (state.accounts && state.accounts.active);
  const others = ((state.accounts && state.accounts.accounts) || []).filter((a) => a.label !== cur);
  if (!others.length) {
    sel.hidden = true; btn.hidden = true; return;
  }
  sel.hidden = false; btn.hidden = false;
  sel.innerHTML = '<option value="">从其他账户复制…</option>' + others.map((a) => '<option value="' + esc(a.label) + '">' + esc(a.name || a.label) + '</option>').join('');
}
async function copyConfigFromAccount() {
  const from = $('#cfgCopyFrom') ? $('#cfgCopyFrom').value : '';
  if (!from) { toast('请先选择来源账户', 'warn'); return; }
  const fromName = ($('#cfgCopyFrom').selectedOptions[0] && $('#cfgCopyFrom').selectedOptions[0].textContent) || from;
  if (!window.confirm('将「' + fromName + '」的计划、筛选条件、屏蔽词和视频池复制到当前账户？当前配置会被覆盖。')) return;
  try {
    const res = await postJSON('/api/config/copy', {
      fromAccount: from,
      toAccount: state.config && state.config.account,
    });
    toast('已复制 ' + (res.copiedSettings || 0) + ' 项配置与 ' + (res.copiedPools || 0) + ' 个分类', 'ok');
    setConfigDirty(false);
    await Promise.all([loadConfigPage(), loadHome()]);
  } catch (e) { toast('复制失败：' + e.message, 'bad'); }
}
function hydrateScheduleFields(cfg) {
  if (!cfg) return;
  renderSchedule(cfg.schedulePoints);
  if ($('#c_min_sec')) $('#c_min_sec').value = cfg.burstMinSec ?? 10;
  if ($('#c_max_sec')) $('#c_max_sec').value = cfg.burstMaxSec ?? 50;
  if ($('#c_floor')) $('#c_floor').value = cfg.burstDurationFloor === false ? 'false' : 'true';
  if ($('#c_fallback')) $('#c_fallback').value = cfg.burstFallbackSec ?? 15;
  setRandomModeUI(cfg.scheduleRandomMode || 'independent');
  setDailyReadSwitch(cfg.dailyReadEnabled !== false);
  setWeekendSwitch(cfg.weekendRandomEnabled !== false);
  setEnabledState(cfg.enabled !== false);
  syncFloorSwitchFromSelect();
  updateScheduleHint();
  state.homeScheduleDirty = false;
  state.homeScheduleHydratedAccount = cfg.account || (state.data && state.data.account) || null;
}
function isEditingHomeSchedule() {
  if (state.homeScheduleDirty) return true;
  const sec = $('#sec-plan');
  const active = document.activeElement;
  return Boolean(sec && active && sec.contains(active) && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName));
}
async function loadHomeScheduleConfig({ force = false } = {}) {
  if (!hasAccounts()) return;
  if (!force && isEditingHomeSchedule()) return;
  if (!force && state.config && state.data && state.config.account === state.data.account) {
    if (state.homeScheduleHydratedAccount !== state.config.account || !$$('#schedulePoints .schedrow').length) {
      hydrateScheduleFields(state.config);
    }
    return;
  }
  try {
    const cfg = await getJSON('/api/config');
    state.config = cfg;
    if (!force && isEditingHomeSchedule()) return;
    hydrateScheduleFields(cfg);
  } catch (e) {}
}
async function loadConfigPage({ preset = null } = {}) {
  try {
    const selectedAccount = state.accounts?.active;
    const [cfg, accData] = await Promise.all([
      // A save already returns the canonical config; reusing it skips one round trip.
      preset ? Promise.resolve(preset) : getJSON('/api/config'),
      state.accounts ? Promise.resolve(state.accounts) : getJSON('/api/accounts').catch(() => null),
    ]);
    if (state.view !== 'config' || (selectedAccount && selectedAccount !== state.accounts?.active)) return;
    if (accData) state.accounts = accData;
    state.config = cfg; state.cfgLoaded = true;
    $('#configAccount').textContent = cfg.accountName || cfg.account || '-';
    hydrateScheduleFields(cfg);
    $('#c_source').value = cfg.videoSource || 'pool';
    $('#c_min_likes').value = cfg.filterMinLikes ?? 0;
    $('#c_min_comments').value = cfg.filterMinComments ?? 0;
    $('#c_min_favorites').value = cfg.filterMinFavorites ?? 0;
    $('#c_min_shares').value = cfg.filterMinShares ?? 0;
    $('#c_pdelay').value = cfg.poolDelayMs ?? 2500;
    $('#c_natural').value = cfg.naturalShare === true ? 'true' : 'false';
    setNaturalTextSwitch(cfg.naturalText !== false);
    $('#c_vmax').value = cfg.maxVideoAgeDays ?? 7;
    $('#c_rmax').value = cfg.recommendMaxAgeDays ?? 30;
    setFilterSwitch('age', cfg.filterAgeEnabled !== false);
    setFilterSwitch('likes', cfg.filterLikesEnabled === true);
    setFilterSwitch('comments', cfg.filterCommentsEnabled === true);
    setFilterSwitch('favorites', cfg.filterFavoritesEnabled === true);
    setFilterSwitch('shares', cfg.filterSharesEnabled === true);
    setBanWords(cfg.banWords || []);
    renderCopyAccountOptions();
    updateSourceUI();
    activateConfigTab(state.configTab && state.configTab !== 'plan' ? state.configTab : 'video');
    setConfigDirty(false);
    await Promise.all([
      loadPools(),
      loadApiSession(),
      loadAIStatus(),
      loadDatabase(),
      loadFriends(),
      loadCfgEvents(),
    ]);
    updateSourceUI();
    tpState.dirty = false;
    tpState.rulesSynced = false;
    setConfigDirty(false);
  } catch (e) { toast('配置加载失败：' + e.message, 'bad'); }
}
async function updateApiMode(mode) {
  try {
    await postJSON('/api/api-session/mode', { mode });
    toast(mode === 'auto' ? '已切换到纯 API 优先' : '已切换为仅浏览器', 'ok');
    await loadApiSession(); loadHome();
  } catch (e) { toast('切换失败：' + e.message, 'bad'); }
}
async function loadFriends() {
  await loadFriendRows();
  renderUnifiedFriends();
}

function apiSessionAccount() {
  if (state.view === 'accounts') return state.accounts?.active || state.config?.account || '';
  return state.config?.account || state.accounts?.active || '';
}

function canRenderApiSession(account) {
  return (state.view === 'accounts' || state.view === 'config') && account === apiSessionAccount();
}

let apiRefreshPoll = null;

async function loadApiSession(account = apiSessionAccount()) {
  try {
    const dockerLogin = state.accounts?.dockerLogin || state.api?.dockerLogin;
    const query = account && dockerLogin ? '?account=' + encodeURIComponent(account) : '';
    const d = await getJSON('/api/api-session' + query);
    if (!canRenderApiSession(account) || (d.dockerLogin && account && d.account !== account)) return null;
    state.api = d;
    const needsLogin = d.dockerLogin && (!d.present || d.loginState === 'needs-login');
    const valid = d.valid && !needsLogin;
    const pending = d.refreshJob?.running;
    const button = $('#btnApiRefresh');
    if (button.dataset.account && button.dataset.account !== d.account) $('#apiMsg').textContent = '';
    button.dataset.account = d.account || '';
    button.textContent = needsLogin ? '重新登录' : '刷新会话';
    button.disabled = !!pending || (needsLogin && !d.account);
    if (pending) pollApiSessionRefresh(account, d.dockerLogin);
    button.onclick = needsLogin
      ? () => {
        if (canRenderApiSession(account)) return openLoginWorkspace({ label: d.account }, d.accountName || d.account);
      }
      : () => refreshApiSession(d);
    const hint = $('#apiLoginHint');
    hint.hidden = !needsLogin && !d.sourceWarning;
    hint.textContent = needsLogin
      ? (d.loginError ? d.loginError + '。' : '') + '请重新登录这个抖音账号，扫码后保存会话。'
      : d.sourceWarning || '';
    const badge = $('#apiBadge');
    const savedLabel = d.dockerLogin ? '会话已保存' : '会话可用';
    badge.textContent = needsLogin ? '需要登录' : (valid ? savedLabel : (d.present ? '会话不可用' : '未导出'));
    badge.className = 'pill ' + (valid ? 'ok' : (needsLogin || !d.present ? 'warn' : 'bad'));
    $('#apiAutoText').textContent = d.autoRefresh ? '开' : '关';
    $('#apiAutoSwitch').classList.toggle('on', !!d.autoRefresh);
    $('#apiAutoSwitch').setAttribute('aria-checked', String(!!d.autoRefresh));
    const modeText = d.dockerLogin ? '纯 API 发送' : '纯 API 模式（已移除浏览器）';
    const lines = ['发送模式：' + modeText, '自动刷新：' + (d.autoRefresh ? '开' : '关')];
    if (d.present) {
      const readyText = d.dockerLogin ? savedLabel : '可用';
      lines.push('状态：' + (needsLogin ? '需要重新登录' : (valid ? readyText : '不可用（' + (d.reason || '') + '）')));
      lines.push('账户：' + (d.accountName || d.account || '-') + ' · 当前好友 ' + (d.defaultFriend || '-') + ' · 账户好友 ' + ((d.accountFriends || []).length) + ' 人');
      lines.push('抓取于：' + dateTimeOf(d.createdAt) + '（' + (d.ageHours != null ? d.ageHours + 'h 前' : '-') + '，有效期 ' + d.maxAgeHours + 'h）');
      lines.push('模板 ' + d.templateBytes + ' 字符 · cookies ' + d.cookies + ' 条 · 好友 ' + d.friendCount + ' 人' + (d.hasCreateTemplate ? '（支持任意好友）' : ''));
      lines.push('视频来源：' + (d.videoSource === 'recommend' ? '抖音默认推荐（纯 API）' : '视频池搜索') + ' · 首页推荐 feed：' + (d.hasFeedUrl ? '已捕获' : '未捕获（推荐源不可用，需重新导出）'));
      if (!d.hasFeedUrl && Array.isArray(d.feedPaths) && d.feedPaths.length) {
        lines.push('最近捕获到的相关请求：' + d.feedPaths.slice(-6).join(' , '));
      }
    } else if (!d.dockerLogin) {
      lines.push('还没有导出会话。点「导出 / 刷新会话」会短暂启动一个最小化浏览器（不会发送消息）。');
    }
    $('#apiLine').innerHTML = lines.map(esc).join('<br>');
    $('#apiFriends').innerHTML = (d.friends || []).length
      ? d.friends.map((f) => '<span class="chip">' + esc(f.name) + '</span>').join('')
      : '<span class="muted">暂无好友列表</span>';
    if ($('#cfgHeroFeed')) {
      $('#cfgHeroFeed').textContent = d.hasFeedUrl ? '已捕获' : '未捕获';
      $('#cfgHeroFeed').className = d.hasFeedUrl ? 'ok' : 'warn';
    }
    updateSourceUI();
    return d;
  } catch (e) {
    if (canRenderApiSession(account)) $('#apiLine').textContent = '读取失败：' + e.message;
    return null;
  }
}

async function refreshApiSession(d) {
  const btn = $('#btnApiRefresh');
  const msg = $('#apiMsg');
  const account = d.account || apiSessionAccount();
  const stillSelected = () => canRenderApiSession(account);
  if (!stillSelected()) return;
  btn.disabled = true;
  msg.className = 'field-note';
  msg.textContent = d.dockerLogin ? '正在后台刷新当前账号的抖音会话…'
    : '导出已启动：会先关闭抖音画面，再后台运行临时浏览器捕获模板（约 15–30 秒）…';
  try {
    await postJSON('/api/api-session/refresh', d.dockerLogin ? { account } : {});
    if (!stillSelected()) return;
    toast(d.dockerLogin ? '会话刷新已启动，请稍候…' : '会话导出已启动，请稍候…', 'ok');
    pollApiSessionRefresh(account, d.dockerLogin);
  } catch (e) {
    if (!stillSelected()) return;
    btn.disabled = false;
    msg.className = 'field-note bad';
    msg.textContent = '启动失败：' + e.message;
    toast('刷新失败：' + e.message, 'bad');
  }
}

function pollApiSessionRefresh(account, dockerLogin) {
  if (apiRefreshPoll?.account === account) return;
  const watch = { account, deadline: Date.now() + 120000 };
  apiRefreshPoll = watch;
  const stillSelected = () => watch === apiRefreshPoll && canRenderApiSession(account);
  const stop = () => {
    if (watch === apiRefreshPoll) apiRefreshPoll = null;
  };
  const poll = async () => {
    if (!stillSelected()) { stop(); return; }
    const session = await loadApiSession(account);
    if (!stillSelected()) { stop(); return; }
    const btn = $('#btnApiRefresh');
    const msg = $('#apiMsg');
    const job = session?.refreshJob;
    const timedOut = Date.now() >= watch.deadline;
    if ((!session || job?.running) && !timedOut) {
      btn.disabled = true;
      setTimeout(poll, 2000);
      return;
    }
    if (timedOut && (!session || job?.running)) {
      msg.className = 'field-note warn';
      msg.textContent = (dockerLogin ? '刷新' : '导出') + '仍在进行或超时，请稍后查看状态';
      if (job?.running) {
        setTimeout(poll, 10000);
        return;
      }
    }
    stop();
    if (!session) btn.disabled = false;
    if (job?.ok === false) {
      const error = job.error || '未知错误';
      msg.className = 'field-note bad';
      msg.textContent = '刷新失败：' + error;
      toast('刷新会话失败：' + error, 'bad');
    } else if ((!dockerLogin || job?.ok) && session?.valid && session.loginState !== 'needs-login') {
      msg.className = 'field-note ok';
      msg.textContent = dockerLogin ? '会话已刷新并保存' : '会话已刷新，当前可用';
      toast(dockerLogin ? msg.textContent : '纯 API 会话已就绪', 'ok');
    }
  };
  setTimeout(poll, 2000);
}
async function loadAIStatus() {
  try {
    const d = await getJSON('/api/ai/status');
    state.ai = d;
    const pill = $('#aiPill');
    pill.textContent = d.config.enabled ? (d.config.hasApiKey ? '已开启' : '缺少 Key') : '关闭';
    pill.className = 'pill ' + (d.config.enabled && d.config.hasApiKey ? 'ok' : (d.config.enabled ? 'warn' : ''));
    $('#ai_enabled').value = d.config.enabled ? 'true' : 'false';
    $('#ai_base').value = d.config.baseUrl || '';
    $('#ai_model').value = d.config.model || '';
    $$('#aiModeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.aiMode === (d.aiMode || 'off')));
    $('#aiMsg').textContent = d.config.hasApiKey
      ? ('已配置 Key（' + (d.config.model || '-') + '）· 本账户模式 ' + (d.aiMode || 'off'))
      : '还没有 API Key；填入后点保存。AI 默认关闭，不影响发送。';
    const filterPill = $('#aiFilterPill');
    const filterHint = $('#aiFilterHint');
    if (filterPill && filterHint) {
      const mode = d.aiMode || 'off';
      const enabled = !!d.config.enabled;
      const hasKey = !!d.config.hasApiKey;
      const ready = enabled && hasKey;
      filterPill.textContent = mode === 'off' ? '关闭' : (!enabled ? '未开启' : (hasKey ? '已启用' : '缺少 Key'));
      filterPill.className = 'pill ' + (mode === 'off' ? '' : (ready ? 'ok' : 'warn'));
      if ($('#aiFilterSetupBtn')) $('#aiFilterSetupBtn').hidden = ready;
      filterHint.textContent = mode === 'off'
        ? '关闭时使用规则筛选（去重、屏蔽词、时效、广告/直播过滤）；可按需开启 AI。'
        : (!enabled
          ? 'AI 总开关未开启；到「03 AI → 连接设置」开启并保存后，筛选才会真正调用模型。'
          : (hasKey
            ? (mode === 'moderate' ? '安全过滤：AI 去掉广告/不安全内容，保留候选随机选。' : '过滤 + 排序：AI 去广告/不安全，并按账户兴趣排序。')
            : 'AI 模式已选择，但缺少 API Key；当前会自动回退规则筛选。'));
    }
    updatePoolAiStatus();
  } catch (e) {
    $('#aiMsg').textContent = 'AI 状态读取失败：' + e.message;
    if ($('#aiFilterPill')) $('#aiFilterPill').textContent = '读取失败';
  }
}
function aiConfigPayload() {
  const body = {
    enabled: $('#ai_enabled').value === 'true',
    baseUrl: $('#ai_base').value.trim(),
    model: $('#ai_model').value.trim(),
    aiMode: state.ai && state.ai.aiMode ? state.ai.aiMode : 'off',
  };
  const key = $('#ai_key').value.trim();
  if (key) body.apiKey = key;
  return body;
}
async function persistAIConfig({ quiet = false } = {}) {
  const msg = $('#aiMsg');
  if (!quiet) msg.textContent = '保存中…';
  const d = await postJSON('/api/ai/config', aiConfigPayload());
  $('#ai_key').value = '';
  if (!quiet) {
    msg.textContent = d.config.hasApiKey ? '已保存（Key 已配置）' : '已保存，但还没有 API Key';
    toast('AI 配置已保存', 'ok');
  }
  await loadAIStatus();
  return d;
}
async function setAIMode(mode) {
  try {
    await postJSON('/api/ai/config', { aiMode: mode });
    toast('AI 模式：' + (mode === 'off' ? '关闭' : mode === 'moderate' ? '安全过滤' : '过滤 + 排序'), 'ok');
    await loadAIStatus();
  } catch (e) { toast('切换失败：' + e.message, 'bad'); }
}
async function testAI() {
  const msg = $('#aiMsg');
  msg.textContent = '保存并测试中…';
  try {
    // Test must use the fields currently on screen. Save them first; otherwise the
    // server tests the old ai.json and reports "缺少 API Key".
    const saved = await persistAIConfig({ quiet: true });
    if (!saved.config.enabled) throw new Error('AI 未启用（启用选择为关闭）');
    if (!saved.config.hasApiKey) throw new Error('保存后仍没有 API Key，请重新填写');
    msg.textContent = '测试连接中…';
    const d = await postJSON('/api/ai/test', {});
    msg.textContent = '连接成功：' + (d.answer || 'OK');
    toast('AI 连接成功', 'ok');
  } catch (e) { msg.textContent = '连接失败：' + e.message; toast('AI 连接失败', 'bad'); }
}
function applyDraftToForm(draft) {
  if (!draft) return;
  if (Array.isArray(draft.schedulePoints) && draft.schedulePoints.length) renderSchedule(draft.schedulePoints);
  if (draft.burstMinSec != null) $('#c_min_sec').value = draft.burstMinSec;
  if (draft.burstMaxSec != null) $('#c_max_sec').value = draft.burstMaxSec;
  if (draft.filters) {
    $('#c_min_likes').value = draft.filters.minLikes || 0;
    $('#c_min_comments').value = draft.filters.minComments || 0;
    $('#c_min_favorites').value = draft.filters.minFavorites || 0;
    $('#c_min_shares').value = draft.filters.minShares || 0;
    setFilterSwitch('likes', draft.filters.likesEnabled ?? (Number(draft.filters.minLikes) > 0));
    setFilterSwitch('comments', draft.filters.commentsEnabled ?? (Number(draft.filters.minComments) > 0));
    setFilterSwitch('favorites', draft.filters.favoritesEnabled ?? (Number(draft.filters.minFavorites) > 0));
    setFilterSwitch('shares', draft.filters.sharesEnabled ?? (Number(draft.filters.minShares) > 0));
    updateMetricFiltersUI();
  }
  $('#c_source').value = draft.videoSource === 'recommend' ? 'recommend' : 'pool';
  setBanWords(draft.banWords || []);
  syncFloorSwitchFromSelect();
  updateScheduleHint();
  updateSourceUI();
  setConfigDirty(true);
  $$('.js-save-msg').forEach((el) => { el.textContent = 'AI 草案已填入，请检查后点「保存设置」'; });
}
async function draftAI() {
  const text = $('#ai_draft_text').value.trim();
  if (!text) return;
  const box = $('#ai_draft_out');
  box.textContent = '生成中…';
  try {
    const d = await postJSON('/api/ai/config-draft', { text });
    const draft = d.draft;
    box.innerHTML = '<div>' + esc(JSON.stringify(draft, null, 2)) + '</div><div class="rowbtns"><button class="btn primary sm" id="aiDraftApply">填入配置页</button></div>';
    $('#aiDraftApply').onclick = () => { applyDraftToForm(draft); box.textContent = '已填入配置页，检查后保存。'; };
  } catch (e) { box.textContent = '失败：' + e.message; }
}
async function askAI() {
  const q = $('#ai_question').value.trim();
  if (!q) return;
  const box = $('#ai_answer');
  box.textContent = '思考中…';
  try {
    const d = await postJSON('/api/ai/ask', { question: q });
    box.textContent = d.answer || '(空回答)';
  } catch (e) { box.textContent = '失败：' + e.message; }
}

/* ---------------- floating AI chat ---------------- */
const AI_CHAT_KEY = 'heartbeat-ai-chat-v1';
const AI_ACTION_MODE_KEY = 'heartbeat-ai-action-mode-v1';
function aiActionMode() { try { return localStorage.getItem(AI_ACTION_MODE_KEY) === 'auto' ? 'auto' : 'confirm'; } catch (e) { return 'confirm'; } }
function syncAIActionModeButtons() {
  const mode = aiActionMode();
  $$('#aiActionModeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.aiActionMode === mode));
}
function setAIActionMode(mode) {
  const next = mode === 'auto' ? 'auto' : 'confirm';
  try { localStorage.setItem(AI_ACTION_MODE_KEY, next); } catch (e) {}
  syncAIActionModeButtons();
  refreshAIChatStatus();
  toast(next === 'auto' ? 'AI 将自动执行写入操作' : '写入操作需要确认一次', next === 'auto' ? 'warn' : 'ok');
}
function chatTime() { return new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }); }
function chatWelcome() {
  return { role: 'assistant', content: '我是小蓝鲸，心动投递的 AI 助手。可以看当前账户的排班、会话、发送记录和配置；普通问答直接回答，写入操作按下方模式处理：确认一次，或由 AI 自动执行。', time: chatTime(), welcome: true };
}
const AI_PET_ASSETS = {
  idle: '/assets/dsh-pet/idle.webm',
  look: '/assets/dsh-pet/look.webm',
  think: '/assets/dsh-pet/think.webm',
  cheer: '/assets/dsh-pet/cheer.webm',
  happy: '/assets/dsh-pet/happy.webm',
  sleepStart: '/assets/dsh-pet/sleep-start.webm',
  sleepLoop: '/assets/dsh-pet/sleep-loop.webm',
  sleepWake: '/assets/dsh-pet/sleep-wake.webm',
  surprised: '/assets/dsh-pet/surprised.webm',
  stretch: '/assets/dsh-pet/stretch.webm'
};
const AI_PET_POS_KEY = 'heartbeat-ai-pet-pos-v1';
function petReduceMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
function petSupportsAlphaVideo(video) {
  if (petReduceMotion() || state.aiPetNoAlphaVideo) return false;
  const ua = navigator.userAgent || '';
  const isIOS = /iP(ad|hone|od)/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || /CriOS|FxiOS|EdgiOS/i.test(ua);
  // WebKit / Safari plays VP9 WebM without alpha channel, rendering transparency as solid black.
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Android|Edg|OPR|Firefox/i.test(ua);
  if (isIOS || isSafari) return false;
  if (!video || typeof video.canPlayType !== 'function') return false;
  return Boolean(video.canPlayType('video/webm; codecs="vp9"') || video.canPlayType('video/webm'));
}
function fallbackPetToImage() {
  const { video, fallback } = petElements();
  if (video) {
    try { video.pause(); } catch (e) {}
    video.hidden = true;
  }
  if (fallback) fallback.hidden = false;
}
function probePetVideoAlpha(video) {
  if (!video || state.aiPetNoAlphaVideo) return false;
  if (state.aiPetAlphaVerified) return true;
  if (!video.videoWidth || !video.videoHeight) return false;
  try {
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 9;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return true;
    ctx.clearRect(0, 0, 16, 9);
    ctx.drawImage(video, 0, 0, 16, 9);
    const data = ctx.getImageData(0, 0, 16, 9).data;
    const corners = [0, 15, 8 * 16, 8 * 16 + 15];
    const allOpaqueBlack = corners.every((idx) => {
      const o = idx * 4;
      return data[o + 3] >= 250 && data[o] <= 12 && data[o + 1] <= 12 && data[o + 2] <= 12;
    });
    if (allOpaqueBlack) {
      state.aiPetNoAlphaVideo = true;
      fallbackPetToImage();
      return false;
    }
    state.aiPetAlphaVerified = true;
    return true;
  } catch (e) {
    state.aiPetAlphaVerified = true;
    return true;
  }
}
function petElements() {
  return { pet: $('#aiFab'), video: $('#aiPetVideo'), fallback: $('#aiPetFallback'), bubble: $('#aiPetBubble'), menu: $('#aiPetMenu') };
}
function showPetBubble(text, ms = 2800) {
  const el = $('#aiPetBubble');
  if (!el) return;
  if (state.aiPetBubbleTimer) clearTimeout(state.aiPetBubbleTimer);
  if (!text) { el.classList.remove('show'); el.textContent = ''; return; }
  el.textContent = text;
  el.classList.add('show');
  state.aiPetBubbleTimer = setTimeout(() => el.classList.remove('show'), ms);
}
function playPetAnim(name, { once = false, next = null } = {}) {
  const { video, fallback } = petElements();
  if (!video || !AI_PET_ASSETS[name]) return;
  if (!petSupportsAlphaVideo(video)) { fallbackPetToImage(); return; }
  const token = ++state.aiPetAnimToken;
  if (video.dataset.anim === name && !once && !video.paused) return;
  video.dataset.anim = name;
  video.onended = null;
  video.loop = !once;
  video.src = AI_PET_ASSETS[name];
  video.load();
  video.play().catch(() => { fallbackPetToImage(); });
  if (once) {
    video.onended = () => {
      if (token !== state.aiPetAnimToken) return;
      if (next) playPetAnim(next);
      else if (!state.aiPetSleeping) playPetAnim('idle');
    };
    // Some transparent clips end without firing onended in background windows.
    setTimeout(() => {
      if (token !== state.aiPetAnimToken) return;
      if (next) playPetAnim(next);
      else if (!state.aiPetSleeping) playPetAnim('idle');
    }, 12000);
  }
}
function petThinking(message = '让我看看…') {
  state.aiPetSleeping = false;
  state.aiPetThinking = true;
  clearTimeout(state.aiPetSleepTimer);
  playPetAnim('think');
  showPetBubble(message, 6000);
}
function petReply(message) {
  state.aiPetThinking = false;
  const line = message || ['搞定', '发你了', '我看看…好了', '收到'][Math.floor(Math.random() * 4)];
  playPetAnim('cheer', { once: true, next: 'idle' });
  showPetBubble(line, 2400);
  schedulePetSleep();
}
function petError() {
  state.aiPetThinking = false;
  playPetAnim('surprised', { once: true, next: 'idle' });
  showPetBubble('咦，出错了…', 3200);
  schedulePetSleep();
}
function petWake() {
  state.aiPetSleeping = false;
  playPetAnim('sleepWake', { once: true, next: 'idle' });
  showPetBubble('我醒啦', 1800);
  schedulePetSleep();
}
function petSleep() {
  state.aiPetSleeping = true;
  state.aiPetThinking = false;
  playPetAnim('sleepStart', { once: true, next: 'sleepLoop' });
  showPetBubble('我先眯一会儿…', 2200);
  clearTimeout(state.aiPetIdleTimer);
  clearTimeout(state.aiPetSleepTimer);
}
function schedulePetIdle() {
  clearTimeout(state.aiPetIdleTimer);
  state.aiPetIdleTimer = setTimeout(() => {
    if (state.aiPetSleeping || state.aiPetThinking || state.aiChatOpen) return;
    const choices = ['look', 'stretch', 'happy'];
    playPetAnim(choices[Math.floor(Math.random() * choices.length)], { once: true, next: 'idle' });
    schedulePetIdle();
  }, 22000 + Math.floor(Math.random() * 23000));
}
function schedulePetSleep() {
  clearTimeout(state.aiPetSleepTimer);
  if (petReduceMotion()) return;
  state.aiPetSleepTimer = setTimeout(() => {
    if (state.aiChatOpen || state.aiPetThinking) { schedulePetSleep(); return; }
    petSleep();
  }, 180000);
}
function savePetPosition(pet) {
  try {
    const r = pet.getBoundingClientRect();
    localStorage.setItem(AI_PET_POS_KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) }));
  } catch (e) {}
}
function clampPetPosition(pet) {
  const r = pet.getBoundingClientRect();
  const isMobile = window.innerWidth <= 860;
  const topBound = isMobile ? 64 : 4;
  const bottomPad = isMobile ? 74 : 4;
  const x = Math.max(4, Math.min(window.innerWidth - r.width - 4, r.left));
  const y = Math.max(topBound, Math.min(window.innerHeight - r.height - bottomPad, r.top));
  pet.style.left = Math.round(x) + 'px';
  pet.style.top = Math.round(y) + 'px';
  pet.style.right = 'auto';
  pet.style.bottom = 'auto';
}
function resetPetPosition(pet) {
  try { localStorage.removeItem(AI_PET_POS_KEY); } catch (e) {}
  pet.style.left = '';
  pet.style.top = '';
  pet.style.right = '';
  pet.style.bottom = '';
}
function initAIPet() {
  const { pet, video, fallback, menu } = petElements();
  if (!pet) return;
  try {
    const saved = JSON.parse(localStorage.getItem(AI_PET_POS_KEY) || 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      pet.style.left = saved.x + 'px';
      pet.style.top = saved.y + 'px';
      pet.style.right = 'auto';
      pet.style.bottom = 'auto';
      setTimeout(() => clampPetPosition(pet), 0);
    }
  } catch (e) {}
  if (!petSupportsAlphaVideo(video)) {
    fallbackPetToImage();
    if (!petReduceMotion()) {
      setTimeout(() => { if (!state.aiChatOpen) showPetBubble('点我聊两句', 2600); }, 1200);
    }
  } else {
    if (video) {
      const revealIfTransparent = () => {
        if (probePetVideoAlpha(video)) {
          video.hidden = false;
          if (fallback) fallback.hidden = true;
        }
      };
      video.addEventListener('error', () => { state.aiPetNoAlphaVideo = true; fallbackPetToImage(); });
      video.addEventListener('loadeddata', revealIfTransparent);
      video.addEventListener('playing', revealIfTransparent);
    }
    playPetAnim('idle');
    setTimeout(() => { if (!state.aiChatOpen) showPetBubble('点我聊两句', 2600); }, 1200);
  }
  schedulePetIdle();
  schedulePetSleep();

  let drag = null;
  let suppressClick = false;
  pet.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const r = pet.getBoundingClientRect();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, left: r.left, top: r.top, moved: false };
    pet.setPointerCapture && pet.setPointerCapture(e.pointerId);
    document.body.style.userSelect = 'none';
  });
  pet.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      drag.moved = true;
      pet.classList.add('dragging');
      pet.style.left = Math.max(4, Math.min(window.innerWidth - 60, drag.left + dx)) + 'px';
      pet.style.top = Math.max(4, Math.min(window.innerHeight - 60, drag.top + dy)) + 'px';
      pet.style.right = 'auto';
      pet.style.bottom = 'auto';
    }
  });
  const endDrag = (e) => {
    if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.id)) return;
    const moved = drag.moved;
    drag = null;
    pet.classList.remove('dragging');
    document.body.style.userSelect = '';
    if (moved) {
      clampPetPosition(pet);
      savePetPosition(pet);
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 250);
    }
  };
  pet.addEventListener('pointerup', endDrag);
  pet.addEventListener('pointercancel', endDrag);
  pet.addEventListener('click', (e) => {
    if (suppressClick) { suppressClick = false; return; }
    if (state.aiPetSleeping) petWake();
    setAIChatOpen(!state.aiChatOpen);
    if (state.aiChatOpen) playPetAnim('happy', { once: true, next: 'idle' });
    schedulePetSleep();
  });
  pet.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pet.click(); }
  });
  pet.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!menu) return;
    menu.hidden = false;
    const w = 160, h = 150;
    menu.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, e.clientX)) + 'px';
    menu.style.top = Math.max(6, Math.min(window.innerHeight - h - 6, e.clientY)) + 'px';
  });
  if (menu) {
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pet-action]');
      if (!btn) return;
      const action = btn.dataset.petAction;
      menu.hidden = true;
      if (action === 'chat') setAIChatOpen(true);
      if (action === 'random') {
        const pick = ['look', 'stretch', 'happy', 'surprised'][Math.floor(Math.random() * 4)];
        playPetAnim(pick, { once: true, next: 'idle' });
        showPetBubble(pick === 'surprised' ? '吓我一跳！' : '换个姿势～', 1800);
      }
      if (action === 'sleep') { if (state.aiPetSleeping) petWake(); else petSleep(); }
      if (action === 'reset') { resetPetPosition(pet); showPetBubble('回到右下角', 1500); }
    });
  }
  document.addEventListener('pointerdown', (e) => {
    if (!menu || menu.hidden) return;
    if (!menu.contains(e.target) && !pet.contains(e.target)) menu.hidden = true;
  });
  window.addEventListener('resize', () => { if (pet.style.left) clampPetPosition(pet); });
}

function ensureAIChat() {
  if (Array.isArray(state.aiChat)) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(AI_CHAT_KEY) || '[]');
    state.aiChat = Array.isArray(saved) && saved.length
      ? saved.slice(-40).filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string').map((m) => ({ role: m.role, content: m.content, time: m.time || '', error: !!m.error, autoRun: !!m.autoRun, actions: Array.isArray(m.actions) ? m.actions.slice(0, 3).filter((a) => a && typeof a.type === 'string').map((a) => ({ ...a, status: ['pending', 'running', 'done', 'error', 'dismissed'].includes(a.status) ? a.status : 'pending' })).map((a) => (m.autoRun && a.status === 'pending' ? { ...a, status: 'error', result: '页面刷新，未自动执行；请重新提问。' } : a)) : undefined }))
      : [];
  } catch (e) { state.aiChat = []; }
  if (!state.aiChat.length) state.aiChat.push(chatWelcome());
}
function saveAIChat() {
  if (!Array.isArray(state.aiChat)) return;
  try {
    const clean = state.aiChat.filter((m) => !m.typing).slice(-40);
    sessionStorage.setItem(AI_CHAT_KEY, JSON.stringify(clean));
  } catch (e) { /* storage disabled */ }
}
function renderAIActionCards(m, mi) {
  if (!m.actions || !m.actions.length) return '';
  const auto = !!m.autoRun;
  const pending = m.actions.filter((a) => a.status === 'pending');
  const cards = m.actions.map((a, ai) => {
    const status = a.status || 'pending';
    const risk = a.risk === 'high' ? ' high-risk' : (a.risk === 'medium' ? ' medium-risk' : '');
    const tag = status === 'pending' ? (auto ? '即将自动执行' : '待确认') : status === 'running' ? '执行中…' : status === 'done' ? '已执行' : status === 'error' ? '执行失败' : '已忽略';
    const result = a.result ? '<div class="ai-action-result ' + (status === 'error' ? 'bad' : (status === 'done' ? 'ok' : '')) + '">' + esc(a.result) + '</div>' : '';
    return '<div class="ai-action-card' + risk + '">'
      + '<div class="ai-action-head"><span class="ai-action-tag">' + tag + '</span><span>' + (auto ? '自动执行' : '操作需确认') + '</span></div>'
      + '<div class="ai-action-summary">' + esc(a.summary || a.type) + '</div>'
      + result + '</div>';
  }).join('');
  const confirm = !auto && pending.length
    ? '<div class="ai-action-buttons ai-action-group"><button class="btn primary sm" data-ai-run-all="1" data-mi="' + mi + '" type="button">确认执行全部（' + pending.length + ' 项）</button><button class="btn ghost sm" data-ai-dismiss-all="1" data-mi="' + mi + '" type="button">忽略</button></div>'
    : '';
  const autoNote = auto && pending.length ? '<div class="field-note" style="margin-top:2px">AI 自动执行模式：无需确认。</div>' : '';
  return '<div class="ai-actions">' + cards + confirm + autoNote + '</div>';
}
function renderAIChat() {
  ensureAIChat();
  const box = $('#aiChatMessages');
  if (!box) return;
  box.innerHTML = state.aiChat.map((m, mi) => {
    if (m.typing) return '<div class="ai-msg assistant"><div class="ai-bubble"><span class="ai-typing"><i></i><i></i><i></i> 思考中</span></div></div>';
    const meta = m.role === 'user' ? '你' : 'AI';
    return '<div class="ai-msg ' + (m.role === 'user' ? 'user' : 'assistant') + (m.error ? ' error' : '') + '">'
      + '<div class="ai-bubble">' + esc(m.content) + '</div>'
      + renderAIActionCards(m, mi)
      + '<div class="ai-meta">' + meta + (m.time ? ' · ' + esc(m.time) : '') + '</div></div>';
  }).join('');
  box.scrollTop = box.scrollHeight;
}
async function refreshAIChatStatus() {
  const box = $('#aiChatStatus');
  if (!box) return;
  try {
    const d = await getJSON('/api/ai/status');
    state.aiStatus = d;
    if (d.config.enabled && d.config.hasApiKey) box.textContent = (aiActionMode() === 'auto' ? 'AI 自动执行 · ' : '可操作（确认一次）· ') + (d.config.model || 'AI');
    else if (d.config.enabled) box.textContent = '只读 · 已开启，但缺少 API Key';
    else box.textContent = '只读 · AI 未开启（可先问，会提示配置）';
  } catch (e) { box.textContent = '只读 · AI 状态读取失败'; }
}
function setAIChatOpen(open) {
  const chat = $('#aiChat');
  const fab = $('#aiFab');
  if (!chat || !fab) return;
  state.aiChatOpen = !!open;
  chat.hidden = !open;
  fab.classList.toggle('open', !!open);
  fab.setAttribute('aria-expanded', String(!!open));
  if (open) {
    if (state.aiPetSleeping) petWake();
    syncAIActionModeButtons();
    renderAIChat();
    refreshAIChatStatus();
    playPetAnim('happy', { once: true, next: 'idle' });
    showPetBubble('我在', 1400);
    schedulePetSleep();
    setTimeout(() => { const input = $('#aiChatInput'); if (input) input.focus(); }, 40);
  } else {
    playPetAnim('idle');
    schedulePetSleep();
  }
}
async function sendAIChat(text) {
  const value = String(text == null ? ($('#aiChatInput') ? $('#aiChatInput').value : '') : text).trim();
  if (!value || state.aiChatBusy) return;
  ensureAIChat();
  const prior = state.aiChat.filter((m) => !m.typing && !m.welcome).slice(-12).map((m) => ({ role: m.role, content: m.content }));
  state.aiChat.push({ role: 'user', content: value, time: chatTime() });
  if ($('#aiChatInput')) $('#aiChatInput').value = '';
  state.aiChatBusy = true;
  const send = $('#aiChatSend');
  if (send) send.disabled = true;
  petThinking('让我看看…');
  renderAIChat();
  const typing = { role: 'assistant', typing: true };
  state.aiChat.push(typing);
  renderAIChat();
  try {
    const d = await postJSON('/api/ai/action', { question: value, history: prior });
    state.aiChat = state.aiChat.filter((m) => m !== typing);
    const actions = Array.isArray(d.actions) ? d.actions.map((a) => ({ ...a, status: 'pending' })) : [];
    const autoRun = actions.length > 0 && aiActionMode() === 'auto';
    state.aiChat.push({ role: 'assistant', content: d.answer || '(空回答)', time: chatTime(), actions, autoRun });
    petReply();
    if (autoRun) setTimeout(() => executeAIChatActions(state.aiChat.length - 1), 180);
  } catch (e) {
    state.aiChat = state.aiChat.filter((m) => m !== typing);
    state.aiChat.push({ role: 'assistant', content: '请求失败：' + e.message + '\n\n请到「配置 AI」检查 Base URL、模型和 API Key。', time: chatTime(), error: true });
    petError();
  } finally {
    state.aiChatBusy = false;
    if (send) send.disabled = false;
    saveAIChat();
    renderAIChat();
    const input = $('#aiChatInput'); if (input) input.focus();
  }
}
async function executeAIChatActions(mi) {
  ensureAIChat();
  const m = state.aiChat[mi];
  if (!m || !Array.isArray(m.actions) || state.aiActionBusy) return;
  const pending = m.actions.filter((a) => a.status === 'pending');
  if (!pending.length) return;
  state.aiActionBusy = true;
  petThinking('正在处理…');
  let okCount = 0;
  let lastError = '';
  for (const a of pending) {
    a.status = 'running';
    renderAIChat();
    try {
      const d = await postJSON('/api/ai/execute', { action: { type: a.type, args: a.args || {} } });
      let result = d.summary || a.summary || '已执行';
      if (d.result && d.result.started) result += '（已开始）';
      if (d.result && d.result.count != null) result += '，今天共 ' + d.result.count + ' 条';
      a.status = 'done';
      a.result = result;
      okCount += 1;
    } catch (e) {
      a.status = 'error';
      a.result = '失败：' + e.message;
      lastError = e.message;
    }
  }
  state.aiActionBusy = false;
  if (okCount) petReply(); else if (lastError) petError();
  saveAIChat();
  renderAIChat();
  if (okCount) {
    toast('已执行 ' + okCount + ' 项 AI 操作', 'ok');
    await loadHome();
    if (state.view === 'config') await loadConfigPage();
    if (pending.some((a) => a.type === 'send_now')) setTimeout(() => pollSendJob(), 400);
    if (pending.some((a) => a.type === 'refresh_session')) setTimeout(refreshAIChatStatus, 8000);
  }
  if (lastError) toast('部分操作失败：' + lastError, 'bad');
}
function dismissAIChatActions(mi) {
  const m = state.aiChat[mi];
  if (!m || !Array.isArray(m.actions)) return;
  let changed = false;
  m.actions.forEach((a) => { if (a.status === 'pending') { a.status = 'dismissed'; a.result = '已忽略，不会执行。'; changed = true; } });
  if (changed) { saveAIChat(); renderAIChat(); }
}

const AI_MASCOT_SVG = `
<svg class="ai-mascot" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
  <g class="mascot-halo" fill="none" stroke="#ffd76a" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="2.5 3.5" opacity=".9">
    <ellipse cx="32" cy="9.5" rx="12.5" ry="3.2"/>
  </g>
  <g class="mascot-wing left">
    <path d="M18 31 C10 26 6.5 18 11.5 16.5 C16 20 20 25 22 31 Z" fill="#c9f3ff" stroke="#74c7e8" stroke-width="1"/>
    <path d="M13 22 L17.5 26 M11.5 19.5 L15.5 23.5" fill="none" stroke="#74c7e8" stroke-width="1" stroke-linecap="round"/>
  </g>
  <g class="mascot-wing right">
    <path d="M46 31 C54 26 57.5 18 52.5 16.5 C48 20 44 25 42 31 Z" fill="#c9f3ff" stroke="#74c7e8" stroke-width="1"/>
    <path d="M51 22 L46.5 26 M52.5 19.5 L48.5 23.5" fill="none" stroke="#74c7e8" stroke-width="1" stroke-linecap="round"/>
  </g>
  <g class="mascot-bob">
    <path d="M18 27 C16 13 48 9 47 27 L46 43 C41 49 23 49 18 43 Z" fill="#5d8ff1"/>
    <circle cx="32" cy="31" r="12.5" fill="#ffe7d9"/>
    <path d="M19 26 C21 16 43 14 46 26 C42 22 39 22 36 24 C33 19 27 20 25 25 C23 22 21 24 19 26Z" fill="#4f7fe0"/>
    <path d="M19 26 C17 32 18 39 21 44 L24 41 C22 36 22 31 23 27Z" fill="#4f7fe0"/>
    <path d="M45 26 C47 32 46 39 43 44 L40 41 C42 36 42 31 41 27Z" fill="#4f7fe0"/>
    <path d="M31 17 C30 13 34 11 35 14 C36 16 34 18 32 20Z" fill="#75a7ff"/>
    <g class="mascot-eye">
      <ellipse cx="26.8" cy="32" rx="2.9" ry="4" fill="#173b6d"/>
      <circle cx="27.7" cy="30.5" r="1.1" fill="#fff"/>
      <circle cx="25.8" cy="33.4" r=".55" fill="#8edfff"/>
    </g>
    <g class="mascot-eye">
      <ellipse cx="37.2" cy="32" rx="2.9" ry="4" fill="#173b6d"/>
      <circle cx="38.1" cy="30.5" r="1.1" fill="#fff"/>
      <circle cx="36.2" cy="33.4" r=".55" fill="#8edfff"/>
    </g>
    <path d="M30 38.5 Q32 40 34 38.5" fill="none" stroke="#b96b7a" stroke-width="1" stroke-linecap="round"/>
    <ellipse cx="23" cy="37" rx="2" ry="1.1" fill="#ffb9c7" opacity=".65"/>
    <ellipse cx="41" cy="37" rx="2" ry="1.1" fill="#ffb9c7" opacity=".65"/>
    <path d="M24 43 L32 48 L40 43 L43 50 L21 50 Z" fill="#eef8ff" stroke="#a9d8f0" stroke-width=".8"/>
    <path d="M32 48 L32 51" stroke="#7fb7d6" stroke-width=".8"/>
  </g>
  <g class="mascot-note n1" fill="#ffd76a">
    <ellipse cx="48" cy="25" rx="2.6" ry="1.8" transform="rotate(-16 48 25)"/>
    <path d="M50.4 24.4 L50.4 18.2 L53.4 17.4 L53.4 19.2 L51.6 19.8 L51.6 24.2 Z"/>
  </g>
  <g class="mascot-note n2" fill="#ffd76a">
    <ellipse cx="13" cy="34" rx="2" ry="1.4" transform="rotate(-18 13 34)"/>
    <path d="M14.8 33.5 L14.8 28.8 L17 28.2 L17 29.7 L15.7 30.1 L15.7 33.3 Z"/>
  </g>
  <g class="mascot-spark s1" fill="#fff" opacity=".8"><circle cx="49" cy="38" r="1"/></g>
  <g class="mascot-spark s2" fill="#fff" opacity=".65"><circle cx="15" cy="40" r=".8"/></g>
</svg>`;
function mountAIMascot() {
  $$('[data-ai-mascot]').forEach((el) => { if (!el.querySelector('svg')) el.innerHTML = AI_MASCOT_SVG; });
}
function bindAIChat() {
  mountAIMascot();
  ensureAIChat();
  const fab = $('#aiFab');
  const chat = $('#aiChat');
  if (!fab || !chat) return;
  initAIPet();
  $('#aiChatClose').onclick = () => { setAIChatOpen(false); fab.focus(); };
  $('#aiChatClear').onclick = () => {
    state.aiChat = [chatWelcome()];
    saveAIChat(); renderAIChat();
    const input = $('#aiChatInput'); if (input) input.focus();
  };
  $('#aiChatMessages').addEventListener('click', (e) => {
    const run = e.target.closest('[data-ai-run-all]');
    if (run) { executeAIChatActions(Number(run.dataset.mi)); return; }
    const dis = e.target.closest('[data-ai-dismiss-all]');
    if (dis) dismissAIChatActions(Number(dis.dataset.mi));
  });
  $$('#aiActionModeSeg button').forEach((b) => b.addEventListener('click', () => setAIActionMode(b.dataset.aiActionMode)));
  syncAIActionModeButtons();
  $('#aiChatForm').addEventListener('submit', (e) => { e.preventDefault(); sendAIChat(); });
  $('#aiChatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAIChat(); }
  });
  $$('#aiChatSuggestions [data-ai-prompt]').forEach((b) => b.addEventListener('click', () => sendAIChat(b.dataset.aiPrompt)));
  $('#aiChatConfig').onclick = () => {
    setAIChatOpen(false);
    state.configTab = 'ai';
    navigate('config');
    setTimeout(() => {
      activateConfigTab('ai', { scroll: true });
      const first = document.querySelector('#sec-ai details');
      if (first) first.open = true;
    }, 120);
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.aiChatOpen) { setAIChatOpen(false); fab.focus(); }
    if (e.key === 'Escape' && $('#poolPanel') && !$('#poolPanel').hidden) togglePoolPanel(false);
  });
}
function collectDatabase() {
  const driver = $('#db_driver').value;
  return {
    driver,
    sqliteFile: $('#db_sqlite').value.trim(),
    host: $('#db_host').value.trim(),
    port: $('#db_port').value.trim() ? Number($('#db_port').value) : undefined,
    database: $('#db_name').value.trim(),
    user: $('#db_user').value.trim(),
    password: $('#db_password').value,
    ssl: $('#db_ssl').value === 'true',
    url: $('#db_url').value.trim(),
  };
}
async function loadDatabase() {
  try {
    const d = await getJSON('/api/database');
    state.database = d;
    const label = d.active === 'sqlite' ? 'SQLite' : d.active === 'postgres' ? 'PostgreSQL' : 'MySQL';
    $('#dbPill').textContent = label + (d.restartRequired ? ' · 待重启' : '');
    $('#dbPill').className = 'pill ' + (d.restartRequired ? 'warn' : 'ok');
    $('#db_driver').value = d.config.driver || 'sqlite';
    $('#db_sqlite').value = d.config.sqliteFile || '';
    $('#db_host').value = d.config.host || '';
    $('#db_port').value = d.config.port || '';
    $('#db_name').value = d.config.database || '';
    $('#db_user').value = d.config.user || '';
    $('#db_password').value = '';
    $('#db_ssl').value = d.config.ssl ? 'true' : 'false';
    $('#db_url').value = '';
    $('#db_url').placeholder = d.config.hasUrl
      ? ('已保存：' + (d.config.urlMasked || '连接串') + '（留空表示不修改）')
      : 'postgres://user:pass@host/db';
    if ($('#db_clear_url')) $('#db_clear_url').hidden = !d.config.hasUrl;
    $('#dbMsg').textContent = d.restartRequired
      ? '已保存为 ' + (d.config.driver || '') + '，但当前进程仍在使用 ' + d.active + '；重启应用/服务后生效。'
      : '当前使用 ' + label + '。密码只存在本机 0600 文件，不会回显。';
    $('#db_driver').dispatchEvent(new Event('change'));
  } catch (e) { $('#dbMsg').textContent = '数据库状态读取失败：' + e.message; }
}
async function clearDatabaseUrl() {
  const msg = $('#dbMsg');
  msg.textContent = '清除连接串中…';
  try {
    await postJSON('/api/database', { ...collectDatabase(), url: '', clearUrl: true });
    toast('已清除保存的连接串', 'ok');
    await loadDatabase();
  } catch (e) { msg.textContent = '清除失败：' + e.message; toast('清除失败：' + e.message, 'bad'); }
}
async function saveDatabase() {
  const msg = $('#dbMsg');
  msg.textContent = '保存中…';
  try {
    const d = await postJSON('/api/database', collectDatabase());
    $('#db_password').value = '';
    msg.textContent = d.restartRequired
      ? '已保存；重启应用/服务后切换到 ' + d.config.driver + '。'
      : '已保存，当前使用 ' + d.active + '。';
    toast(d.restartRequired ? '数据库配置已保存，需重启生效' : '数据库配置已保存', 'ok');
    await loadDatabase();
  } catch (e) { msg.textContent = '保存失败：' + e.message; }
}
async function testDatabase() {
  const msg = $('#dbMsg');
  msg.textContent = '测试中…';
  try {
    const d = await postJSON('/api/database/test', collectDatabase());
    msg.textContent = '连接成功：' + (d.detail || d.driver);
    toast('数据库连接成功', 'ok');
  } catch (e) { msg.textContent = '连接失败：' + e.message; toast('数据库连接失败', 'bad'); }
}
async function loadCfgEvents() {
  try {
    const d = await getJSON('/api/events?limit=8');
    $('#cfgEvents').innerHTML = renderEvents(d.events || []);
  } catch (e) { /* ignore */ }
}

/* ---------------- records ---------------- */
function recordsQueryParams() {
  const f = state.records;
  const params = new URLSearchParams();
  params.set('page', String(f.page || 1));
  params.set('pageSize', String(f.pageSize || 20));
  if (f.search.trim()) params.set('q', f.search.trim());
  if (f.bucket) params.set('bucket', f.bucket);
  if (f.result) params.set('result', f.result);
  return params.toString();
}
function renderRecords() {
  const r = state.recordsPage || {};
  const rows = Array.isArray(r.items) ? r.items : [];
  const f = state.records;
  const totalPages = Math.max(1, Number(r.totalPages) || 1);
  f.page = Math.min(Math.max(1, Number(r.page) || f.page), totalPages);
  const allTotal = Number(r.allTotal) || 0;
  const filteredTotal = Number(r.total) || 0;
  $('#recTotal').textContent = '全部 ' + allTotal + ' 条';
  $('#recOk').textContent = '成功 ' + (Number(r.okCount) || 0);
  $('#recFail').textContent = '失败 ' + (Number(r.failCount) || 0);
  $('#recToday').textContent = '今日 ' + (Number(r.todayDone) || 0) + ' 条';
  const buckets = (Array.isArray(r.buckets) ? r.buckets : []).slice().sort((a, b) => a.localeCompare(b, 'zh'));
  const curBucket = f.bucket;
  $('#recBucket').innerHTML = '<option value="">全部分类</option>' + buckets.map((b) => '<option value="' + esc(b) + '"' + (b === curBucket ? ' selected' : '') + '>' + esc(b) + '</option>').join('');
  $('#recRows').innerHTML = rows.map((s) => {
    const full = s.toast || (s.ok ? '成功' : '失败');
    const result = !s.ok ? '失败' : (/自然分享/.test(full) ? '自然分享' : (/HTTP API/.test(full) ? 'API' : full));
    return '<tr>'
      + '<td class="muted">' + esc(s.local) + '</td>'
      + '<td><span class="tag">' + esc(s.bucket) + '</span></td>'
      + '<td class="title-cell" title="' + esc(s.title) + '">' + esc(s.title) + '</td>'
      + '<td class="muted" title="' + esc((s.author || '').replace(/^@/, '')) + '">' + esc((s.author || '').replace(/^@/, '')) + '</td>'
      + '<td class="muted">' + esc(s.friend || '-') + '</td>'
      + '<td class="muted">' + fmt(s.likes) + '</td>'
      + '<td class="' + (s.ok ? 'ok' : 'bad') + '" title="' + esc(full) + '">' + esc(result) + '</td>'
      + '<td>' + (s.shot ? '<a href="/shot/' + encodeURIComponent(s.shot) + '" target="_blank">查看</a>' : '<span class="muted">-</span>') + '</td>'
      + '</tr>';
  }).join('') || '<tr><td colspan="8" class="empty">' + (allTotal ? '没有符合筛选的记录' : '还没有发送记录') + '</td></tr>';
  $('#recPagerInfo').textContent = '第 ' + f.page + ' / ' + totalPages + ' 页 · ' + filteredTotal + ' 条';
  $('#recPrev').disabled = f.page <= 1;
  $('#recNext').disabled = f.page >= totalPages;
  return rows;
}
async function loadRecords() {
  try {
    const tasks = [
      getJSON('/api/records?' + recordsQueryParams()),
      loadRecEvents(),
    ];
    if (state.recordsTab === 'reads') tasks.push(loadReadRecords());
    const [rec] = await Promise.all(tasks);
    state.recordsPage = rec;
    renderRecords();
    renderSidebar();
  } catch (e) { toast('记录加载失败：' + e.message, 'bad'); }
}
function readRecordsQueryParams() {
  const f = state.readRecords;
  const params = new URLSearchParams();
  params.set('page', String(f.page || 1));
  params.set('pageSize', String(f.pageSize || 20));
  if (f.search.trim()) params.set('q', f.search.trim());
  if (f.kind) params.set('kind', f.kind);
  if (f.result) params.set('result', f.result);
  return params.toString();
}
function renderReadRecords() {
  const r = state.readRecordsPage || {};
  const rows = Array.isArray(r.items) ? r.items : [];
  const f = state.readRecords;
  const totalPages = Math.max(1, Number(r.totalPages) || 1);
  f.page = Math.min(Math.max(1, Number(r.page) || f.page), totalPages);
  const allTotal = Number(r.allTotal) || 0;
  const filteredTotal = Number(r.total) || 0;
  $('#readTotal').textContent = '全部 ' + allTotal + ' 条';
  $('#readOk').textContent = '成功 ' + (Number(r.okCount) || 0);
  $('#readFail').textContent = '失败 ' + (Number(r.failCount) || 0);
  $('#readToday').textContent = '今日 ' + (Number(r.todayCount) || 0) + ' 条';
  $('#readRows').innerHTML = rows.map((item) => {
    const detail = item.ok
      ? (item.conversationId
        ? ('会话 ' + item.conversationId)
        : (item.nextAt ? ('下次执行 ' + item.nextAt) : '已完成已读标记'))
      : (item.error || '标记失败');
    return '<tr>'
      + '<td class="muted">' + esc(item.local || '-') + '</td>'
      + '<td><span class="tag">' + esc(item.kindLabel || item.event) + '</span></td>'
      + '<td class="muted">' + esc(item.friendText || '-') + '</td>'
      + '<td class="title-cell" title="' + esc(detail) + '">' + esc(detail) + '</td>'
      + '<td class="' + (item.ok ? 'ok' : 'bad') + '">' + (item.ok ? '成功' : '失败') + '</td>'
      + '</tr>';
  }).join('') || '<tr><td colspan="5" class="empty">' + (allTotal ? '没有符合筛选的已读记录' : '还没有已读记录') + '</td></tr>';
  $('#readPagerInfo').textContent = '第 ' + f.page + ' / ' + totalPages + ' 页 · ' + filteredTotal + ' 条';
  $('#readPrev').disabled = f.page <= 1;
  $('#readNext').disabled = f.page >= totalPages;
}
async function loadReadRecords() {
  try {
    state.readRecordsPage = await getJSON('/api/read-records?' + readRecordsQueryParams());
    renderReadRecords();
  } catch (e) { toast('已读记录加载失败：' + e.message, 'bad'); }
}
function switchRecordsTab(tab) {
  state.recordsTab = tab === 'reads' ? 'reads' : 'sends';
  const isReads = state.recordsTab === 'reads';
  $$('#recViewTabs [data-rec-tab]').forEach((b) => {
    const on = b.dataset.recTab === state.recordsTab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  if ($('#recSendsPane')) $('#recSendsPane').hidden = isReads;
  if ($('#recReadsPane')) $('#recReadsPane').hidden = !isReads;
  if (isReads) loadReadRecords();
}
async function loadRecEvents() {
  try {
    const d = await getJSON('/api/events?limit=8');
    state.events = d.events || [];
    $('#recEvents').innerHTML = renderEvents(state.events);
  } catch (e) { /* ignore */ }
}
function exportCsv() {
  const a = document.createElement('a');
  a.href = '/api/records/export.csv?' + recordsQueryParams();
  a.download = 'heartbeat-sends-' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  toast('正在导出全部匹配记录…', 'ok');
}

/* ---------------- screen viewer ---------------- */
function screenRefresh() {
  if (document.hidden) return;
  const img = $('#screenImg');
  if (img && img.offsetParent !== null) img.src = '/api/screen?t=' + Date.now();
}
async function ensureBrowserForScreen() {
  try { await postJSON('/api/browser/start'); } catch (e) { /* browser may already be running */ }
}

function showScreen(show) {
  const card = $('#homeScreenCard');
  card.style.display = show ? '' : 'none';
  if (show) {
    ensureBrowserForScreen().then(() => {
      state.screenTimer = setInterval(screenRefresh, 2500);
      setTimeout(screenRefresh, 1800);
    });
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (state.screenTimer) {
    clearInterval(state.screenTimer); state.screenTimer = null;
  }
}
async function windowAction(show) {
  try {
    await postJSON('/api/window', { show });
    toast(show ? '浏览器窗口已移到台前' : '浏览器窗口已挪回屏幕外', 'ok');
    setTimeout(screenRefresh, 800);
  } catch (e) { toast('操作失败：' + e.message, 'bad'); }
}
async function clickScreen(ev) {
  const img = ev.target;
  const rect = img.getBoundingClientRect();
  const x = Math.round((ev.clientX - rect.left) * (img.naturalWidth / rect.width));
  const y = Math.round((ev.clientY - rect.top) * (img.naturalHeight / rect.height));
  try {
    await postJSON('/api/click', { x, y });
    toast('已点击 (' + x + ', ' + y + ')', 'ok', 1600);
    setTimeout(screenRefresh, 700);
  } catch (e) { toast('点击失败：' + e.message, 'bad'); }
}

/* ---------------- actions ---------------- */
async function control(action) {
  try {
    const out = await postJSON('/api/control', { action });
    if (action === 'pause' || action === 'resume') setEnabledState(action === 'resume');
    const label = { pause: '已暂停', resume: '已继续', restart: '服务已重启' }[action] || '已执行';
    toast(label + (out.restarted && out.restarted.ok ? '' : '（需手动重启调度）'), 'ok');
    await loadHome();
    if (state.view === 'accounts') await loadAccounts();
  } catch (e) { toast('操作失败：' + e.message, 'bad'); }
}

const tpState = {
  day: '',
  perSec: 30,
  points: [],
  viewMode: 'unified', // 'unified' | 'today' | 'rules'
  dirty: false,
  weekendMode: false,
  activeId: null,
  expandedId: null,
  draggingId: null,
  dragZoom: null,
  lockedZoom: null,
  animView: null,
  animRaf: 0,
  loupe: null,
  bandPopover: null,
  clampRange: true,
  snap5: false,
  panTimer: null,
  nextSeq: 1,
  draftBrush: null,
  pendingRuleRolls: new Map(),
  rulePreviewCache: new Map(),
  rulesSynced: false,
};
const tpPad = (n) => String(n).padStart(2, '0');
const tpNowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const tpToHm = (min) => {
  const m = Math.max(0, Math.min(1439, Math.round(min)));
  return tpPad(Math.floor(m / 60)) + ':' + tpPad(m % 60);
};
const tpDayStartMs = (day) => {
  const parts = String(day || localToday()).split('-').map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
};
const tpMinToMs = (day, min) => {
  const m = Math.max(0, Math.min(1439, Math.round(min)));
  return tpDayStartMs(day) + m * 60000;
};
const tpParseRange = (p) => {
  const a = p && p.from ? hhmmMin(p.from) : null;
  const b = p && p.to ? hhmmMin(p.to) : null;
  return (a !== null && b !== null && b > a) ? [a, b] : null;
};
const tpPointMin = (p) => {
  if (p && p.timeHm && hhmmMin(p.timeHm) !== null) return hhmmMin(p.timeHm);
  if (p && Number(p.startAt) > 0) {
    const d = new Date(Number(p.startAt));
    return d.getHours() * 60 + d.getMinutes();
  }
  return p && p.time ? (hhmmMin(p.time) ?? 0) : 0;
};
const tpView = () => tpState.animView || tpState.dragZoom || tpState.lockedZoom || { start: 0, end: 1440 };
function tpAnimateZoomTo(targetZoom, duration = 180) {
  if (tpState.animRaf) cancelAnimationFrame(tpState.animRaf);
  const from = { ...tpView() };
  tpState.lockedZoom = targetZoom;
  const to = targetZoom || { start: 0, end: 1440 };
  if (Math.abs(from.start - to.start) < 0.5 && Math.abs(from.end - to.end) < 0.5) {
    tpState.animView = null;
    renderTodayPlan();
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const ease = 1 - Math.pow(1 - p, 3);
    tpState.animView = {
      start: from.start + (to.start - from.start) * ease,
      end: from.end + (to.end - from.end) * ease,
    };
    if (p < 1) {
      tpRenderTimelineOnly();
      tpState.animRaf = requestAnimationFrame(step);
    } else {
      tpState.animView = null;
      tpState.animRaf = 0;
      renderTodayPlan();
    }
  };
  tpState.animRaf = requestAnimationFrame(step);
}
const tpEndHm = (p) => tpToHm(tpPointMin(p) + Math.ceil(((Number(p.count) || 1) * tpState.perSec) / 60));
const tpRandIn = (a, b) => a + Math.floor(Math.random() * Math.max(1, b - a + 1));
function tpSpreadMinutes(a, b, count, avoidSet = null) {
  const n = Math.max(1, Math.min(50, Math.round(Number(count) || 1)));
  if (a === null || b === null || b <= a) return [];
  const inset = (b - a >= 20 && (!avoidSet || avoidSet.size === 0)) ? Math.min(4, Math.floor((b - a) * 0.06)) : 0;
  const loA = (b - a - 2 * inset + 1) >= n ? (a + inset) : a;
  const hiB = (b - a - 2 * inset + 1) >= n ? (b - inset) : b;
  if (n === 1) {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const pick = tpRandIn(loA, hiB);
      if (!avoidSet || !avoidSet.has(pick)) return [pick];
    }
    return [tpRandIn(loA, hiB)];
  }
  const span = hiB - loA + 1;
  const mins = [];
  if (span >= n && (!avoidSet || avoidSet.size === 0)) {
    const step = span / n;
    for (let i = 0; i < n; i += 1) {
      const rawLo = Math.floor(loA + i * step);
      const rawHi = Math.floor(loA + (i + 1) * step) - 1;
      const prev = mins.length ? mins[mins.length - 1] + 1 : loA;
      const lo = Math.max(loA, prev, rawLo);
      const hi = Math.max(lo, Math.min(hiB - (n - 1 - i), rawHi));
      mins.push(tpRandIn(lo, hi));
    }
    return mins;
  }
  for (let i = 0; i < n; i += 1) {
    let pick = null;
    for (let attempt = 0; attempt < 18; attempt += 1) {
      const candidate = tpRandIn(loA, hiB);
      if (!mins.includes(candidate) && (!avoidSet || !avoidSet.has(candidate))) { pick = candidate; break; }
    }
    if (pick === null) pick = tpRandIn(loA, hiB);
    mins.push(pick);
  }
  return mins.sort((x, y) => x - y);
}
const tpGroupKey = (p) => {
  if (p && p.groupId) return String(p.groupId);
  if (p && p.spread && p.from && p.to) return 'r:' + p.from + '-' + p.to;
  return p ? String(p.id || '') : '';
};
function tpCollectBands(pts, excludeKey = null) {
  const map = new Map();
  (pts || []).forEach((p) => {
    if (!p || p.status === 'skipped' || p.status === 'aborted') return;
    const rng = tpParseRange(p);
    if (!rng) return;
    const key = tpGroupKey(p);
    if (excludeKey && key === excludeKey) return;
    if (!map.has(key)) {
      map.set(key, {
        key,
        from: p.from,
        to: p.to,
        a: rng[0],
        b: rng[1],
        pts: [],
        done: true,
        active: false,
        canResize: false,
        totalCount: 0,
      });
    }
    const g = map.get(key);
    g.pts.push(p);
    g.totalCount += Math.max(1, Number(p.count) || 1);
    if (p.status !== 'done') g.done = false;
    if (p.id === tpState.activeId || p.id === tpState.draggingId) g.active = true;
    if (p.status === 'pending' || p.isRuleOnly) g.canResize = true;
  });
  return Array.from(map.values()).sort((x, y) => x.a - y.a);
}
function tpFreeBoundsAt(anchorMin, excludeKey = null, minGap = 5) {
  const bands = tpCollectBands(tpActivePoints(), excludeKey);
  let left = 0;
  let right = 1439;
  bands.forEach((b) => {
    if (b.b <= anchorMin) left = Math.max(left, Math.min(1439, b.b + minGap));
    if (b.a >= anchorMin) right = Math.min(right, Math.max(0, b.a - minGap));
  });
  return [left, right];
}
function tpInsideBand(m, excludeKey = null) {
  return tpCollectBands(tpActivePoints(), excludeKey).find((b) => m >= b.a && m <= b.b) || null;
}
const tpOriginText = (p) => {
  if (p.origin === 'temp') return '今日临时加点';
  const rng = tpParseRange(p);
  const cur = tpPointMin(p);
  if (p.manual) {
    if (rng && (cur < rng[0] || cur > rng[1])) return '已调出原区间 ' + p.from + '–' + p.to;
    if (rng) return '手动微调 · 原 ' + p.from + '–' + p.to;
    return '手动微调 · 原 ' + (p.origTime || p.time || '');
  }
  if (p.origin === 'weekend' && rng) return '周末集中 · ' + p.from + '–' + p.to;
  if (rng) return '随机生成';
  return '固定时刻';
};
const tpLateInfo = (p) => {
  if (p.status !== 'pending') return null;
  const diff = tpNowMin() - tpPointMin(p);
  if (diff <= 0) return null;
  if (diff <= 30) return { cls: 'is-warn', text: '早于当前时间 ' + diff + ' 分钟（在 30 分钟宽限内，保存后将立即触发）' };
  return { cls: 'is-bad', text: '已过当前时间 ' + diff + ' 分钟，超出 30 分钟宽限期会被跳过' };
};
function tpAssignRuleIndices() {
  const rules = scheduleDraft().points;
  const pts = tpState.points;
  pts.forEach((p) => { delete p.ruleIdx; });
  const ruleKeys = rules.map((r) => (r.mode === 'random' ? ('r:' + r.from + '-' + r.to) : ('f:' + r.time)));
  const claimed = new Set();
  rules.forEach((r, idx) => {
    const rk = ruleKeys[idx];
    if (r.mode === 'random') {
      const group = pts.filter((p) => !claimed.has(p.id) && p.mode === 'random' && ('r:' + p.from + '-' + p.to) === rk);
      if (group.length === 1 && !group[0].spread && r.count > 1) {
        group[0].ruleIdx = idx;
        claimed.add(group[0].id);
        return;
      }
      if (group.length > 0) {
        const take = group.slice(0, r.count);
        take.forEach((p) => { p.ruleIdx = idx; claimed.add(p.id); });
      }
    } else {
      const hit = pts.find((p) => !claimed.has(p.id) && p.mode !== 'random' && ('f:' + (p.origTime || p.time)) === rk);
      if (hit) {
        hit.ruleIdx = idx;
        claimed.add(hit.id);
      }
    }
  });
}
function tpHasTodayDivergence() {
  if (tpState.weekendMode) return true;
  if (tpState.points.some((p) => p.origin === 'temp')) return true;
  const rules = scheduleDraft().points;
  if (!tpState.points.length) return !!tpState.dirty;
  // Count distinct logical rules represented in tpState.points
  const byRule = new Map();
  let unassigned = 0;
  tpState.points.forEach((p) => {
    if (p.ruleIdx == null) { unassigned += 1; return; }
    if (!byRule.has(p.ruleIdx)) byRule.set(p.ruleIdx, []);
    byRule.get(p.ruleIdx).push(p);
  });
  if (unassigned > 0 || byRule.size !== rules.length) return true;
  for (let i = 0; i < rules.length; i += 1) {
    const grp = byRule.get(i) || [];
    const total = grp.reduce((n, p) => n + (Number(p.count) || 1), 0);
    if (total !== rules[i].count) return true;
  }
  return false;
}
function tpActivePoints() {
  if (tpState.viewMode === 'rules') {
    const day = tpState.day || localToday();
    return scheduleDraft().points.map((r, idx) => {
      const rng = tpParseRange(r);
      const mid = rng ? Math.round((rng[0] + rng[1]) / 2) : (hhmmMin(r.time) ?? 540);
      return {
        id: 'rule_' + idx,
        groupId: rng ? ('r:' + r.from + '-' + r.to + '#' + idx) : '',
        ruleIdx: idx,
        isRuleOnly: true,
        mode: r.mode,
        spread: r.mode === 'random',
        origin: r.mode === 'random' ? 'random' : 'fixed',
        from: r.from || '',
        to: r.to || '',
        time: r.time || '',
        timeHm: r.mode === 'random' ? '' : (r.time || tpToHm(mid)),
        startAt: tpMinToMs(day, r.mode === 'fixed' ? (hhmmMin(r.time) ?? 540) : mid),
        count: r.count,
        status: 'pending',
        sent: 0,
        manual: false,
      };
    });
  }
  return tpState.points;
}
function tpAnchoredZoom(p, startMin, curView) {
  const curSpan = curView.end - curView.start;
  if (curSpan <= 360) return { start: curView.start, end: curView.end };
  const ratio = (startMin - curView.start) / curSpan;
  const rng = tpParseRange(p);
  let desiredSpan = 180;
  if (rng) {
    const rngLen = rng[1] - rng[0];
    const padLeft = ratio > 0.05 ? (startMin - rng[0] + 20) / ratio : 180;
    const padRight = ratio < 0.95 ? (rng[1] - startMin + 20) / (1 - ratio) : 180;
    desiredSpan = Math.max(rngLen + 40, Math.min(420, Math.max(180, Math.max(padLeft, padRight))));
  }
  const start = Math.max(0, startMin - ratio * desiredSpan);
  const end = Math.min(1440, start + desiredSpan);
  return { start, end };
}
function tpLockedZoomForRange(fromHm, toHm, fallbackMin = null) {
  const a = hhmmMin(fromHm);
  const b = hhmmMin(toHm);
  if (a !== null && b !== null && b > a) {
    const pad = Math.max(15, Math.round((b - a) * 0.16));
    return { start: Math.max(0, a - pad), end: Math.min(1440, b + pad), label: fromHm + '–' + toHm };
  }
  const m = fallbackMin != null ? fallbackMin : 540;
  return { start: Math.max(0, m - 90), end: Math.min(1440, m + 90), label: tpToHm(m) + ' 附近' };
}
function tpLockedZoomFor(p) {
  if (p && p.from && p.to) return tpLockedZoomForRange(p.from, p.to, tpPointMin(p));
  return tpLockedZoomForRange('', '', tpPointMin(p));
}
function tpSnapMin(rawMin, p, snap5) {
  const step = snap5 ? 5 : 1;
  let m = Math.round(rawMin / step) * step;
  m = Math.max(0, Math.min(1439, m));
  const rng = tpParseRange(p);
  if (rng) {
    if (tpState.clampRange || p.spread) {
      m = Math.max(rng[0], Math.min(rng[1], m));
    } else {
      if (Math.abs(m - rng[0]) <= 3) m = rng[0];
      else if (Math.abs(m - rng[1]) <= 3) m = rng[1];
    }
  }
  return m;
}
function tpSnapIntervalMin(rawMin, shiftKey) {
  const span = tpView().end - tpView().start;
  const step = (shiftKey || span <= 360) ? 5 : 15;
  return Math.max(0, Math.min(1439, Math.round(rawMin / step) * step));
}
function tpStopEdgePan() {
  if (tpState.panTimer) { clearInterval(tpState.panTimer); tpState.panTimer = null; }
}
function tpHydrate(planData, opts = {}) {
  if (!planData || !Array.isArray(planData.points)) return;
  tpState.day = planData.day || localToday();
  tpState.perSec = Math.max(1, Number(planData.perSec) || 30);
  tpState.weekendMode = !!planData.weekendMode;
  tpState.draftBrush = null;
  tpState.points = planData.points.map((p, idx) => ({
    ...p,
    id: String(p.id || ('pt_' + idx)),
    groupId: p.groupId || (p.spread && p.from && p.to ? ('r:' + p.from + '-' + p.to) : ''),
    spread: !!p.spread,
    timeHm: p.timeHm || tpToHm(tpPointMin(p)),
    startAt: Number(p.startAt) || tpMinToMs(tpState.day, tpPointMin(p)),
    count: Math.max(1, Number(p.count) || 1),
    sent: Math.max(0, Number(p.sent) || 0),
  }));
  tpAssignRuleIndices();
  tpState.dirty = !!opts.dirty;
  tpState.rulesSynced = false;
  const diverged = tpHasTodayDivergence();
  if (!opts.keepViewMode) {
    tpState.viewMode = diverged ? 'today' : 'unified';
  } else if (!diverged && tpState.viewMode !== 'unified') {
    tpState.viewMode = 'unified';
  }
  if (tpState.lockedZoom && !tpActivePoints().some((p) => p.status === 'pending')) tpState.lockedZoom = null;
  renderTodayPlan();
  updateDirtyBar();
}
function tpSyncFromRules() {
  // Schedule timeline now lives in the unified multi-friend swimlane view inside Home -> 02 排班与待发视频.
}
function tpRulePreviewDotsFor(r) {
  const rng = tpParseRange(r);
  if (!rng) return [];
  const cnt = Math.max(1, Math.min(50, Number(r.count) || 1));
  const key = r.from + '-' + r.to + '#' + cnt;
  let mins = tpState.rulePreviewCache.get(key);
  if (!mins || mins.length !== cnt) {
    mins = tpSpreadMinutes(rng[0], rng[1], cnt);
    tpState.rulePreviewCache.set(key, mins);
  }
  return mins.map((m, i) => ({
    id: 'prev_' + r.id + '_' + i,
    groupId: r.groupId,
    isPreview: true,
    mode: 'random',
    from: r.from,
    to: r.to,
    timeHm: tpToHm(m),
    startAt: tpMinToMs(tpState.day || localToday(), m),
    count: 1,
    sent: 0,
    status: 'pending',
  }));
}
function tpRenderLoupe() {
  const el = $('#tpLoupe');
  if (!el) return;
  const l = tpState.loupe;
  if (!l || !l.point) { el.hidden = true; el.innerHTML = ''; return; }
  const curMin = tpPointMin(l.point);
  const winA = Math.max(0, Math.min(1440 - 60, l.centerMin - 30));
  const winB = winA + 60;
  const pct = (m) => ((m - winA) / 60) * 100;
  el.style.left = Math.max(16, Math.min(84, Number(l.leftPct) || 50)).toFixed(1) + '%';
  el.hidden = false;

  let ticks = '';
  for (let m = Math.ceil(winA / 5) * 5; m <= winB; m += 5) {
    const major = m % 15 === 0;
    const p = pct(m);
    ticks += '<div class="tp-loupe-tick ' + (major ? 'is-major' : 'is-minor') + '" style="left:' + p.toFixed(1) + '%"></div>';
    if (major && p >= 10 && p <= 90) {
      ticks += '<span class="tp-loupe-lbl" style="left:' + p.toFixed(1) + '%">' + tpToHm(m) + '</span>';
    }
  }
  let dots = '';
  (l.neighbors || []).forEach((pt) => {
    const pm = tpPointMin(pt);
    if (pm < winA || pm > winB) return;
    const isCur = pt.id === l.point.id;
    dots += '<div class="tp-loupe-dot' + (isCur ? ' is-cur' : '') + '" style="left:' + pct(pm).toFixed(1) + '%"></div>';
  });
  el.innerHTML = '<div class="tp-loupe-head"><span>精细微调放大镜（1分钟精度）</span><span class="tp-loupe-time">' + esc(tpToHm(curMin)) + '</span></div>'
    + '<div class="tp-loupe-track">' + ticks + dots + '</div>';
}
function tpRenderDraftPopover() {
  const pop = $('#tpDraftPopover');
  if (!pop) return;
  const d = tpState.draftBrush;
  const bp = tpState.bandPopover;
  if (!d && !bp) {
    pop.hidden = true;
    pop.innerHTML = '';
    return;
  }
  if (bp) {
    const pts = tpActivePoints();
    const groupPts = pts.filter((x) => tpGroupKey(x) === bp.bandKey);
    const rep = groupPts[0];
    const rng = tpParseRange(rep);
    if (!rep || !rng) { tpState.bandPopover = null; pop.hidden = true; pop.innerHTML = ''; return; }
    const totalCnt = groupPts.reduce((n, x) => n + (Number(x.count) || 1), 0);
    const leftPct = Math.max(18, Math.min(82, Number(bp.anchorPct) || 50));
    const zoomedOn = !!(tpState.lockedZoom && tpState.lockedZoom.label === (rep.from + '–' + rep.to));
    const canReroll = !rep.isRuleOnly && groupPts.some((x) => x.status === 'pending');
    const canDel = !rep.isRuleOnly ? groupPts.every((x) => x.status !== 'done' && x.status !== 'running' && x.status !== 'aborted') : ($$('#schedulePoints .schedrow').length > 1);
    pop.style.left = leftPct.toFixed(1) + '%';
    pop.hidden = false;
    pop.innerHTML = '<div class="tp-draft-head">'
      + '<span class="tp-draft-title">编辑该时段</span>'
      + '<span class="tp-draft-range">' + esc(spanDurationText(rep.from, rep.to)) + '</span>'
      + '</div>'
      + '<div class="tp-draft-cnt" style="gap:6px">'
      + '<input id="tpBandPopFrom" type="time" value="' + esc(rep.from) + '" style="flex:1;padding:4px 7px;font-size:12px">'
      + '<span class="muted">至</span>'
      + '<input id="tpBandPopTo" type="time" value="' + esc(rep.to) + '" style="flex:1;padding:4px 7px;font-size:12px">'
      + '</div>'
      + '<div class="tp-draft-cnt">'
      + '<label>发送次数</label>'
      + '<div class="sched-stepper">'
      + '<button class="sched-step-btn" type="button" id="tpBandPopDec"' + (totalCnt <= 1 ? ' disabled' : '') + '>−</button>'
      + '<input type="number" min="1" max="50" value="' + totalCnt + '" readonly>'
      + '<span class="sched-step-unit">次</span>'
      + '<button class="sched-step-btn" type="button" id="tpBandPopInc"' + (totalCnt >= 50 ? ' disabled' : '') + '>+</button>'
      + '</div></div>'
      + '<div class="tp-draft-foot">'
      + (canReroll ? '<button class="btn soft sm" type="button" id="tpBandPopReroll">重随时间</button>' : '')
      + '<button class="btn ghost sm" type="button" id="tpBandPopZoom">' + (zoomedOn ? '退出放大' : '放大微调') + '</button>'
      + (canDel ? '<button class="btn danger sm" type="button" id="tpBandPopDel">删除</button>' : '')
      + '</div>';
    return;
  }
  const leftPct = Math.max(18, Math.min(82, Number(d.anchorPct) || 50));
  pop.style.left = leftPct.toFixed(1) + '%';
  pop.hidden = false;
  const presets = [2, 3, 5, 6, 8];
  const curCnt = Math.max(1, Math.min(50, Math.round(Number(d.count) || 6)));
  pop.innerHTML = '<div class="tp-draft-head">'
    + '<span class="tp-draft-title">设置该区间发送次数</span>'
    + '<span class="tp-draft-range">' + esc(d.fromHm + '–' + d.toHm) + '（' + esc(spanDurationText(d.fromHm, d.toHm)) + '）</span>'
    + '</div>'
    + '<div class="tp-draft-quick">'
    + presets.map((n) => '<button type="button" data-draft-q="' + n + '"' + (curCnt === n ? ' class="on"' : '') + '>' + n + '次</button>').join('')
    + '</div>'
    + '<div class="tp-draft-cnt">'
    + '<label for="tpDraftCount">随机生成时间点数</label>'
    + '<div class="sched-stepper">'
    + '<button class="sched-step-btn" type="button" id="tpDraftDec" aria-label="减少次数">−</button>'
    + '<input id="tpDraftCount" type="number" min="1" max="50" value="' + curCnt + '" aria-label="随机发送次数">'
    + '<span class="sched-step-unit">次</span>'
    + '<button class="sched-step-btn" type="button" id="tpDraftInc" aria-label="增加次数">+</button>'
    + '</div></div>'
    + '<div class="tp-draft-foot">'
    + '<button class="btn ghost sm" type="button" id="tpDraftCancel">取消</button>'
    + '<button class="btn primary sm" type="button" id="tpDraftConfirm">生成 ' + curCnt + ' 个随机时间</button>'
    + '</div>';
}
function tpRenderTimelineOnly() {
  const box = $('#tpTimelineBox');
  const track = $('#tpTrack');
  const ruler = $('#tpRuler');
  const zoomStatus = $('#tpZoomStatus');
  if (!box || !track || !ruler) return;
  const view = tpView();
  const span = view.end - view.start;
  const isZoomed = span < 1439;
  const factor = (1440 / span).toFixed(1).replace(/\.0$/, '');
  const pctOf = (m) => ((m - view.start) / span) * 100;
  box.classList.toggle('is-zoomed', isZoomed);

  const pts = tpActivePoints();
  if (zoomStatus) {
    if (isZoomed) {
      zoomStatus.innerHTML = '<span class="pill blue">局部缩放 ' + factor + '× · ' + tpToHm(view.start) + '–' + tpToHm(view.end) + '</span><button type="button" class="tp-zoom-btn" id="tpResetZoom">返回全天 24h</button>';
    } else {
      zoomStatus.innerHTML = '<span class="pill">全天 00:00–24:00</span><span>滚轮 / 双击蓝块可丝滑缩放；拖动蓝块平移、单击编辑，拖圆点呼出 1 分钟精度放大镜</span>';
    }
  }

  const narrowTrack = (track.clientWidth || window.innerWidth) < 420;
  let stepMin = narrowTrack ? 360 : 180;
  let subStepMin = narrowTrack ? 120 : 60;
  if (span <= 180) { stepMin = narrowTrack ? 60 : 30; subStepMin = 15; }
  else if (span <= 360) { stepMin = narrowTrack ? 120 : 60; subStepMin = 30; }
  else if (span <= 720) { stepMin = narrowTrack ? 180 : 120; subStepMin = narrowTrack ? 60 : 30; }

  let gridHtml = '';
  let rulerHtml = '';
  const firstSub = Math.ceil(view.start / subStepMin) * subStepMin;
  for (let m = firstSub; m <= view.end; m += subStepMin) {
    const pct = pctOf(m);
    if (pct < 0 || pct > 100) continue;
    const major = m % stepMin === 0;
    gridHtml += '<div class="tp-grid-line' + (major ? '' : ' is-minor') + '" style="left:' + pct.toFixed(2) + '%"></div>';
    if (major && pct >= 3 && pct <= 97) {
      rulerHtml += '<span style="left:' + pct.toFixed(2) + '%;transform:translateX(-50%)">' + tpToHm(m) + '</span>';
    }
  }
  if (isZoomed) {
    rulerHtml += '<span style="left:0;color:var(--txt);font-weight:600">' + tpToHm(view.start) + '</span>';
    rulerHtml += '<span style="right:0;color:var(--txt);font-weight:600">' + tpToHm(view.end) + '</span>';
  } else {
    rulerHtml += '<span style="left:0">00:00</span><span style="right:0">24:00</span>';
  }
  ruler.innerHTML = rulerHtml;

  // Deduplicate intervals by groupKey so spread points render 1 clean band per interval
  const bands = tpCollectBands(pts);
  let bandsHtml = '';
  bands.forEach((b) => {
    const visA = Math.max(view.start, b.a);
    const visB = Math.min(view.end, b.b);
    if (visB <= visA) return;
    const left = pctOf(visA);
    const width = ((visB - visA) / span) * 100;
    const cls = (b.done ? ' is-done' : (b.active ? ' is-active' : '')) + (b.canResize ? ' is-movable' : '');
    const repId = b.pts[0] ? b.pts[0].id : '';
    const bandLabel = narrowTrack
      ? (width > 24 ? (esc(b.from + '–' + b.to) + ' · ' + b.totalCount + '次') : (width > 10 ? (b.totalCount + '次') : ''))
      : (width > 8 ? (esc(b.from + '–' + b.to) + ' · ' + b.totalCount + '次') : (width > 4 ? (b.totalCount + '次') : ''));
    bandsHtml += '<div class="tp-band' + cls + '" data-tp-band="' + esc(b.key) + '" data-tp-band-id="' + esc(repId) + '" style="left:' + left.toFixed(2) + '%;width:' + width.toFixed(2) + '%"' + (b.canResize ? ' title="拖动可整体移动时段，拖动左右边缘调整起止，点击可放大"' : '') + '>'
      + (b.canResize && b.a >= view.start ? '<span class="tp-band-edge is-left" data-tp-edge="left" data-tp-band-key="' + esc(b.key) + '" data-tp-band-id="' + esc(repId) + '" title="拖动调整区间开始时间"></span>' : '')
      + (b.canResize && b.b <= view.end ? '<span class="tp-band-edge is-right" data-tp-edge="right" data-tp-band-key="' + esc(b.key) + '" data-tp-band-id="' + esc(repId) + '" title="拖动调整区间结束时间"></span>' : '')
      + (bandLabel ? '<span class="tp-band-label">' + bandLabel + '</span>' : '')
      + '</div>';
  });

  if (tpState.draftBrush) {
    const d = tpState.draftBrush;
    const visA = Math.max(view.start, d.fromMin);
    const visB = Math.min(view.end, d.toMin);
    if (visB > visA) {
      const left = pctOf(visA);
      const width = ((visB - visA) / span) * 100;
      bandsHtml += '<div class="tp-band is-draft" style="left:' + left.toFixed(2) + '%;width:' + width.toFixed(2) + '%">'
        + (width > 8 ? '<span class="tp-band-label">' + esc(d.fromHm + '–' + d.toHm) + '（待设次数）</span>' : '')
        + '</div>';
    }
  }

  const nowM = tpNowMin();
  let nowHtml = '';
  if (nowM >= view.start && nowM <= view.end) {
    nowHtml = '<div class="tp-now" style="left:' + pctOf(nowM).toFixed(2) + '%"><span class="tp-now-tag">' + tpToHm(nowM) + ' 现在</span></div>';
  }

  const handlePts = [];
  pts.forEach((p) => {
    if (p.isRuleOnly && p.mode === 'random') handlePts.push(...tpRulePreviewDotsFor(p));
    else handlePts.push(p);
  });
  const visibleHandles = handlePts
    .map((p) => ({ p, m: tpPointMin(p) }))
    .filter((x) => x.m >= view.start && x.m <= view.end)
    .map((x) => ({ ...x, pct: pctOf(x.m) }))
    .sort((a, b) => a.pct - b.pct);

  let lastBubblePct = -99;
  let handlesHtml = '';
  visibleHandles.forEach(({ p, m, pct }) => {
    const showSparseBubble = isZoomed && !tpState.loupe && p.status !== 'skipped' && (pct - lastBubblePct >= 7.5);
    if (showSparseBubble) lastBubblePct = pct;
    const isPending = p.status === 'pending' && !p.isPreview;
    const late = (p.isRuleOnly || p.isPreview) ? null : tpLateInfo(p);
    const cls = [
      'tp-handle',
      p.isPreview ? 'is-preview' : (isPending ? 'is-pending' : 'is-locked'),
      'is-' + (p.status || 'pending'),
      p.manual || p.origin === 'temp' ? 'is-manual' : '',
      late ? ('is-late-' + (late.cls === 'is-bad' ? 'bad' : 'warn')) : '',
      p.id === tpState.activeId ? 'is-active' : '',
      p.id === tpState.draggingId ? 'is-dragging' : '',
    ].filter(Boolean).join(' ');
    const rng = tpParseRange(p);
    const outHint = (p.id === tpState.draggingId && rng && (m < rng[0] || m > rng[1])) ? ' · 区间外' : '';
    const bubbleText = (p.timeHm || p.time) + outHint + (p.isPreview ? ' 预览' : '');
    handlesHtml += '<div class="' + cls + '" data-tp-handle="' + esc(p.id) + '" tabindex="' + (isPending ? '0' : '-1')
      + '" role="slider" aria-label="' + esc(bubbleText + ' ' + p.count + '次') + '" aria-valuemin="0" aria-valuemax="1439" aria-valuenow="' + m + '" style="left:' + pct.toFixed(2) + '%">'
      + (p.status !== 'skipped' ? '<span class="tp-bubble' + (showSparseBubble ? ' is-shown' : '') + '" data-tp-bubble="' + esc(p.id) + '">' + esc(bubbleText) + '</span>' : '')
      + '<span class="tp-knob"></span></div>';
  });

  track.innerHTML = gridHtml + bandsHtml + nowHtml + handlesHtml;
  tpRenderLoupe();
  tpRenderDraftPopover();
}
function tpUpdateDragDom(p) {
  const view = tpView();
  const span = view.end - view.start;
  const m = tpPointMin(p);
  const track = $('#tpTrack');
  const handle = track ? track.querySelector('[data-tp-handle="' + p.id + '"]') : null;
  if (handle) {
    const pct = Math.max(0, Math.min(100, ((m - view.start) / span) * 100));
    handle.style.left = pct.toFixed(2) + '%';
    handle.setAttribute('aria-valuenow', String(m));
    const bubble = handle.querySelector('[data-tp-bubble="' + p.id + '"]');
    if (bubble) {
      const rng = tpParseRange(p);
      const outHint = (rng && (m < rng[0] || m > rng[1])) ? ' · 区间外' : '';
      bubble.textContent = p.timeHm + outHint;
    }
  }
  const chip = document.querySelector('[data-tp-select="' + p.id + '"]');
  if (chip && chip.dataset.tpDotLabel) chip.textContent = chip.dataset.tpDotLabel + ' ' + p.timeHm;
  const row = document.querySelector('[data-tp-row="' + p.id + '"]') || (p.ruleIdx != null ? document.querySelector('.schedrow[data-rule-idx="' + p.ruleIdx + '"]') : null);
  if (row) {
    const inp = row.querySelector('[data-tp-time="' + p.id + '"]');
    if (inp) inp.value = p.timeHm;
    if (p.isRuleOnly) {
      const skTime = row.querySelector('[data-sk="time"]');
      if (skTime) skTime.value = p.timeHm;
    }
    const endEl = row.querySelector('[data-tp-end="' + p.id + '"]');
    if (endEl) endEl.textContent = '约 ' + p.timeHm + '–' + tpEndHm(p);
    const oriEl = row.querySelector('[data-tp-origin="' + p.id + '"]');
    if (oriEl) {
      oriEl.textContent = tpOriginText(p);
      oriEl.classList.toggle('is-manual', !!(p.manual || p.origin === 'temp'));
    }
  }
  tpRenderSummaryOnly();
}
function tpRenderSummaryOnly() {
  const pill = $('#tpStatusPill');
  const foot = $('#tpFootStats');
  const pts = tpActivePoints();
  const activePts = pts.filter((p) => p.status !== 'skipped' && p.status !== 'aborted');
  const bands = tpCollectBands(activePts);
  const fixedActiveCount = activePts.filter((p) => !tpParseRange(p)).length;
  const slotTotal = bands.length + fixedActiveCount;
  const totalCount = activePts.reduce((n, p) => n + (Number(p.count) || 0), 0);
  const sentCount = pts.reduce((n, p) => n + (Number(p.sent) || 0), 0);
  const pendingCount = pts.filter((p) => p.status === 'pending').length;
  const anyDirty = !!(tpState.dirty || state.configDirty);
  if (pill) {
    if (tpState.viewMode === 'rules') {
      pill.className = 'pill ' + (state.configDirty ? 'warn' : 'blue');
      pill.textContent = state.configDirty ? '工作日规则有改动 · 点底部「保存设置」生效' : ('工作日模板 · ' + slotTotal + ' 段 · 共 ' + totalCount + ' 次/天');
    } else if (anyDirty) {
      pill.className = 'pill warn';
      pill.textContent = '有未保存的排班调整（点底部「保存设置」生效）';
    } else {
      pill.className = 'pill ok';
      pill.textContent = (tpState.weekendMode ? '今日周末随机 · ' : '今日计划 · ') + slotTotal + ' 段 · 共 ' + totalCount + ' 个时间点';
    }
  }
  if (foot) {
    foot.textContent = tpState.viewMode === 'rules'
      ? ('工作日模板：共 ' + slotTotal + ' 个排班时段、' + totalCount + ' 次/天')
      : ('今日进度：已发 ' + sentCount + ' / ' + totalCount + ' 次 · 剩余 ' + pendingCount + ' 个待执行时刻 · 每条约 ' + tpState.perSec + ' 秒');
  }
  updateDirtyBar();
}
function tpSpreadGroupStripHtml(groupKey, fromHm, toHm, groupPts, { includeCardWrap = false } = {}) {
  const sorted = [...groupPts].sort((a, b) => tpPointMin(a) - tpPointMin(b));
  const doneCount = sorted.filter((p) => p.status === 'done').length;
  const pendingCount = sorted.filter((p) => p.status === 'pending').length;
  const lockedCount = sorted.filter((p) => p.status === 'done' || p.status === 'running' || p.status === 'aborted').length;
  const canDeleteGroup = includeCardWrap && lockedCount === 0;
  const total = sorted.reduce((n, p) => n + (Number(p.count) || 1), 0);
  const zoomedOn = tpState.lockedZoom && tpState.lockedZoom.label === (fromHm + '–' + toHm);
  const selected = sorted.find((p) => p.id === tpState.activeId) || null;

  let badge = '<span class="pill blue">共 ' + sorted.length + ' 个随机时刻</span>';
  if (doneCount === sorted.length && sorted.length > 0) badge = '<span class="pill ok">已全部发完 ✓</span>';
  else if (doneCount > 0) badge = '<span class="pill ok">已发 ' + doneCount + '/' + sorted.length + '</span>';

  const chipsHtml = '<div class="tp-dots-row">' + sorted.map((p, idx) => {
    const cls = [
      'tp-dot-chip',
      p.id === tpState.activeId ? 'is-active' : '',
      p.manual ? 'is-manual' : '',
      p.status === 'done' ? 'is-done' : '',
      p.status === 'skipped' ? 'is-skipped' : '',
    ].filter(Boolean).join(' ');
    const mark = p.status === 'done' ? ' ✓' : (p.manual ? ' · 手调' : '');
    const lbl = '#' + (idx + 1);
    return '<button type="button" class="' + cls + '" data-tp-select="' + esc(p.id) + '" data-tp-dot-label="' + lbl + '" title="点击微调该时刻">'
      + lbl + ' ' + esc(p.timeHm) + mark + '</button>';
  }).join('') + '</div>';

  let editHtml = '';
  if (selected) {
    const selIdx = sorted.findIndex((x) => x.id === selected.id);
    const isPending = selected.status === 'pending';
    const isSkip = selected.status === 'skipped';
    const locked = selected.status === 'done' || selected.status === 'running' || selected.status === 'aborted';
    const late = tpLateInfo(selected);
    editHtml = '<div class="tp-dot-edit" data-tp-row="' + esc(selected.id) + '">'
      + '<div class="tp-dot-edit-left">'
      + '<strong>#' + (selIdx + 1) + '</strong>'
      + '<input type="time" data-tp-time="' + esc(selected.id) + '" value="' + esc(selected.timeHm) + '"' + ((locked || isSkip) ? ' disabled' : '') + '>'
      + (isPending ? '<div class="tp-shift-group"><button type="button" data-tp-shift="' + esc(selected.id) + '" data-delta="-5">-5m</button><button type="button" data-tp-shift="' + esc(selected.id) + '" data-delta="5">+5m</button></div>' : '')
      + (isPending ? '<button class="btn soft sm" type="button" data-tp-reroll="' + esc(selected.id) + '">单点重随</button>' : '')
      + '<span class="tp-origin' + (selected.manual ? ' is-manual' : '') + '" data-tp-origin="' + esc(selected.id) + '">' + esc(tpOriginText(selected)) + '</span>'
      + '</div>'
      + '<div class="tp-dot-edit-right">'
      + (!locked ? '<button class="btn ghost sm" type="button" data-tp-skip="' + esc(selected.id) + '">' + (isSkip ? '恢复' : '跳过') + '</button>' : '')
      + (!locked ? '<button class="btn danger sm" type="button" data-tp-del-dot="' + esc(selected.id) + '">删除此点</button>' : '')
      + '<button class="btn ghost sm" type="button" data-tp-select="' + esc(selected.id) + '">收起</button>'
      + '</div>'
      + (late ? '<div class="tp-late-note ' + late.cls + '" style="width:100%;margin-top:4px"><span>' + esc(late.text) + '</span><button class="btn ghost sm" type="button" data-tp-setnow="' + esc(selected.id) + '">改为立即 (' + tpToHm(tpNowMin() + 1) + ')</button></div>' : '')
      + '</div>';
  }

  const headLine = '<div class="tp-row-main" style="width:100%">'
    + '<div class="tp-row-left">' + badge
    + '<span class="muted" style="font-size:12px">' + esc(fromHm + '–' + toHm) + ' 区间内随机分布</span>'
    + (includeCardWrap
      ? '<div class="sched-stepper"><button class="sched-step-btn" type="button" data-tp-group-cnt="' + esc(groupKey) + '" data-delta="-1"' + (total <= 1 ? ' disabled' : '') + '>−</button><input type="number" min="1" max="50" value="' + total + '" readonly aria-label="随机次数"><span class="sched-step-unit">次</span><button class="sched-step-btn" type="button" data-tp-group-cnt="' + esc(groupKey) + '" data-delta="1"' + (total >= 50 ? ' disabled' : '') + '>+</button></div>'
      : '')
    + '</div>'
    + '<div class="tp-row-right">'
    + (pendingCount > 0 ? '<button class="btn soft sm" type="button" data-tp-reroll-group="' + esc(groupKey) + '">重新随机</button>' : '')
    + '<button class="btn ' + (zoomedOn ? 'primary' : 'ghost') + ' sm" type="button" data-tp-zoom-range="' + esc(fromHm + '-' + toHm) + '">' + (zoomedOn ? '退出放大' : '放大微调') + '</button>'
    + (canDeleteGroup ? '<button class="btn danger sm" type="button" data-tp-group-del="' + esc(groupKey) + '">删除</button>' : '')
    + '</div></div>';

  if (!includeCardWrap) {
    return '<div class="sched-today-strip" data-tp-group="' + esc(groupKey) + '">' + headLine + chipsHtml + editHtml + '</div>';
  }
  return '<div class="tp-row' + (selected ? ' is-active' : '') + '" data-tp-group="' + esc(groupKey) + '">'
    + headLine + '<div style="margin-top:8px">' + chipsHtml + editHtml + '</div></div>';
}
function tpPointStripHtml(p, { includeCardWrap = false } = {}) {
  const isDone = p.status === 'done';
  const isRunning = p.status === 'running';
  const isSkip = p.status === 'skipped';
  const isAbort = p.status === 'aborted';
  const locked = isDone || isRunning || isAbort;
  const isPending = p.status === 'pending';
  const isExp = tpState.expandedId === p.id;
  const canReroll = isPending && !!tpParseRange(p);
  const late = tpLateInfo(p);

  let badge = '<span class="pill blue">待执行</span>';
  if (isDone) badge = '<span class="pill ok">已发 ' + p.sent + '/' + p.count + ' ✓</span>';
  else if (isRunning) badge = '<span class="pill warn">发送中 ' + p.sent + '/' + p.count + '</span>';
  else if (isAbort) badge = '<span class="pill bad">已中止</span>';
  else if (isSkip) badge = '<span class="pill">' + (p.skippedByUser ? '今日跳过' : '已跳过') + '</span>';

  let detailHtml = '';
  if (isExp && isPending) {
    const baseMin = tpPointMin(p);
    const rows = Array.from({ length: p.count }, (_, idx) => {
      const totalSec = idx * tpState.perSec;
      const tMs = tpMinToMs(tpState.day, baseMin) + totalSec * 1000;
      const d = new Date(tMs);
      const hms = tpPad(d.getHours()) + ':' + tpPad(d.getMinutes()) + ':' + tpPad(d.getSeconds());
      return '<div class="tp-detail-item"><span>#' + (idx + 1) + ' · ' + (idx === 0 ? '' : '约 ') + hms + '</span>'
        + '<span class="muted">' + (idx === 0 ? '触发首条（精确时刻）' : '受上条视频时长兜底，实际略浮动') + '</span></div>';
    }).join('');
    detailHtml = '<div class="tp-detail"><div class="tp-detail-head"><span>该触发点内 ' + p.count + ' 条视频预估时刻：</span>'
      + (p.count > 1 ? '<button class="btn soft sm" type="button" data-tp-split="' + esc(p.id) + '">拆成 ' + p.count + ' 个独立时刻（放大后分别拖开）</button>' : '')
      + '</div>' + rows + '</div>';
  }
  const lateHtml = late
    ? '<div class="tp-late-note ' + late.cls + '"><span>' + esc(late.text) + '</span>'
      + '<button class="btn ghost sm" type="button" data-tp-setnow="' + esc(p.id) + '">改为立即 (' + tpToHm(tpNowMin() + 1) + ')</button></div>'
    : '';

  const controlsHtml = '<div class="tp-row-main">'
    + '<div class="tp-row-left">' + badge
    + '<span class="muted" style="font-size:12px">今日执行</span>'
    + '<input type="time" data-tp-time="' + esc(p.id) + '" value="' + esc(p.timeHm) + '"' + ((locked || isSkip) ? ' disabled' : '') + '>'
    + (isPending ? '<div class="tp-shift-group"><button type="button" data-tp-shift="' + esc(p.id) + '" data-delta="-15">-15m</button><button type="button" data-tp-shift="' + esc(p.id) + '" data-delta="15">+15m</button></div>' : '')
    + (canReroll ? '<button class="btn soft sm" type="button" data-tp-reroll="' + esc(p.id) + '">重随</button>' : '')
    + '<span class="tp-origin' + (p.manual || p.origin === 'temp' ? ' is-manual' : '') + '" data-tp-origin="' + esc(p.id) + '">' + esc(tpOriginText(p)) + '</span>'
    + '<span class="field-note" data-tp-end="' + esc(p.id) + '" style="margin:0">约 ' + esc(p.timeHm) + '–' + esc(tpEndHm(p)) + '</span>'
    + '</div>'
    + '<div class="tp-row-right">'
    + (isPending ? '<button class="btn ghost sm" type="button" data-tp-zoom="' + esc(p.id) + '">放大</button><button class="btn ghost sm" type="button" data-tp-expand="' + esc(p.id) + '">' + (isExp ? '收起明细' : '展开明细') + '</button>' : '')
    + (!locked ? '<button class="btn ghost sm" type="button" data-tp-skip="' + esc(p.id) + '">' + (isSkip ? '恢复' : '跳过') + '</button>' : '')
    + (!locked && includeCardWrap ? '<button class="btn danger sm" type="button" data-tp-del="' + esc(p.id) + '">删除</button>' : '')
    + '</div></div>';

  if (!includeCardWrap) {
    return '<div class="sched-today-strip" data-tp-strip="' + esc(p.id) + '">' + controlsHtml + lateHtml + detailHtml + '</div>';
  }
  return '<div class="tp-row' + (p.id === tpState.activeId ? ' is-active' : '') + ((locked || isSkip) ? ' is-muted' : '') + '" data-tp-row="' + esc(p.id) + '">'
    + '<div class="tp-row-main">'
    + '<div class="tp-row-left">' + badge
    + '<input type="time" data-tp-time="' + esc(p.id) + '" value="' + esc(p.timeHm) + '"' + ((locked || isSkip) ? ' disabled' : '') + '>'
    + (isPending ? '<div class="tp-shift-group"><button type="button" data-tp-shift="' + esc(p.id) + '" data-delta="-15">-15m</button><button type="button" data-tp-shift="' + esc(p.id) + '" data-delta="15">+15m</button></div>' : '')
    + (canReroll ? '<button class="btn soft sm" type="button" data-tp-reroll="' + esc(p.id) + '">重随</button>' : '')
    + '</div>'
    + '<div class="tp-row-mid">'
    + '<span class="tp-origin' + (p.manual || p.origin === 'temp' ? ' is-manual' : '') + '" data-tp-origin="' + esc(p.id) + '">' + esc(tpOriginText(p)) + '</span>'
    + '<div class="sched-stepper">'
    + '<button class="sched-step-btn" type="button" data-tp-cnt="' + esc(p.id) + '" data-delta="-1"' + (!isPending || p.count <= 1 ? ' disabled' : '') + '>−</button>'
    + '<input type="number" min="1" max="50" value="' + esc(p.count) + '" readonly aria-label="条数">'
    + '<span class="sched-step-unit">条</span>'
    + '<button class="sched-step-btn" type="button" data-tp-cnt="' + esc(p.id) + '" data-delta="1"' + (!isPending || p.count >= 50 ? ' disabled' : '') + '>+</button>'
    + '</div>'
    + '<span class="field-note" data-tp-end="' + esc(p.id) + '" style="margin:0">约 ' + esc(p.timeHm) + '–' + esc(tpEndHm(p)) + '</span>'
    + '</div>'
    + '<div class="tp-row-right">'
    + (isPending ? '<button class="btn ghost sm" type="button" data-tp-zoom="' + esc(p.id) + '">放大</button><button class="btn ghost sm" type="button" data-tp-expand="' + esc(p.id) + '">' + (isExp ? '收起明细' : '展开明细') + '</button>' : '')
    + (!locked ? '<button class="btn ghost sm" type="button" data-tp-skip="' + esc(p.id) + '">' + (isSkip ? '恢复' : '跳过') + '</button>' : '')
    + (!locked ? '<button class="btn danger sm" type="button" data-tp-del="' + esc(p.id) + '">删除</button>' : '')
    + '</div></div>'
    + lateHtml + detailHtml + '</div>';
}
function renderTodayPlan() {
  if (typeof renderSwimlanes === 'function') renderSwimlanes();
  return;
}
function _legacyRenderTodayPlanUnused() {
  const box = $('#previewBox');
  if (!box) return;
  if (!box.querySelector('#tpTrack')) {
    box.innerHTML = '<div class="tp-card" style="margin-top:0">'
      + '<div class="tp-head">'
      + '<div class="tp-title-row">'
      + '<div class="tp-seg" id="tpModeSeg" hidden>'
      + '<button type="button" data-tp-view="today">今日执行</button>'
      + '<button type="button" data-tp-view="rules">工作日规则</button>'
      + '</div>'
      + '<span class="pill ok" id="tpStatusPill"></span>'
      + '</div>'
      + '<div class="tp-actions">'
      + '<button class="btn soft sm" id="tpRerollAll" type="button" title="为所有未手动修改的随机区间重新抽取发送时间">全部重新随机</button>'
      + '<button class="btn soft sm" id="tpAddTemp" type="button">+ 加临时时刻</button>'
      + '</div></div>'
      + '<div class="tp-timeline-box" id="tpTimelineBox">'
      + '<div class="tp-zoom-bar"><div class="tp-zoom-status" id="tpZoomStatus"></div></div>'
      + '<div class="tp-track-wrap"><div class="tp-loupe" id="tpLoupe" hidden></div><div class="tp-track" id="tpTrack"></div><div class="tp-draft-pop" id="tpDraftPopover" hidden></div></div>'
      + '<div class="tp-ruler" id="tpRuler"></div>'
      + '<div class="tp-controls">'
      + '<div class="tp-legend">'
      + '<span><i class="tp-dot" style="background:var(--ok)"></i>已发</span>'
      + '<span><i class="tp-dot" style="background:var(--acc)"></i>随机/待发（悬停看时刻 · 拖圆点呼出放大镜）</span>'
      + '<span><i class="tp-dot" style="background:#8b7dff"></i>手调/临时</span>'
      + '</div>'
      + '<div class="tp-toggles">'
      + '<label><input type="checkbox" id="tpClampRange"' + (tpState.clampRange ? ' checked' : '') + '> 限制在原随机区间内</label>'
      + '<label><input type="checkbox" id="tpSnap5"' + (tpState.snap5 ? ' checked' : '') + '> 吸附到 5 分钟整点</label>'
      + '</div></div></div>'
      + '<div class="tp-list" id="tpList" hidden></div>'
      + '<div class="tp-foot"><span id="tpFootStats"></span><span>提示：区间不可重叠；点击下方时刻标签或拖动圆点可微调单个时刻</span></div>'
      + '</div>';
    bindTodayPlanTimeline();
  }

  const diverged = tpHasTodayDivergence();
  const modeSeg = $('#tpModeSeg');
  if (modeSeg) {
    modeSeg.hidden = !diverged;
    if (diverged) {
      const todayBtn = modeSeg.querySelector('[data-tp-view="today"]');
      const rulesBtn = modeSeg.querySelector('[data-tp-view="rules"]');
      if (todayBtn) {
        todayBtn.textContent = tpState.weekendMode ? '今日周末随机' : '今日执行时刻';
        todayBtn.classList.toggle('on', tpState.viewMode !== 'rules');
      }
      if (rulesBtn) rulesBtn.classList.toggle('on', tpState.viewMode === 'rules');
    } else if (tpState.viewMode !== 'unified') {
      tpState.viewMode = 'unified';
    }
  }
  const rerollBtn = $('#tpRerollAll');
  const tempBtn = $('#tpAddTemp');
  if (rerollBtn) rerollBtn.hidden = tpState.viewMode === 'rules';
  if (tempBtn) tempBtn.hidden = tpState.viewMode === 'rules';

  tpRenderTimelineOnly();
  tpRenderSummaryOnly();

  const schedList = $('#schedulePoints');
  const addBar = $('#schedAddBar');
  const listEl = $('#tpList');
  if (tpState.viewMode === 'today') {
    if (schedList) schedList.hidden = true;
    if (addBar) addBar.hidden = true;
    if (listEl) {
      listEl.hidden = false;
      const cards = [];
      const seenGroups = new Set();
      const sortedPts = [...tpState.points].sort((a, b) => tpPointMin(a) - tpPointMin(b));
      sortedPts.forEach((p) => {
        if (p.spread && p.from && p.to) {
          const gk = tpGroupKey(p);
          if (seenGroups.has(gk)) return;
          seenGroups.add(gk);
          const groupPts = sortedPts.filter((x) => tpGroupKey(x) === gk);
          cards.push(tpSpreadGroupStripHtml(gk, p.from, p.to, groupPts, { includeCardWrap: true }));
        } else {
          cards.push(tpPointStripHtml(p, { includeCardWrap: true }));
        }
      });
      listEl.innerHTML = cards.length
        ? cards.join('')
        : '<div class="tp-row" style="text-align:center;color:var(--dim);font-size:12.5px">今日暂无待执行区间，可在上方时间轴空白处滑动拉出新区间并设置发送次数</div>';
    }
  } else {
    if (listEl) { listEl.hidden = true; listEl.innerHTML = ''; }
    if (schedList) schedList.hidden = false;
    if (addBar) addBar.hidden = false;
    $$('.schedrow', schedList).forEach((row, idx) => {
      row.dataset.ruleIdx = String(idx);
      const oldStrip = row.querySelector('.sched-today-strip');
      if (oldStrip) oldStrip.remove();
      if (tpState.viewMode !== 'unified') return;
      const groupPts = tpState.points.filter((p) => p.ruleIdx === idx);
      if (!groupPts.length) return;
      const first = groupPts[0];
      const isSpreadGroup = first.mode === 'random' && (first.spread || groupPts.length > 1);
      if (isSpreadGroup && first.from && first.to) {
        const gk = tpGroupKey(first);
        row.classList.toggle('is-active', groupPts.some((p) => p.id === tpState.activeId));
        row.insertAdjacentHTML('beforeend', tpSpreadGroupStripHtml(gk, first.from, first.to, groupPts, { includeCardWrap: false }));
      } else {
        row.classList.toggle('is-active', first.id === tpState.activeId);
        row.insertAdjacentHTML('beforeend', tpPointStripHtml(first, { includeCardWrap: false }));
      }
    });
  }
}
function tpConfirmDraftBrush(countInput) {
  const d = tpState.draftBrush;
  if (!d) return;
  const count = Math.max(1, Math.min(50, Math.round(Number(countInput != null ? countInput : d.count) || 1)));
  const fromHm = d.fromHm;
  const toHm = d.toHm;
  const mins = tpSpreadMinutes(d.fromMin, d.toMin, count);
  tpState.draftBrush = null;

  if (tpState.viewMode === 'today') {
    const groupId = 'r:' + fromHm + '-' + toHm + '#' + (tpState.nextSeq++);
    let firstId = '';
    mins.forEach((m, i) => {
      const hm = tpToHm(m);
      const id = groupId + '_' + i + '_' + (tpState.nextSeq++);
      if (!firstId) firstId = id;
      tpState.points.push({
        id,
        groupId,
        mode: 'random',
        spread: true,
        origin: tpState.weekendMode ? 'weekend' : 'temp',
        manual: false,
        from: fromHm,
        to: toHm,
        timeHm: hm,
        startAt: tpMinToMs(tpState.day, m),
        count: 1,
        sent: 0,
        status: 'pending',
      });
    });
    tpState.activeId = firstId;
    tpState.dirty = true;
    renderTodayPlan();
    toast('已生成 ' + count + ' 个随机时间点（' + fromHm + '–' + toHm + '）', 'ok');
    return;
  }

  if ($$('#schedulePoints .schedrow').length >= 12) {
    tpRenderTimelineOnly();
    toast('最多添加 12 个排班区间', 'warn');
    return;
  }
  const key = 'r:' + fromHm + '-' + toHm;
  tpState.pendingRuleRolls.set(key, mins);
  $('#schedulePoints').insertAdjacentHTML('beforeend', scheduleRow({ mode: 'random', from: fromHm, to: toHm, count, spread: true }, $$('#schedulePoints .schedrow').length));
  tpState.dirty = true;
  setConfigDirty(true);
  updateScheduleHint();
  toast('已为 ' + fromHm + '–' + toHm + ' 随机生成 ' + count + ' 个发送时间', 'ok');
}
function bindTodayPlanTimeline() {
  const track = $('#tpTrack');
  if (!track || track.dataset.bound) return;
  track.dataset.bound = '1';

  const pop = $('#tpDraftPopover');
  if (pop && !pop.dataset.bound) {
    pop.dataset.bound = '1';
    const adjustBandCount = (delta) => {
      const bp = tpState.bandPopover;
      if (!bp) return;
      const pts = tpActivePoints();
      const groupPts = pts.filter((x) => tpGroupKey(x) === bp.bandKey);
      const rep = groupPts[0];
      if (!rep) return;
      if (rep.ruleIdx != null) {
        const row = $('#schedulePoints .schedrow[data-rule-idx="' + rep.ruleIdx + '"]');
        const inp = row ? row.querySelector('[data-sk="count"]') : null;
        if (inp) {
          const next = Math.min(50, Math.max(1, (Number(inp.value) || 1) + delta));
          inp.value = String(next);
          updateScheduleHint();
          setConfigDirty(true);
          tpSyncFromRules();
          return;
        }
      }
      const rng = tpParseRange(rep);
      if (!rng) return;
      if (delta > 0 && groupPts.length < 50) {
        const avoid = new Set(groupPts.map((x) => tpPointMin(x)));
        const m = tpSpreadMinutes(rng[0], rng[1], 1, avoid)[0];
        tpState.points.push({
          id: bp.bandKey + '_' + groupPts.length + '_' + (tpState.nextSeq++),
          groupId: bp.bandKey,
          mode: 'random',
          spread: true,
          origin: rep.origin || 'temp',
          manual: false,
          from: rep.from,
          to: rep.to,
          timeHm: tpToHm(m),
          startAt: tpMinToMs(tpState.day, m),
          count: 1,
          sent: 0,
          status: 'pending',
        });
      } else if (delta < 0 && groupPts.length > 1) {
        const drop = [...groupPts].reverse().find((x) => x.status === 'pending');
        if (!drop) { toast('已完成点位不可删减', 'warn'); return; }
        tpState.points = tpState.points.filter((x) => x.id !== drop.id);
      }
      tpState.dirty = true;
      renderTodayPlan();
    };
    pop.addEventListener('click', (e) => {
      if (tpState.bandPopover) {
        const bp = tpState.bandPopover;
        const pts = tpActivePoints();
        const groupPts = pts.filter((x) => tpGroupKey(x) === bp.bandKey);
        const rep = groupPts[0];
        if (!rep) { tpState.bandPopover = null; tpRenderDraftPopover(); return; }
        if (e.target.closest('#tpBandPopDec')) { adjustBandCount(-1); return; }
        if (e.target.closest('#tpBandPopInc')) { adjustBandCount(1); return; }
        if (e.target.closest('#tpBandPopReroll')) {
          const targets = tpState.points.filter((x) => x.status === 'pending' && tpGroupKey(x) === bp.bandKey);
          const rng = tpParseRange(rep);
          if (targets.length && rng) {
            const mins = tpSpreadMinutes(rng[0], rng[1], targets.length);
            targets.sort((a, b) => tpPointMin(a) - tpPointMin(b)).forEach((x, idx) => {
              const m = mins[idx] ?? tpRandIn(rng[0], rng[1]);
              x.timeHm = tpToHm(m);
              x.startAt = tpMinToMs(tpState.day, m);
              x.manual = false;
            });
            tpState.dirty = true;
            renderTodayPlan();
            toast('已重随该时段 ' + targets.length + ' 个时刻', 'ok');
          }
          return;
        }
        if (e.target.closest('#tpBandPopZoom')) {
          const nextZ = tpLockedZoomForRange(rep.from, rep.to);
          const target = (tpState.lockedZoom && tpState.lockedZoom.label === nextZ.label) ? null : nextZ;
          tpState.bandPopover = null;
          tpAnimateZoomTo(target);
          return;
        }
        if (e.target.closest('#tpBandPopDel')) {
          if (rep.ruleIdx != null) {
            if ($$('#schedulePoints .schedrow').length <= 1) { toast('至少保留一个触发点', 'bad'); return; }
            const row = $('#schedulePoints .schedrow[data-rule-idx="' + rep.ruleIdx + '"]');
            if (row) row.remove();
            tpState.bandPopover = null;
            setConfigDirty(true);
            updateScheduleHint();
            tpSyncFromRules();
          } else {
            tpState.points = tpState.points.filter((x) => tpGroupKey(x) !== bp.bandKey);
            tpState.bandPopover = null;
            tpState.dirty = true;
            renderTodayPlan();
          }
          return;
        }
        return;
      }
      if (!tpState.draftBrush) return;
      const qBtn = e.target.closest('[data-draft-q]');
      if (qBtn) {
        tpState.draftBrush.count = Math.max(1, Math.min(50, Number(qBtn.dataset.draftQ) || 6));
        tpRenderDraftPopover();
        return;
      }
      if (e.target.closest('#tpDraftDec')) {
        tpState.draftBrush.count = Math.max(1, (Number(tpState.draftBrush.count) || 6) - 1);
        tpRenderDraftPopover();
        return;
      }
      if (e.target.closest('#tpDraftInc')) {
        tpState.draftBrush.count = Math.min(50, (Number(tpState.draftBrush.count) || 6) + 1);
        tpRenderDraftPopover();
        return;
      }
      if (e.target.closest('#tpDraftCancel')) {
        tpState.draftBrush = null;
        tpRenderTimelineOnly();
        return;
      }
      if (e.target.closest('#tpDraftConfirm')) {
        const inp = pop.querySelector('#tpDraftCount');
        tpConfirmDraftBrush(inp ? inp.value : tpState.draftBrush.count);
      }
    });
    pop.addEventListener('change', (e) => {
      if (!tpState.bandPopover) return;
      if (e.target.id !== 'tpBandPopFrom' && e.target.id !== 'tpBandPopTo') return;
      const bp = tpState.bandPopover;
      const pts = tpActivePoints();
      const groupPts = pts.filter((x) => tpGroupKey(x) === bp.bandKey);
      const rep = groupPts[0];
      const rng = tpParseRange(rep);
      if (!rep || !rng) return;
      const [boundL, boundR] = tpFreeBoundsAt(Math.round((rng[0] + rng[1]) / 2), bp.bandKey, 5);
      const nextA = e.target.id === 'tpBandPopFrom' ? hhmmMin(e.target.value) : rng[0];
      const nextB = e.target.id === 'tpBandPopTo' ? hhmmMin(e.target.value) : rng[1];
      if (nextA === null || nextB === null || nextB - nextA < 20) {
        toast('结束时间需至少晚于开始时间 20 分钟', 'warn');
        tpRenderDraftPopover();
        return;
      }
      if (nextA < boundL || nextB > boundR) {
        toast('与其他时段重叠（需保留至少 5 分钟间隔）', 'warn');
        tpRenderDraftPopover();
        return;
      }
      applyBandRange(groupPts, nextA, nextB);
      updateScheduleHint();
    });
    pop.addEventListener('input', (e) => {
      if (!tpState.draftBrush || e.target.id !== 'tpDraftCount') return;
      const val = Number(e.target.value);
      if (Number.isFinite(val) && val >= 1 && val <= 50) {
        tpState.draftBrush.count = Math.round(val);
        const btn = pop.querySelector('#tpDraftConfirm');
        if (btn) btn.textContent = '生成 ' + tpState.draftBrush.count + ' 个随机时间';
        $$('[data-draft-q]', pop).forEach((b) => b.classList.toggle('on', Number(b.dataset.draftQ) === tpState.draftBrush.count));
      }
    });
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && (tpState.draftBrush || tpState.bandPopover)) {
        e.preventDefault();
        tpState.draftBrush = null;
        tpState.bandPopover = null;
        tpRenderTimelineOnly();
        return;
      }
      if (!tpState.draftBrush) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        const inp = pop.querySelector('#tpDraftCount');
        tpConfirmDraftBrush(inp ? inp.value : tpState.draftBrush.count);
      }
    });
  }

  const applyBandRange = (groupPts, nextA, nextB, shiftDelta = 0) => {
    const hmA = tpToHm(nextA);
    const hmB = tpToHm(nextB);
    groupPts.forEach((p) => {
      p.from = hmA;
      p.to = hmB;
      if (!p.isRuleOnly && p.status === 'pending') {
        const curDot = tpPointMin(p);
        if (shiftDelta !== 0) {
          const shifted = Math.max(nextA, Math.min(nextB, curDot + shiftDelta));
          p.timeHm = tpToHm(shifted);
          p.startAt = tpMinToMs(tpState.day, shifted);
        } else if (curDot < nextA || curDot > nextB) {
          const rolled = tpRandIn(nextA, nextB);
          p.timeHm = tpToHm(rolled);
          p.startAt = tpMinToMs(tpState.day, rolled);
          p.manual = false;
        }
        tpState.dirty = true;
      }
      if (p.ruleIdx != null) {
        const row = $('#schedulePoints .schedrow[data-rule-idx="' + p.ruleIdx + '"]');
        if (row) {
          const inpF = row.querySelector('[data-sk="from"]');
          const inpT = row.querySelector('[data-sk="to"]');
          if (inpF) inpF.value = hmA;
          if (inpT) inpT.value = hmB;
          syncScheduleRow(row);
        }
        setConfigDirty(true);
      }
    });
    tpRenderTimelineOnly();
    tpRenderSummaryOnly();
  };

  track.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-tp-handle]');
    const edgeEl = !handle ? e.target.closest('[data-tp-edge]') : null;
    const bandEl = (!handle && !edgeEl) ? e.target.closest('[data-tp-band].is-movable') : null;
    const pts = tpActivePoints();
    if (tpState.draftBrush || tpState.bandPopover) {
      tpState.draftBrush = null;
      tpState.bandPopover = null;
      tpRenderDraftPopover();
    }

    // 1) 拖动发送圆点 -> 呼出悬浮 1 分钟精细放大镜（主时间轴保持静止不跳动）
    if (handle) {
      const id = String(handle.dataset.tpHandle);
      const p = pts.find((x) => x.id === id);
      if (!p) return;
      tpState.activeId = id;
      if (p.status !== 'pending') {
        renderTodayPlan();
        toast(p.status === 'done' ? '已发送完成的时刻已锁定' : '跳过状态的时刻请先点「恢复」', 'warn');
        return;
      }
      e.preventDefault();
      const origMin = tpPointMin(p);
      const startX = e.clientX;
      const rect = track.getBoundingClientRect();
      let moved = false;
      tpState.draggingId = id;
      $$('[data-tp-row], .schedrow').forEach((r) => {
        const match = (r.dataset.tpRow && r.dataset.tpRow === id) || (p.ruleIdx != null && r.dataset.ruleIdx === String(p.ruleIdx));
        r.classList.toggle('is-active', !!match);
      });
      track.setPointerCapture(e.pointerId);

      const onMove = (ev) => {
        if (tpState.draggingId !== id) return;
        const dx = ev.clientX - startX;
        if (!moved && Math.abs(dx) < 3) return;
        moved = true;
        const view = tpView();
        const span = view.end - view.start;
        const pxPerMin = Math.max(4, rect.width ? (rect.width / span) : 4);
        const snap5 = tpState.snap5 && !ev.shiftKey;
        const m = tpSnapMin(origMin + dx / pxPerMin, p, snap5);
        const hm = tpToHm(m);
        if (p.timeHm !== hm) {
          p.timeHm = hm;
          p.startAt = tpMinToMs(tpState.day, m);
          if (p.mode === 'fixed') p.time = hm;
          p.manual = true;
          if (p.isRuleOnly) setConfigDirty(true);
          else tpState.dirty = true;
          tpUpdateDragDom(p);
        }
        const rng = tpParseRange(p);
        const neighbors = rng
          ? pts.filter((x) => x.status !== 'skipped' && tpGroupKey(x) === tpGroupKey(p))
          : pts.filter((x) => x.status !== 'skipped');
        tpState.loupe = {
          point: p,
          centerMin: origMin,
          leftPct: ((m - view.start) / span) * 100,
          neighbors,
        };
        tpRenderLoupe();
      };
      const onEnd = (ev) => {
        if (tpState.draggingId !== id) return;
        tpStopEdgePan();
        tpState.draggingId = null;
        tpState.dragZoom = null;
        tpState.loupe = null;
        try { track.releasePointerCapture(ev.pointerId); } catch (_) {}
        track.removeEventListener('pointermove', onMove);
        track.removeEventListener('pointerup', onEnd);
        track.removeEventListener('pointercancel', onEnd);
        renderTodayPlan();
      };
      track.addEventListener('pointermove', onMove);
      track.addEventListener('pointerup', onEnd);
      track.addEventListener('pointercancel', onEnd);
      return;
    }

    // 2) 拖动区间左右边缘 -> 调整整组区间起止时间，且自动防重叠
    if (edgeEl) {
      const bandKey = String(edgeEl.dataset.tpBandKey || '');
      const id = String(edgeEl.dataset.tpBandId || '');
      const side = edgeEl.dataset.tpEdge === 'left' ? 'left' : 'right';
      const groupPts = pts.filter((x) => tpGroupKey(x) === bandKey);
      const rep = groupPts[0] || pts.find((x) => x.id === id);
      const rng = tpParseRange(rep);
      if (!rep || !rng) return;
      e.preventDefault();
      tpState.activeId = rep.id;
      const midAnchor = Math.round((rng[0] + rng[1]) / 2);
      const [boundL, boundR] = tpFreeBoundsAt(midAnchor, bandKey, 5);
      track.setPointerCapture(e.pointerId);
      let changed = false;

      const onMove = (ev) => {
        const view = tpView();
        const span = view.end - view.start;
        const rect = track.getBoundingClientRect();
        if (!rect.width) return;
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        const m = tpSnapIntervalMin(view.start + ratio * span, ev.shiftKey);
        const curA = hhmmMin(rep.from) ?? rng[0];
        const curB = hhmmMin(rep.to) ?? rng[1];
        let nextA = curA;
        let nextB = curB;
        if (side === 'left') nextA = Math.max(boundL, Math.min(curB - 20, m));
        else nextB = Math.min(boundR, Math.max(curA + 20, m));
        const hmA = tpToHm(nextA);
        const hmB = tpToHm(nextB);
        if (hmA === rep.from && hmB === rep.to) return;
        changed = true;
        applyBandRange(groupPts, nextA, nextB);
      };
      const onEnd = (ev) => {
        try { track.releasePointerCapture(ev.pointerId); } catch (_) {}
        track.removeEventListener('pointermove', onMove);
        track.removeEventListener('pointerup', onEnd);
        track.removeEventListener('pointercancel', onEnd);
        if (changed) updateScheduleHint();
        else renderTodayPlan();
      };
      track.addEventListener('pointermove', onMove);
      track.addEventListener('pointerup', onEnd);
      track.addEventListener('pointercancel', onEnd);
      return;
    }

    // 2b) 拖动区间主体 -> 整体平移区间（保持时长与防重叠）；单击则放大/取消放大该区间
    if (bandEl) {
      const bandKey = String(bandEl.dataset.tpBand || '');
      const id = String(bandEl.dataset.tpBandId || '');
      const groupPts = pts.filter((x) => tpGroupKey(x) === bandKey);
      const rep = groupPts[0] || pts.find((x) => x.id === id);
      const rng = tpParseRange(rep);
      if (!rep || !rng) return;
      e.preventDefault();
      tpState.activeId = rep.id;
      const origA = rng[0];
      const origB = rng[1];
      const dur = origB - origA;
      const midAnchor = Math.round((origA + origB) / 2);
      const [boundL, boundR] = tpFreeBoundsAt(midAnchor, bandKey, 5);
      const view = tpView();
      const span = view.end - view.start;
      const startX = e.clientX;
      track.setPointerCapture(e.pointerId);
      let moved = false;
      let prevA = origA;

      const onMove = (ev) => {
        if (!moved && Math.abs(ev.clientX - startX) < 4) return;
        moved = true;
        const rect = track.getBoundingClientRect();
        if (!rect.width) return;
        const deltaRaw = ((ev.clientX - startX) / rect.width) * span;
        const step = (ev.shiftKey || span <= 360) ? 5 : 15;
        const snappedDelta = Math.round(deltaRaw / step) * step;
        let nextA = Math.max(boundL, Math.min(boundR - dur, origA + snappedDelta));
        nextA = Math.max(0, Math.min(1439 - dur, nextA));
        const nextB = nextA + dur;
        if (nextA === prevA) return;
        const shiftDelta = nextA - prevA;
        prevA = nextA;
        applyBandRange(groupPts, nextA, nextB, shiftDelta);
      };
      const onEnd = (ev) => {
        try { track.releasePointerCapture(ev.pointerId); } catch (_) {}
        track.removeEventListener('pointermove', onMove);
        track.removeEventListener('pointerup', onEnd);
        track.removeEventListener('pointercancel', onEnd);
        if (moved) {
          updateScheduleHint();
        } else {
          const midMin = (origA + origB) / 2;
          const anchorPct = ((midMin - view.start) / span) * 100;
          tpState.bandPopover = (tpState.bandPopover && tpState.bandPopover.bandKey === bandKey)
            ? null
            : { bandKey, anchorPct };
          renderTodayPlan();
        }
      };
      track.addEventListener('pointermove', onMove);
      track.addEventListener('pointerup', onEnd);
      track.addEventListener('pointercancel', onEnd);
      return;
    }

    // 3) 在时间轴空白处滑动 -> 防重叠限制 + 松手弹出填写发送次数浮层
    e.preventDefault();
    const view = tpView();
    const span = view.end - view.start;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    const startRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const anchorMin = tpSnapIntervalMin(view.start + startRatio * span, e.shiftKey);
    const hitBand = tpInsideBand(anchorMin);
    if (hitBand) {
      toast('时段 ' + hitBand.from + '–' + hitBand.to + ' 已有排期，请在空白处滑动或拖动区间边缘调整', 'warn', 2600);
      return;
    }
    const [boundL, boundR] = tpFreeBoundsAt(anchorMin, null, 5);
    if (boundR - boundL < 20) {
      toast('该空白间隙不足 20 分钟，请在更宽的空白处滑动选区间', 'warn', 2600);
      return;
    }

    const startX = e.clientX;
    let brushed = false;
    let fromMin = anchorMin;
    let toMin = anchorMin;
    let brushEl = null;

    track.setPointerCapture(e.pointerId);
    const onMove = (ev) => {
      if (!brushed && Math.abs(ev.clientX - startX) < 10) return;
      brushed = true;
      const r = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      const rawCur = tpSnapIntervalMin(view.start + ratio * span, ev.shiftKey);
      const curMin = Math.max(boundL, Math.min(boundR, rawCur));
      fromMin = Math.max(boundL, Math.min(anchorMin, curMin));
      toMin = Math.min(boundR, Math.max(anchorMin, curMin));
      if (toMin - fromMin < 20) {
        if (curMin >= anchorMin) {
          toMin = Math.min(boundR, fromMin + 20);
          if (toMin - fromMin < 20) fromMin = Math.max(boundL, toMin - 20);
        } else {
          fromMin = Math.max(boundL, toMin - 20);
          if (toMin - fromMin < 20) toMin = Math.min(boundR, fromMin + 20);
        }
      }
      if (!brushEl) {
        brushEl = document.createElement('div');
        brushEl.className = 'tp-brush';
        brushEl.innerHTML = '<span class="tp-brush-label"></span>';
        track.appendChild(brushEl);
      }
      const leftPct = Math.max(0, ((fromMin - view.start) / span) * 100);
      const widthPct = Math.max(1, ((Math.min(view.end, toMin) - Math.max(view.start, fromMin)) / span) * 100);
      brushEl.style.left = leftPct.toFixed(2) + '%';
      brushEl.style.width = widthPct.toFixed(2) + '%';
      const lbl = brushEl.querySelector('.tp-brush-label');
      if (lbl) lbl.textContent = tpToHm(fromMin) + '–' + tpToHm(toMin) + ' · ' + spanDurationText(tpToHm(fromMin), tpToHm(toMin));
    };
    const onEnd = (ev) => {
      try { track.releasePointerCapture(ev.pointerId); } catch (_) {}
      track.removeEventListener('pointermove', onMove);
      track.removeEventListener('pointerup', onEnd);
      track.removeEventListener('pointercancel', onEnd);
      if (brushEl) brushEl.remove();
      if (!brushed || toMin - fromMin < 20) return;

      const midMin = (fromMin + toMin) / 2;
      const anchorPct = ((midMin - view.start) / span) * 100;
      tpState.draftBrush = {
        fromMin,
        toMin,
        fromHm: tpToHm(fromMin),
        toHm: tpToHm(toMin),
        count: 6,
        anchorPct,
      };
      tpRenderTimelineOnly();
      const cntInp = $('#tpDraftCount');
      if (cntInp) {
        cntInp.focus();
        cntInp.select();
      }
    };
    track.addEventListener('pointermove', onMove);
    track.addEventListener('pointerup', onEnd);
    track.addEventListener('pointercancel', onEnd);
  });
  track.addEventListener('dblclick', (e) => {
    const bandEl = e.target.closest('[data-tp-band]');
    if (!bandEl) return;
    const bandKey = String(bandEl.dataset.tpBand || '');
    const rep = tpActivePoints().find((x) => tpGroupKey(x) === bandKey);
    const rng = tpParseRange(rep);
    if (!rep || !rng) return;
    tpState.bandPopover = null;
    const nextZ = tpLockedZoomForRange(rep.from, rep.to);
    const target = (tpState.lockedZoom && tpState.lockedZoom.label === nextZ.label) ? null : nextZ;
    tpAnimateZoomTo(target);
  });
  track.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) < 1 && Math.abs(e.deltaX) < 1) return;
    e.preventDefault();
    tpState.draftBrush = null;
    tpState.bandPopover = null;
    const cur = tpView();
    const span = cur.end - cur.start;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && span < 1439) {
      const shift = (e.deltaX / rect.width) * span * 0.6;
      const nextStart = Math.max(0, Math.min(1440 - span, cur.start + shift));
      tpState.lockedZoom = { start: nextStart, end: nextStart + span };
      tpRenderTimelineOnly();
      return;
    }
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const anchor = cur.start + ratio * span;
    const factor = Math.exp(e.deltaY * 0.0022);
    const nextSpan = Math.max(90, Math.min(1440, span * factor));
    if (nextSpan >= 1438) {
      tpState.lockedZoom = null;
    } else {
      const start = Math.max(0, Math.min(1440 - nextSpan, anchor - ratio * nextSpan));
      tpState.lockedZoom = { start, end: start + nextSpan };
    }
    tpRenderTimelineOnly();
  }, { passive: false });
  track.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const handle = e.target.closest('[data-tp-handle]');
    if (!handle) return;
    const id = String(handle.dataset.tpHandle);
    const p = tpActivePoints().find((x) => x.id === id);
    if (!p || p.status !== 'pending') return;
    e.preventDefault();
    const step = (tpState.snap5 && !e.shiftKey) ? 5 : 1;
    let nextMin = Math.max(0, Math.min(1439, tpPointMin(p) + (e.key === 'ArrowRight' ? step : -step)));
    const rng = tpParseRange(p);
    if (rng && (tpState.clampRange || p.spread)) nextMin = Math.max(rng[0], Math.min(rng[1], nextMin));
    p.timeHm = tpToHm(nextMin);
    p.startAt = tpMinToMs(tpState.day, nextMin);
    if (p.mode === 'fixed') p.time = p.timeHm;
    p.manual = true;
    if (p.isRuleOnly && p.ruleIdx != null) {
      const inp = $('#schedulePoints .schedrow[data-rule-idx="' + p.ruleIdx + '"] [data-sk="time"]');
      if (inp) inp.value = p.timeHm;
      setConfigDirty(true);
    } else {
      tpState.dirty = true;
    }
    tpState.activeId = id;
    renderTodayPlan();
    const el = $('#tpTrack [data-tp-handle="' + id + '"]');
    if (el) el.focus();
  });
}
async function loadTodayPlan() {
  try {
    const account = (state.config && state.config.account) || (state.accounts && state.accounts.active) || '';
    const q = account ? '?account=' + encodeURIComponent(account) : '';
    const data = await getJSON('/api/today/plan' + q);
    if (data && data.ok) tpHydrate(data, { dirty: false });
  } catch (e) {}
}

function bindConfigActions() {
  const markDirty = () => { if (state.cfgLoaded) setConfigDirty(true); };
  const markScheduleDirty = () => { state.homeScheduleDirty = true; markDirty(); };
  if ($('#sec-plan')) {
    $('#sec-plan').addEventListener('input', (e) => {
      if (e.target && e.target.closest('.sched-today-strip')) return;
      state.homeScheduleDirty = true;
    });
    $('#sec-plan').addEventListener('change', (e) => {
      if (e.target && e.target.closest('.sched-today-strip')) return;
      state.homeScheduleDirty = true;
    });
  }
  $('#schedulePoints').addEventListener('input', (e) => {
    if (e.target.closest('.sched-today-strip')) return;
    const row = e.target.closest('.schedrow');
    if (row) syncScheduleRow(row);
    updateScheduleHint();
    markScheduleDirty();
  });
  $('#schedulePoints').addEventListener('change', (e) => {
    if (e.target.closest('.sched-today-strip')) return;
    const row = e.target.closest('.schedrow');
    if (row && e.target.matches('[data-sk="mode"]')) syncScheduleRow(row);
    updateScheduleHint();
    markScheduleDirty();
  });
  $('#schedulePoints').addEventListener('click', (e) => {
    const row = e.target.closest('.schedrow');
    if (!row) return;
    const modeBtn = e.target.closest('[data-sched-mode]');
    if (modeBtn) {
      const mode = modeBtn.dataset.schedMode === 'random' ? 'random' : 'fixed';
      const sel = row.querySelector('[data-sk="mode"]');
      if (sel && sel.value !== mode) {
        sel.value = mode;
        syncScheduleRow(row);
        updateScheduleHint();
        markScheduleDirty();
      }
      return;
    }
    const stepBtn = e.target.closest('[data-sched-step]');
    if (stepBtn) {
      const inp = row.querySelector('[data-sk="count"]');
      if (inp) {
        const cur = Number(inp.value) || 1;
        const next = Math.min(50, Math.max(1, cur + Number(stepBtn.dataset.schedStep || 0)));
        if (next !== cur) {
          inp.value = String(next);
          updateScheduleHint();
          markScheduleDirty();
        }
      }
      return;
    }
    const delBtn = e.target.closest('[data-delpoint]');
    if (delBtn) {
      if ($$('.schedrow').length <= 1) { toast('至少保留一个触发点', 'bad'); return; }
      row.remove();
      updateScheduleHint();
      markScheduleDirty();
    }
  });
  if ($('#scheduleAdd')) {
    $('#scheduleAdd').onclick = () => {
      $('#schedulePoints').insertAdjacentHTML('beforeend', scheduleRow({ mode: 'fixed', time: nextScheduleTime(), count: 3 }, $$('.schedrow').length));
      updateScheduleHint();
      markScheduleDirty();
    };
  }
  if ($('#scheduleAddRandom')) {
    $('#scheduleAddRandom').onclick = () => {
      const r = nextScheduleRange();
      $('#schedulePoints').insertAdjacentHTML('beforeend', scheduleRow({ mode: 'random', from: r.from, to: r.to, count: 2 }, $$('.schedrow').length));
      updateScheduleHint();
      markScheduleDirty();
    };
  }
  if ($('#rhythmPresets')) {
    $('#rhythmPresets').addEventListener('click', (e) => {
      const b = e.target.closest('[data-rhythm]');
      if (!b) return;
      const [minS, maxS] = String(b.dataset.rhythm || '').split(',').map(Number);
      if (Number.isFinite(minS) && Number.isFinite(maxS)) {
        $('#c_min_sec').value = String(minS);
        $('#c_max_sec').value = String(maxS);
        updateScheduleHint();
        markScheduleDirty();
      }
    });
  }
  if ($('#c_floor_switch')) {
    const flipFloor = () => {
      const next = !$('#c_floor_switch').classList.contains('on');
      if ($('#c_floor')) $('#c_floor').value = next ? 'true' : 'false';
      syncFloorSwitchFromSelect();
      updateScheduleHint();
      markScheduleDirty();
    };
    $('#c_floor_switch').onclick = flipFloor;
    $('#c_floor_switch').onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flipFloor(); } };
  }
  ['#c_min_sec', '#c_max_sec', '#c_fallback'].forEach((sel) => {
    if ($(sel)) $(sel).addEventListener('input', updateScheduleHint);
  });
  if ($('#c_floor')) $('#c_floor').addEventListener('change', updateScheduleHint);
  $('#scheduleReset').onclick = async () => {
    if (!window.confirm('清空今天的发送进度，让计划从现在重新开始？')) return;
    try {
      await postJSON('/api/today/burst-reset', { account: state.accounts && state.accounts.active });
      toast('已重置今天的计划，正在自动重新生成待发视频', 'ok');
      await loadHome();
      await loadTodayVideos();
    } catch (e) { toast('重置失败：' + e.message, 'bad'); }
  };
  if ($('#btnCfgGotoSchedule')) {
    $('#btnCfgGotoSchedule').onclick = () => { navigate('home'); switchHomeTab('queue'); };
  }
  $('#c_source').addEventListener('change', updateSourceUI);
  if ($('#sourceGrid')) {
    $('#sourceGrid').addEventListener('click', (e) => {
      const card = e.target.closest('[data-source]');
      if (!card) return;
      const next = card.dataset.source === 'recommend' ? 'recommend' : 'pool';
      if ($('#c_source').value !== next) {
        $('#c_source').value = next;
        updateSourceUI();
        markDirty();
      }
    });
  }
  if ($('#aiFilterSetupBtn')) {
    $('#aiFilterSetupBtn').onclick = () => openAiSettingsFromPool();
  }
  $('#view-config').addEventListener('click', (e) => {
    const tabJump = e.target.closest('[data-goto-config-tab]');
    if (tabJump) activateConfigTab(tabJump.dataset.gotoConfigTab, { scroll: true });
  });
  const submitBanInput = () => {
    const inp = $('#banWordInput');
    if (!inp) return;
    const raw = inp.value.trim();
    if (!raw) return;
    const added = addBanWordsFromText(raw);
    inp.value = '';
    if (!added) toast('该屏蔽词已存在', 'warn', 2200);
  };
  if ($('#banWordAdd')) $('#banWordAdd').onclick = submitBanInput;
  if ($('#banWordInput')) {
    $('#banWordInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitBanInput(); }
      else if (e.key === 'Backspace' && !e.target.value) {
        const list = getBanWords();
        if (list.length) { list.pop(); setBanWords(list, { dirty: true }); }
      }
    });
    $('#banWordInput').addEventListener('paste', (e) => {
      const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
      if (/[\n\r,，;；]/.test(text)) {
        e.preventDefault();
        const added = addBanWordsFromText(text);
        if (added) toast('已添加 ' + added + ' 个屏蔽词', 'ok', 2200);
      }
    });
  }
  if ($('#banPresets')) {
    $('#banPresets').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ban-preset]');
      if (!btn) return;
      const word = btn.dataset.banPreset;
      const cur = getBanWords();
      if (cur.includes(word)) setBanWords(cur.filter((w) => w !== word), { dirty: true });
      else setBanWords([...cur, word], { dirty: true });
    });
  }
  if ($('#banChips')) {
    $('#banChips').addEventListener('click', (e) => {
      const del = e.target.closest('[data-ban-del]');
      if (!del) return;
      const target = del.dataset.banDel;
      setBanWords(getBanWords().filter((w) => w !== target), { dirty: true });
    });
  }
  if ($('#banClearBtn')) {
    $('#banClearBtn').onclick = () => setBanWords([], { dirty: true });
  }
  initFilterSwitches();
  ['#c_min_likes', '#c_min_comments', '#c_min_favorites', '#c_min_shares', '#c_vmax', '#c_rmax'].forEach((sel) => {
    if ($(sel)) $(sel).addEventListener('input', updateMetricFiltersUI);
  });
  $('#poolTrigger').onclick = () => togglePoolPanel(true);
  $('#poolClose').onclick = () => togglePoolPanel(false);
  $('#poolPanelClose').onclick = () => togglePoolPanel(false);
  $('#poolBackdrop').addEventListener('pointerdown', () => togglePoolPanel(false));
  $('#poolSearch').addEventListener('input', () => applyPoolFilters());
  if ($('#poolSearchClear')) {
    $('#poolSearchClear').onclick = () => {
      $('#poolSearch').value = '';
      applyPoolFilters();
      $('#poolSearch').focus();
    };
  }
  if ($('#poolAiHint')) {
    $('#poolAiHint').addEventListener('input', () => {
      if ($('#poolAiHintClear')) $('#poolAiHintClear').hidden = !$('#poolAiHint').value.trim();
    });
  }
  if ($('#poolAiHintClear')) {
    $('#poolAiHintClear').onclick = () => {
      $('#poolAiHint').value = '';
      $('#poolAiHintClear').hidden = true;
      $('#poolAiHint').focus();
    };
  }
  if ($('#poolAiOffset')) {
    let savedOffset = 50;
    try {
      const raw = localStorage.getItem('dyf_pool_ai_offset');
      if (raw != null && raw !== '' && Number.isFinite(Number(raw))) savedOffset = Number(raw);
    } catch (e) {}
    syncPoolAiOffsetUI(savedOffset);
    $('#poolAiOffset').addEventListener('input', () => {
      const val = readPoolAiOffset();
      syncPoolAiOffsetUI(val);
      try { localStorage.setItem('dyf_pool_ai_offset', String(val)); } catch (e) {}
    });
  }
  if ($('#poolFilterSeg')) {
    $('#poolFilterSeg').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pool-filter]');
      if (btn) setPoolFilter(btn.dataset.poolFilter);
    });
  }
  if ($('#poolExpandAll')) {
    $('#poolExpandAll').onclick = () => {
      const groups = $$('#poolList .pool-group-card:not([hidden])');
      const anyOpen = groups.some((g) => !g.classList.contains('is-collapsed'));
      groups.forEach((g) => {
        const name = g.dataset.groupName;
        if (!name) return;
        if (anyOpen) state.poolOpen.delete(name);
        else state.poolOpen.add(name);
      });
      applyPoolFilters();
    };
  }
  if ($('#poolAddToggle')) {
    $('#poolAddToggle').onclick = () => {
      const bar = $('#poolAddBar');
      if (!bar) return;
      const open = bar.hidden;
      bar.hidden = !open;
      if (open && $('#poolNewName')) $('#poolNewName').focus();
    };
  }
  if ($('#poolAddCancel')) {
    $('#poolAddCancel').onclick = () => {
      if ($('#poolAddBar')) $('#poolAddBar').hidden = true;
    };
  }
  if ($('#poolAddSubmit')) $('#poolAddSubmit').onclick = createTopPool;
  ['#poolNewName', '#poolNewKeyword'].forEach((sel) => {
    const inp = $(sel);
    if (inp) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); createTopPool(); } });
  });
  $('#poolAll').onclick = () => {
    const targets = poolBulkTargets();
    if (!targets.length) return;
    targets.forEach((c) => { c.checked = true; });
    syncPoolItemVisuals();
    updatePoolCount();
    markDirty();
  };
  $('#poolNone').onclick = () => {
    const targets = poolBulkTargets();
    if (!targets.length) return;
    targets.forEach((c) => { c.checked = false; });
    syncPoolItemVisuals();
    updatePoolCount();
    markDirty();
  };
  if ($('#poolBatchToggle')) $('#poolBatchToggle').onclick = () => setPoolBatch(!state.poolBatch);
  if ($('#poolBatchCancel')) $('#poolBatchCancel').onclick = () => setPoolBatch(false);
  if ($('#poolBatchDelete')) $('#poolBatchDelete').onclick = deleteSelectedPools;
  if ($('#poolAiBar')) {
    $('#poolAiBar').addEventListener('click', (e) => {
      if (e.target.closest('[data-pool-open-ai]')) openAiSettingsFromPool();
    });
  }
  if ($('#poolFeedback')) {
    $('#poolFeedback').addEventListener('click', (e) => {
      if (e.target.closest('[data-pool-open-ai]')) { openAiSettingsFromPool(); return; }
      if (e.target.closest('.pool-feedback-close')) setPoolFeedback('');
    });
  }
  $('#poolList').addEventListener('change', (e) => {
    const inp = e.target;
    if (inp.matches('[data-pool-pick]')) {
      // Batch-delete selection is UI state only: never marks the config dirty.
      e.stopPropagation();
      const name = inp.dataset.poolPick;
      if (inp.checked) state.poolPick.add(name);
      else state.poolPick.delete(name);
      syncPoolBatchBar();
      return;
    }
    if (!inp.matches('[data-pool]')) return;
    const card = inp.closest('.pool-group-card');
    if (card) {
      const parentToggle = card.querySelector('.pool-parent-toggle');
      const parentInput = parentToggle ? parentToggle.querySelector('[data-pool]') : null;
      const childInputs = $$('.pool-child [data-pool]', card);
      if (inp === parentInput) {
        const nextAll = (inp.dataset.tri || 'none') !== 'all';
        parentInput.checked = nextAll;
        parentInput.indeterminate = false;
        childInputs.forEach((c) => { c.checked = nextAll; });
      } else if (parentInput && childInputs.length) {
        const checkedChildren = childInputs.filter((c) => c.checked).length;
        if (checkedChildren === childInputs.length) parentInput.checked = true;
        else if (checkedChildren === 0) parentInput.checked = false;
      }
    }
    syncPoolItemVisuals();
    updatePoolCount();
    markDirty();
  });
  $('#poolList').addEventListener('click', (e) => {
    if (e.target.closest('#poolResetFilter')) {
      if ($('#poolSearch')) $('#poolSearch').value = '';
      setPoolFilter('all');
      return;
    }
    const exp = e.target.closest('[data-pool-expand]');
    if (exp) {
      const name = exp.dataset.poolExpand;
      if (state.poolOpen.has(name)) state.poolOpen.delete(name); else state.poolOpen.add(name);
      applyPoolFilters();
      return;
    }
    const addChildBtn = e.target.closest('[data-pool-add-child]');
    if (addChildBtn) {
      const bar = $('#poolAddBar');
      const parentSel = $('#poolNewParent');
      if (bar) bar.hidden = false;
      if (parentSel) parentSel.value = addChildBtn.dataset.poolAddChild || '';
      if ($('#poolNewName')) $('#poolNewName').focus();
      return;
    }
    const del = e.target.closest('[data-pool-del]');
    if (del) { deleteCustomPool(del.dataset.poolDel); return; }
    const ai = e.target.closest('[data-pool-ai]');
    if (ai) generalizePool(ai.dataset.poolAi);
  });
  $$('#configNav [data-config-tab]').forEach((b) => b.addEventListener('click', () => activateConfigTab(b.dataset.configTab, { scroll: true })));
  $('#configNav').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = $$('#configNav [data-config-tab]');
    const i = tabs.findIndex((b) => b.dataset.configTab === state.configTab);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    if (next) { e.preventDefault(); next.focus(); activateConfigTab(next.dataset.configTab, { scroll: true }); }
  });
  ['#sec-video', '#sec-advanced'].forEach((sel) => {
    const sec = $(sel);
    if (!sec) return;
    sec.addEventListener('input', (e) => {
      if (e.target && (e.target.id === 'banWordInput' || e.target.id === 'apiImportJson' || e.target.closest('#previewBox') || e.target.closest('.sched-today-strip'))) return;
      markDirty();
    });
    sec.addEventListener('change', (e) => {
      if (e.target && (e.target.id === 'banWordInput' || e.target.id === 'apiImportJson' || e.target.closest('#previewBox') || e.target.closest('.sched-today-strip'))) return;
      markDirty();
    });
  });
  FILTER_SWITCHES.forEach((name) => {
    const sw = $('#sw_' + name);
    if (sw) sw.addEventListener('click', markDirty);
  });
  $('#c_natural_text_switch').onclick = () => { setNaturalTextSwitch(!$('#c_natural_text_switch').classList.contains('on')); markDirty(); };
  $('#c_daily_read_switch').onclick = () => { setDailyReadSwitch(!$('#c_daily_read_switch').classList.contains('on')); markScheduleDirty(); };
  $('#c_weekend_switch').onclick = () => {
    setWeekendSwitch(!$('#c_weekend_switch').classList.contains('on'));
    updateScheduleHint();
    markScheduleDirty();
  };
  const setSaveMsgs = (text) => { $$('.js-save-msg').forEach((el) => { el.textContent = text; }); };
  const saveConfig = async () => {
    const account = (state.config && state.config.account) || (state.accounts && state.accounts.active) || '';
    if (!state.configDirty && tpState.dirty) {
      setSaveMsgs('保存中…');
      try {
        const res = await postJSON('/api/today/plan', { action: 'save', account, points: tpState.points });
        tpState.dirty = false;
        tpState.rulesSynced = false;
        tpHydrate(res, { dirty: false, keepViewMode: true });
        setSaveMsgs('已应用今日执行时间点');
        toast('今日执行时间点已保存生效', 'ok');
        await loadHome();
      } catch (e) { setSaveMsgs('保存失败：' + e.message); toast('保存失败：' + e.message, 'bad'); }
      return;
    }
    const conflict = scheduleConflict();
    if (conflict) {
      setSaveMsgs(conflict);
      toast(conflict, 'bad');
      return;
    }
    setSaveMsgs('保存中…');
    try {
      const saved = await postJSON('/api/config', { ...collectConfig(), generateToday: false });
      tpState.dirty = false;
      tpState.rulesSynced = false;
      setConfigDirty(false);
      setSaveMsgs('已保存到 ' + ((saved.config && saved.config.accountName) || '当前账户'));
      toast('配置已保存生效', 'ok');
      await Promise.all([loadConfigPage({ preset: saved.config || null }), loadHome()]);
    } catch (e) { setSaveMsgs('保存失败：' + e.message); toast('保存失败：' + e.message, 'bad'); }
  };
  if ($('#save')) $('#save').onclick = saveConfig;
  if ($('#cfgDirtySave')) $('#cfgDirtySave').onclick = saveConfig;
  if ($('#cfgDirtyDiscard')) $('#cfgDirtyDiscard').onclick = () => { tpState.dirty = false; tpState.rulesSynced = false; setConfigDirty(false); loadConfigPage(); toast('已放弃未保存的更改', 'warn'); };
  if ($('#cfgApplyPreset')) $('#cfgApplyPreset').onclick = () => applyConfigPreset($('#cfgPresetSelect') ? $('#cfgPresetSelect').value : '');
  if ($('#cfgCopyBtn')) $('#cfgCopyBtn').onclick = copyConfigFromAccount;
  window.addEventListener('beforeunload', (e) => {
    if (!state.configDirty) return;
    e.preventDefault();
    e.returnValue = '';
  });
  const onTodayFieldChange = (e) => {
    if (e.target.id === 'tpClampRange') { tpState.clampRange = !!e.target.checked; return; }
    if (e.target.id === 'tpSnap5') { tpState.snap5 = !!e.target.checked; return; }
    const id = e.target.dataset.tpTime;
    if (!id || !e.target.value) return;
    let m = hhmmMin(e.target.value);
    const p = tpState.points.find((x) => x.id === id);
    if (!p || m === null) return;
    const rng = tpParseRange(p);
    if (rng && (tpState.clampRange || p.spread)) m = Math.max(rng[0], Math.min(rng[1], m));
    p.timeHm = tpToHm(m);
    p.startAt = tpMinToMs(tpState.day, m);
    if (p.mode === 'fixed') p.time = p.timeHm;
    p.manual = true;
    tpState.dirty = true;
    tpState.activeId = id;
    renderTodayPlan();
  };
  const onTodayActionClick = async (e) => {
    if (e.target.closest('#tpDraftPopover')) return;
    const btn = e.target.closest('button');
    if (!btn) return;
    const account = (state.config && state.config.account) || (state.accounts && state.accounts.active) || '';
    if (btn.dataset.tpView) {
      tpState.viewMode = btn.dataset.tpView === 'rules' ? 'rules' : 'today';
      tpState.lockedZoom = null;
      renderTodayPlan();
      return;
    }
    if (btn.id === 'tpResetZoom') { tpState.bandPopover = null; tpAnimateZoomTo(null); return; }
    if (btn.dataset.tpSelect) {
      const id = btn.dataset.tpSelect;
      tpState.activeId = tpState.activeId === id ? null : id;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpZoomRange) {
      const parts = String(btn.dataset.tpZoomRange).split('-');
      const nextZ = tpLockedZoomForRange(parts[0] || '', parts[1] || '');
      const target = (tpState.lockedZoom && tpState.lockedZoom.label === nextZ.label) ? null : nextZ;
      tpState.bandPopover = null;
      tpAnimateZoomTo(target);
      return;
    }
    if (btn.dataset.tpRerollGroup) {
      const gk = btn.dataset.tpRerollGroup;
      const targets = tpState.points.filter((p) => p.status === 'pending' && tpGroupKey(p) === gk);
      if (!targets.length) { toast('该区间暂无可重随的待执行时刻', 'warn'); return; }
      const rng = tpParseRange(targets[0]);
      if (!rng) return;
      const mins = tpSpreadMinutes(rng[0], rng[1], targets.length);
      targets.sort((a, b) => tpPointMin(a) - tpPointMin(b)).forEach((p, idx) => {
        const m = mins[idx] ?? tpRandIn(rng[0], rng[1]);
        p.timeHm = tpToHm(m);
        p.startAt = tpMinToMs(tpState.day, m);
        p.manual = false;
      });
      tpState.dirty = true;
      renderTodayPlan();
      toast('已重新生成该区间 ' + targets.length + ' 个随机时刻', 'ok');
      return;
    }
    if (btn.dataset.tpGroupCnt) {
      const gk = btn.dataset.tpGroupCnt;
      const delta = Number(btn.dataset.delta || 0);
      const groupPts = tpState.points.filter((p) => tpGroupKey(p) === gk);
      if (!groupPts.length || !delta) return;
      const rep = groupPts[0];
      const rng = tpParseRange(rep);
      if (!rng) return;
      if (delta > 0 && groupPts.length < 50) {
        const avoid = new Set(groupPts.map((p) => tpPointMin(p)));
        const m = tpSpreadMinutes(rng[0], rng[1], 1, avoid)[0];
        tpState.points.push({
          id: gk + '_' + groupPts.length + '_' + (tpState.nextSeq++),
          groupId: gk,
          mode: 'random',
          spread: true,
          origin: rep.origin || 'temp',
          manual: false,
          from: rep.from,
          to: rep.to,
          timeHm: tpToHm(m),
          startAt: tpMinToMs(tpState.day, m),
          count: 1,
          sent: 0,
          status: 'pending',
        });
      } else if (delta < 0 && groupPts.length > 1) {
        const removable = [...groupPts].reverse().find((p) => p.status === 'pending');
        if (!removable) { toast('已发送的时刻无法删减', 'warn'); return; }
        tpState.points = tpState.points.filter((x) => x.id !== removable.id);
      }
      tpState.dirty = true;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpGroupDel) {
      const gk = btn.dataset.tpGroupDel;
      const lockedPt = (x) => x.status === 'done' || x.status === 'running' || x.status === 'aborted';
      const removed = tpState.points.filter((p) => tpGroupKey(p) === gk && !lockedPt(p));
      if (!removed.length) { toast('已发/运行中的时刻不可删除', 'warn'); return; }
      const rngLbl = removed[0].from && removed[0].to ? (removed[0].from + '–' + removed[0].to) : '';
      tpState.points = tpState.points.filter((p) => tpGroupKey(p) !== gk || lockedPt(p));
      if (tpState.activeId && removed.some((p) => p.id === tpState.activeId)) tpState.activeId = null;
      if (tpState.lockedZoom && rngLbl && tpState.lockedZoom.label === rngLbl) tpState.lockedZoom = null;
      tpState.dirty = true;
      renderTodayPlan();
      toast('已删除该区间（' + (rngLbl || '随机区间') + '）', 'ok');
      return;
    }
    if (btn.id === 'tpRerollAll') {
      try {
        const res = await postJSON('/api/today/plan', { action: 'reroll', account, points: tpState.points, persist: false });
        const keptManual = tpState.points.some((p) => p.status === 'pending' && p.manual && tpParseRange(p));
        tpHydrate(res, { dirty: res.changed > 0 || tpState.dirty, keepViewMode: true });
        toast(res.changed ? ('已随机生成 ' + res.changed + ' 个时段发送时间，点「应用/保存」生效') : (keptManual ? '没有可重随的点（手动调整过的点已保留）' : '当前没有随机时段点位'), res.changed ? 'ok' : 'warn');
      } catch (err) { toast('随机生成失败：' + err.message, 'bad'); }
      return;
    }
    if (btn.id === 'tpAddTemp') {
      const m = Math.min(23 * 60 + 30, Math.round((tpNowMin() + 45) / 5) * 5);
      const id = 'temp_' + Date.now() + '_' + (tpState.nextSeq++);
      tpState.points.push({
        id, mode: 'fixed', origin: 'temp', manual: true,
        time: tpToHm(m), timeHm: tpToHm(m), startAt: tpMinToMs(tpState.day, m),
        count: 2, sent: 0, status: 'pending',
      });
      tpState.dirty = true;
      tpState.activeId = id;
      tpState.viewMode = 'today';
      renderTodayPlan();
      toast('已新增今日临时时刻 ' + tpToHm(m) + '，拖动时间轴可调整', 'ok');
      return;
    }
    if (btn.dataset.tpZoom) {
      const p = tpActivePoints().find((x) => x.id === btn.dataset.tpZoom);
      if (!p) return;
      const nextZ = tpLockedZoomFor(p);
      const target = (tpState.lockedZoom && tpState.lockedZoom.label === nextZ.label) ? null : nextZ;
      tpState.activeId = p.id;
      tpState.bandPopover = null;
      tpAnimateZoomTo(target);
      return;
    }
    if (btn.dataset.tpShift) {
      const p = tpState.points.find((x) => x.id === btn.dataset.tpShift);
      if (!p) return;
      let m = Math.max(0, Math.min(1439, tpPointMin(p) + Number(btn.dataset.delta || 0)));
      const rng = tpParseRange(p);
      if (rng && (tpState.clampRange || p.spread)) m = Math.max(rng[0], Math.min(rng[1], m));
      p.timeHm = tpToHm(m);
      p.startAt = tpMinToMs(tpState.day, m);
      if (p.mode === 'fixed') p.time = p.timeHm;
      p.manual = true;
      tpState.dirty = true;
      tpState.activeId = p.id;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpReroll) {
      try {
        const res = await postJSON('/api/today/plan', { action: 'reroll', account, points: tpState.points, targetId: btn.dataset.tpReroll, persist: false });
        tpHydrate(res, { dirty: true, keepViewMode: true });
        tpState.activeId = btn.dataset.tpReroll;
        renderTodayPlan();
      } catch (err) { toast('重随失败：' + err.message, 'bad'); }
      return;
    }
    if (btn.dataset.tpCnt) {
      const p = tpState.points.find((x) => x.id === btn.dataset.tpCnt);
      if (!p) return;
      p.count = Math.max(1, Math.min(50, (Number(p.count) || 1) + Number(btn.dataset.delta || 0)));
      tpState.dirty = true;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpExpand) {
      const id = btn.dataset.tpExpand;
      tpState.expandedId = tpState.expandedId === id ? null : id;
      tpState.activeId = id;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpSkip) {
      const p = tpState.points.find((x) => x.id === btn.dataset.tpSkip);
      if (!p) return;
      if (p.status === 'skipped') {
        p.status = 'pending';
        p.skippedByUser = false;
        p.lastError = '';
      } else {
        p.status = 'skipped';
        p.skippedByUser = true;
        p.lastError = 'manual-skip';
      }
      tpState.dirty = true;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpDelDot) {
      const dotId = btn.dataset.tpDelDot;
      const p = tpState.points.find((x) => x.id === dotId);
      if (!p) return;
      if (p.status === 'done' || p.status === 'running' || p.status === 'aborted') {
        toast('已发送/运行中的时刻不可删除', 'warn');
        return;
      }
      if (tpState.viewMode === 'unified' && p.ruleIdx != null) {
        const row = $('#schedulePoints .schedrow[data-rule-idx="' + p.ruleIdx + '"]');
        const groupPts = tpState.points.filter((x) => x.ruleIdx === p.ruleIdx);
        if (groupPts.length <= 1) {
          if ($$('#schedulePoints .schedrow').length <= 1) { toast('至少保留一个排班点位', 'warn'); return; }
          if (row) row.remove();
          tpState.points = tpState.points.filter((x) => x.id !== dotId);
          if (tpState.activeId === dotId) tpState.activeId = null;
          tpState.dirty = true;
          setConfigDirty(true);
          updateScheduleHint();
          return;
        }
        tpState.points = tpState.points.filter((x) => x.id !== dotId);
        if (tpState.activeId === dotId) tpState.activeId = null;
        if (row) {
          const cntInp = row.querySelector('[data-sk="count"]');
          if (cntInp) cntInp.value = String(Math.max(1, groupPts.length - 1));
        }
        tpState.dirty = true;
        setConfigDirty(true);
        updateScheduleHint();
        return;
      }
      tpState.points = tpState.points.filter((x) => x.id !== dotId);
      if (tpState.activeId === dotId) tpState.activeId = null;
      tpState.dirty = true;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpDel) {
      if (tpState.activeId === btn.dataset.tpDel) tpState.activeId = null;
      tpState.points = tpState.points.filter((x) => x.id !== btn.dataset.tpDel);
      tpState.dirty = true;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpSetnow) {
      const p = tpState.points.find((x) => x.id === btn.dataset.tpSetnow);
      if (!p) return;
      const m = Math.min(1439, tpNowMin() + 1);
      p.timeHm = tpToHm(m);
      p.startAt = tpMinToMs(tpState.day, m);
      if (p.mode === 'fixed') p.time = p.timeHm;
      p.manual = true;
      tpState.dirty = true;
      tpState.activeId = p.id;
      renderTodayPlan();
      return;
    }
    if (btn.dataset.tpSplit) {
      const p = tpState.points.find((x) => x.id === btn.dataset.tpSplit);
      if (!p || p.count <= 1) return;
      const base = tpPointMin(p);
      const rng = tpParseRange(p);
      const created = Array.from({ length: p.count }, (_, idx) => {
        let t = Math.min(1439, base + idx * 15);
        if (rng) t = Math.max(rng[0], Math.min(rng[1], rng[0] + Math.round(((rng[1] - rng[0]) / (p.count + 1)) * (idx + 1))));
        const hm = tpToHm(t);
        return {
          id: 'split_' + Date.now() + '_' + (tpState.nextSeq++),
          mode: rng ? 'random' : 'fixed',
          origin: 'temp',
          from: p.from || undefined,
          to: p.to || undefined,
          time: hm,
          timeHm: hm,
          startAt: tpMinToMs(tpState.day, t),
          count: 1,
          sent: 0,
          status: 'pending',
          manual: true,
        };
      });
      tpState.points = tpState.points.filter((x) => x.id !== p.id).concat(created);
      tpState.expandedId = null;
      tpState.activeId = created[0].id;
      tpState.viewMode = 'today';
      if (rng) tpState.lockedZoom = tpLockedZoomFor(p);
      tpState.dirty = true;
      renderTodayPlan();
      toast('已拆分为 ' + created.length + ' 个独立时刻，并为你放大了该区间方便拖动', 'ok');
    }
  };
  $('#homeTimeline').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-home-tp-id]');
    if (!chip) return;
    state.queueFocusedPointId = chip.dataset.homeTpId;
    switchHomeTab('queue');
  });
  const toggleApiAuto = async () => {
    const d = await getJSON('/api/api-session').catch(() => ({}));
    try { await postJSON('/api/api-session/auto-refresh', { enabled: !d.autoRefresh }); await loadApiSession(); } catch (e) { toast(e.message, 'bad'); }
  };
  $('#apiAutoSwitch').onclick = toggleApiAuto;
  $('#apiAutoSwitch').onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleApiAuto(); } };
  if ($('#btnApiImport')) $('#btnApiImport').onclick = async () => {
    const button = $('#btnApiImport');
    const raw = $('#apiImportJson')?.value.trim();
    const msg = $('#apiImportMsg');
    if (!raw) { toast('请先粘贴会话 JSON', 'warn'); return; }
    const body = { raw, account: state.config?.account || state.api?.account };
    button.disabled = true;
    if (msg) msg.textContent = '导入中…';
    try {
      let res;
      try {
        res = await postJSON('/api/api-session/import', body);
      } catch (e) {
        if (!e.result?.requiresConfirmation || !e.result.uid) throw e;
        const { nickname, uid } = e.result;
        const target = state.accounts?.accounts.find((account) => account.label === body.account)?.name || body.account || '当前账户';
        if (!window.confirm('确认将「' + target + '」绑定到抖音账号「' + (nickname || '未知昵称') + '」\nUID ' + uid + '？')) {
          if (msg) msg.textContent = '已取消绑定。';
          return;
        }
        res = await postJSON('/api/api-session/import', { ...body, confirmUid: uid });
      }
      if (msg) msg.textContent = res.valid ? ('导入成功（' + res.cookies + ' 条 cookies）') : ('已导入，但会话尚不完整：' + (res.reason || ''));
      toast('纯 API 会话已导入', res.valid ? 'ok' : 'warn');
      await Promise.all([loadApiSession(), loadHome()]);
    } catch (e) {
      if (msg) msg.textContent = '导入失败：' + e.message;
      toast('导入失败：' + e.message, 'bad');
    } finally {
      button.disabled = false;
    }
  };
  if ($('#ai_save')) $('#ai_save').onclick = () => persistAIConfig().catch((e) => { $('#aiMsg').textContent = '保存失败：' + e.message; toast('保存失败：' + e.message, 'bad'); });
  $('#ai_test').onclick = testAI;
  $('#ai_ask').onclick = askAI;
  $('#ai_draft').onclick = draftAI;
  $$('#aiModeSeg button').forEach((b) => b.onclick = () => setAIMode(b.dataset.aiMode));
  $('#db_save').onclick = saveDatabase;
  $('#db_test').onclick = testDatabase;
  if ($('#db_clear_url')) $('#db_clear_url').onclick = clearDatabaseUrl;
  $('#db_driver').onchange = () => {
    const driver = $('#db_driver').value;
    const sqlite = driver === 'sqlite';
    if ($('#dbSqliteWrap')) $('#dbSqliteWrap').hidden = !sqlite;
    if ($('#dbExternalFields')) $('#dbExternalFields').hidden = sqlite;
    ['db_host', 'db_port', 'db_name', 'db_user', 'db_password', 'db_url'].forEach((id) => { $('#' + id).disabled = sqlite; });
    $('#db_ssl').disabled = sqlite;
    const port = $('#db_port').value;
    if (driver === 'mysql' && (!port || port === '5432')) $('#db_port').value = 3306;
    if (driver === 'postgres' && (!port || port === '3306')) $('#db_port').value = 5432;
  };
  $('#eventsCfg').addEventListener('toggle', (e) => { if (e.target.open) loadCfgEvents(); });
}

function bindHomeActions() {
  $('#btnPause').onclick = () => control('pause');
  $('#btnResume').onclick = () => control('resume');
  $('#btnRestart').onclick = () => control('restart');
  $('#btnSendNow').onclick = triggerSendNow;
  $('#btnSlowStart').onclick = openSlowPanel;
  $('#btnSlowSetup').onclick = openSlowPanel;
  $('#btnSlowTop').onclick = slowTopAction;
  $('#btnSlowStop').onclick = stopSlow;
  $('#slowPanelClose').onclick = closeSlowPanel;
  $('#slowPanelCancel').onclick = closeSlowPanel;
  $('#slowPanelStart').onclick = startSlow;
  $('#slowBackdrop').addEventListener('pointerdown', closeSlowPanel);
  $('#slowDurationChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-slow-duration]');
    if (!b) return;
    state.slowDraft = { ...(state.slowDraft || {}), durationMin: Number(b.dataset.slowDuration) };
    $('#slowDuration').value = state.slowDraft.durationMin;
    updateSlowPanel(state.data.slow);
  });
  $('#slowRhythmChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-slow-rhythm]');
    if (!b) return;
    const parts = String(b.dataset.slowRhythm || '').split(',').map(Number);
    state.slowDraft = { ...(state.slowDraft || {}), minGapSec: parts[0], maxGapSec: parts[1] };
    $('#slowMinGap').value = parts[0];
    $('#slowMaxGap').value = parts[1];
    updateSlowPanel(state.data.slow);
  });
  ['#slowDuration', '#slowMinGap', '#slowMaxGap', '#slowMaxSends'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('input', () => updateSlowPanel(state.data.slow));
  });
  $('#slowFriend').addEventListener('change', () => updateSlowPanel(state.data.slow));
  const readToggle = $('#slowReadEnabled');
  if (readToggle) {
    const flip = () => {
      readToggle.classList.toggle('on');
      readToggle.setAttribute('aria-checked', String(readToggle.classList.contains('on')));
      const label = $('#slowReadState');
      if (label) label.textContent = readToggle.classList.contains('on') ? '开' : '关';
      updateSlowPanel(state.data.slow);
    };
    readToggle.onclick = flip;
    readToggle.onkeydown = (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        flip();
      }
    };
  }
  $('#homeEventsRefresh').onclick = loadHomeEvents;
  const arCard = $('#autoReadCard');
  if (arCard) {
    const flip = () => {
      if (!state.autoReadDraft) arSyncDraftFromServer(true);
      const draft = state.autoReadDraft;
      if (!draft) return;
      if (!draft.enabled && !draft.selectedUids.length) {
        toast('先选择至少一位好友，再开启自动已读', 'warn');
        return;
      }
      draft.enabled = !draft.enabled;
      if (!arValidationError(draft)) saveAutoRead(true);
      else { draft.dirty = true; renderAutoRead({ syncInputs: false }); }
    };
    const autoReadSwitch = $('#autoReadSwitch');
    if (autoReadSwitch) {
      autoReadSwitch.addEventListener('click', flip);
      autoReadSwitch.addEventListener('keydown', (e) => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); }
      });
    }
    arCard.addEventListener('click', (e) => {
      if (e.target.closest('#autoReadTogglePanel')) {
        state.autoReadExpanded = !state.autoReadExpanded;
        renderAutoRead({ syncInputs: false });
        return;
      }
      if (!state.autoReadDraft) arSyncDraftFromServer(true);
      const draft = state.autoReadDraft;
      if (!draft) return;
      const modeBtn = e.target.closest('[data-ar-mode]');
      if (modeBtn) {
        draft.windowEnabled = modeBtn.dataset.arMode === 'window';
        draft.dirty = true;
        renderAutoRead({ syncInputs: true });
        return;
      }
      const adjBtn = e.target.closest('[data-ar-adj]');
      if (adjBtn) {
        const [k, deltaStr] = String(adjBtn.dataset.arAdj).split(':');
        const delta = Number(deltaStr || 0);
        if (k === 'min') draft.minStr = String(Math.max(5, Math.min(43200, (Number(draft.minStr) || 5) + delta)));
        if (k === 'max') draft.maxStr = String(Math.max(5, Math.min(43200, (Number(draft.maxStr) || 5) + delta)));
        if (k === 'win') draft.winIntStr = String(Math.max(5, Math.min(43200, (Number(draft.winIntStr) || 5) + delta)));
        draft.dirty = true;
        renderAutoRead({ syncInputs: true });
        return;
      }
      const presetBtn = e.target.closest('[data-ar-range]');
      if (presetBtn) {
        const [a, b] = String(presetBtn.dataset.arRange).split(',');
        draft.minStr = a;
        draft.maxStr = b;
        draft.dirty = true;
        renderAutoRead({ syncInputs: true });
        return;
      }
      const outBtn = e.target.closest('[data-ar-outside]');
      if (outBtn) {
        draft.outside = outBtn.dataset.arOutside === 'pause' ? 'pause' : 'random';
        draft.dirty = true;
        renderAutoRead({ syncInputs: false });
        return;
      }
      if (e.target.closest('#autoReadSave')) { saveAutoRead(true); return; }
      if (e.target.closest('#autoReadDiscard')) {
        arSyncDraftFromServer(true);
        renderAutoRead({ syncInputs: true });
        toast('已还原上次保存的设置', 'ok');
      }
    });
    const onArInput = (e) => {
      if (!state.autoReadDraft) arSyncDraftFromServer(true);
      const draft = state.autoReadDraft;
      if (!draft) return;
      if (e.target.id === 'autoReadMinSec') draft.minStr = e.target.value;
      else if (e.target.id === 'autoReadMaxSec') draft.maxStr = e.target.value;
      else if (e.target.id === 'autoReadWindowIntervalSec') draft.winIntStr = e.target.value;
      else if (e.target.id === 'autoReadWindowStart') draft.windowStart = e.target.value || '09:00';
      else if (e.target.id === 'autoReadWindowEnd') draft.windowEnd = e.target.value || '23:00';
      else return;
      draft.dirty = true;
      renderAutoRead({ syncInputs: false });
    };
    arCard.addEventListener('input', onArInput);
    arCard.addEventListener('change', onArInput);
  }
  if ($('#autoReadNow')) $('#autoReadNow').addEventListener('click', autoReadNow);
  $('#footTime').textContent = '最近刷新 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  $('#acctRefresh').onclick = loadAccounts;
  $('#acctRenameBtn').onclick = async () => {
    const name = $('#acctRename').value.trim();
    if (!name) return;
    try { await postJSON('/api/accounts/rename', { name }); toast('已更新账户名称', 'ok'); await loadAccounts(); loadHome(); }
    catch (e) { $('#acctRenameMsg').textContent = '保存失败：' + e.message; }
  };
  const secFriends = $('#sec-friends');
  if (secFriends) {
    secFriends.addEventListener('click', (e) => {
      if (e.target.closest('#autoReadSelectAll')) {
        const dir = buildUnifiedDirectory();
        const hints = {};
        const uids = [];
        const source = dir.mutualEntries.length ? dir.mutualEntries : dir.allEntries;
        for (const entry of source) {
          if (!entry.uid) continue;
          uids.push(entry.uid);
          hints[entry.uid] = entry.name;
        }
        if (!uids.length) { toast('暂无可选择的互关好友', 'warn'); return; }
        saveAutoReadFriendsImmediate(uids, hints, '已将 ' + uids.length + ' 位好友加入自动已读');
        return;
      }
      if (e.target.closest('#autoReadClearAll')) {
        saveAutoReadFriendsImmediate([], {}, '已清空自动已读列表');
        return;
      }
      const chipSendOff = e.target.closest('[data-u-chip-send-off]');
      if (chipSendOff) {
        toggleUnifiedSend({
          id: chipSendOff.dataset.uId,
          uid: chipSendOff.dataset.uChipSendOff,
          name: chipSendOff.dataset.uName,
          enabled: false,
          isMutual: true,
        });
        return;
      }
      const chipReadOff = e.target.closest('[data-u-chip-read-off]');
      if (chipReadOff) {
        const uid = String(chipReadOff.dataset.uChipReadOff || '');
        const cur = ((state.autoRead && state.autoRead.config && state.autoRead.config.friends) || []).map((f) => String(f.uid || '')).filter(Boolean);
        saveAutoReadFriendsImmediate(cur.filter((x) => x !== uid), {}, '已取消自动已读：' + (chipReadOff.dataset.uName || uid));
        return;
      }
      const sendSw = e.target.closest('[data-u-send]');
      if (sendSw) {
        const sOn = sendSw.getAttribute('aria-checked') === 'true';
        toggleUnifiedSend({
          id: sendSw.dataset.uId,
          uid: sendSw.dataset.uSend,
          name: sendSw.dataset.uName,
          enabled: !sOn,
          isMutual: sendSw.dataset.uMutual === '1',
        });
        return;
      }
      const readSw = e.target.closest('[data-u-read]');
      if (readSw && !readSw.disabled) {
        const uid = String(readSw.dataset.uRead || '');
        const name = readSw.dataset.uName || uid;
        const rOn = readSw.getAttribute('aria-checked') === 'true';
        const cfgFriends = (state.autoRead && state.autoRead.config && state.autoRead.config.friends) || [];
        const cur = (state.autoReadDraft ? state.autoReadDraft.selectedUids : cfgFriends.map((f) => String(f.uid || ''))).filter(Boolean);
        const next = rOn ? cur.filter((x) => x !== uid) : [...cur.filter((x) => x !== uid), uid];
        const msg = rOn ? ('已取消自动已读：' + name) : ('已加入自动已读：' + name);
        saveAutoReadFriendsImmediate(next, { [uid]: name }, msg);
        return;
      }
      const delBtn = e.target.closest('[data-u-del]');
      if (delBtn) {
        deleteUnifiedFriend(delBtn.dataset.uDel);
      }
    });
  }
  $('#mutualTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mutual-tab]');
    if (!b) return;
    state.mutualTab = b.dataset.mutualTab || 'mutual';
    state.mutualSearch = '';
    if ($('#mutualSearch')) $('#mutualSearch').value = '';
    renderUnifiedFriends();
  });
  $('#mutualSearch').addEventListener('input', (e) => {
    state.mutualSearch = e.target.value;
    renderUnifiedFriends();
  });
  $('#newAcctQr').onclick = qrAddAccount;
  $('#dockerLoginFinish').onclick = finishLoginWorkspace;
  $('#dockerLoginClose').onclick = closeLoginWorkspace;
  $('#dockerLoginToggleRemote').onclick = () => {
    if (!loginWorkspace) return;
    loginWorkspace.showRemote = !loginWorkspace.showRemote;
    renderLoginWorkspace(loginWorkspace);
  };
  $('#dockerLoginDialog').addEventListener('cancel', (e) => {
    e.preventDefault();
    closeLoginWorkspace();
  });
  window.addEventListener('pagehide', () => {
    const workspace = loginWorkspace;
    if (workspace?.id && workspace.state !== 'exporting' && !workspaceTerminal(workspace)) {
      requestLoginWorkspace('cancel', { body: { id: workspace.id }, keepalive: true }).catch(() => {});
    }
  });
  $('#acctDetectName').onclick = async () => {
    const active = state.accounts && state.accounts.active;
    if (active) await detectAccountName(active);
  };
  $('#newAcctAdd').onclick = async () => {
    const name = $('#newAcctName').value.trim();
    const msg = $('#newAcctMsg');
    if (!name) { msg.textContent = '请填写账户名称'; return; }
    msg.textContent = '添加中…';
    try {
      const r = await postJSON('/api/accounts/add', {
        name,
        port: Number($('#newAcctPort').value) || undefined,
        friend: $('#newAcctFriend').value.trim(),
      });
      msg.textContent = '已添加 ' + (r.account && r.account.name || name) + '，正在重启调度…';
      toast(state.accounts?.dockerLogin ? '账户已添加，请点击该账户的「重新登录」' : '账户已添加，请切换后扫码登录', 'ok');
      await loadAccounts(); await loadHome();
    } catch (e) { msg.textContent = '添加失败：' + e.message; }
  };

}

function bindRecordsActions() {
  let searchTimer = null;
  $('#recSearch').addEventListener('input', (e) => {
    state.records.search = e.target.value;
    state.records.page = 1;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadRecords, 220);
  });
  $('#recBucket').addEventListener('change', (e) => { state.records.bucket = e.target.value; state.records.page = 1; loadRecords(); });
  $('#recResult').addEventListener('change', (e) => { state.records.result = e.target.value; state.records.page = 1; loadRecords(); });
  $('#recPrev').onclick = () => { state.records.page = Math.max(1, state.records.page - 1); loadRecords(); };
  $('#recNext').onclick = () => { state.records.page += 1; loadRecords(); };
  $('#recRefresh').onclick = loadRecords;
  $('#recEventsRefresh').onclick = loadRecEvents;
  $('#recCsv').onclick = exportCsv;
  $$('#recViewTabs [data-rec-tab]').forEach((b) => {
    b.addEventListener('click', () => switchRecordsTab(b.dataset.recTab));
  });
  let readTimer = null;
  if ($('#readSearch')) {
    $('#readSearch').addEventListener('input', (e) => {
      state.readRecords.search = e.target.value;
      state.readRecords.page = 1;
      clearTimeout(readTimer);
      readTimer = setTimeout(loadReadRecords, 220);
    });
  }
  if ($('#readKind')) $('#readKind').addEventListener('change', (e) => { state.readRecords.kind = e.target.value; state.readRecords.page = 1; loadReadRecords(); });
  if ($('#readResult')) $('#readResult').addEventListener('change', (e) => { state.readRecords.result = e.target.value; state.readRecords.page = 1; loadReadRecords(); });
  if ($('#readPrev')) $('#readPrev').onclick = () => { state.readRecords.page = Math.max(1, state.readRecords.page - 1); loadReadRecords(); };
  if ($('#readNext')) $('#readNext').onclick = () => { state.readRecords.page += 1; loadReadRecords(); };
  if ($('#readRefresh')) $('#readRefresh').onclick = loadReadRecords;
}

/* ================= 首页 · 今日待发视频队列 ================= */
function formatDurText(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (!sec) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}
function formatCompactCount(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return (v / 10000).toFixed(1) + 'w';
  return String(v);
}
const SWIMLANE_COLORS = ['#5b8cff', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4', '#a855f7'];
function swimlaneColorFor(name, friends) {
  const list = Array.isArray(friends) ? friends : [];
  const idx = list.findIndex((f) => f && f.name === name);
  return SWIMLANE_COLORS[(idx >= 0 ? idx : 0) % SWIMLANE_COLORS.length];
}
function switchHomeTab(tab, { scroll = true } = {}) {
  const next = tab === 'queue' ? 'queue' : 'overview';
  state.homeTab = next;
  const overview = $('#homeTabOverview');
  const queue = $('#homeTabQueue');
  if (overview) overview.hidden = next !== 'overview';
  if (queue) queue.hidden = next !== 'queue';
  $$('#homeTabs [data-home-tab]').forEach((btn) => {
    const on = btn.dataset.homeTab === next;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
  if (scroll) window.scrollTo({ top: 0, behavior: 'auto' });
  if (next === 'queue') {
    loadHomeScheduleConfig().catch(() => {});
    if (state.queueData) renderTodayVideos();
    loadTodayVideos().catch(() => {});
  }
}
function queuePointMin(p) {
  if (p && p.timeHm) {
    const m = hhmmMin(p.timeHm);
    if (m !== null) return m;
  }
  if (p && Number(p.startAt) > 0) {
    const dt = new Date(Number(p.startAt));
    return dt.getHours() * 60 + dt.getMinutes();
  }
  const fallback = p && (p.time || p.from);
  return hhmmMin(fallback) ?? 0;
}
function queuePointsForSave(points) {
  const day = (state.queueData && state.queueData.day) || localToday();
  return (Array.isArray(points) ? points : []).map((p) => {
    const hm = p.timeHm || p.resolvedTime || p.time || '09:00';
    const m = hhmmMin(hm);
    return {
      id: p.id,
      groupId: p.groupId || undefined,
      spread: !!p.spread,
      mode: p.mode || 'fixed',
      origin: p.origin || (p.mode === 'random' ? 'random' : 'fixed'),
      manual: !!p.manual,
      friend: p.friend || '',
      friendUid: p.friendUid || '',
      time: p.mode === 'fixed' ? hm : undefined,
      origTime: p.origTime || undefined,
      from: p.from || undefined,
      to: p.to || undefined,
      timeHm: hm,
      startAt: m !== null ? tpMinToMs(day, m) : p.startAt,
      count: Math.max(1, Number(p.count) || 1),
      status: p.status || 'pending',
      skippedByUser: !!p.skippedByUser,
    };
  });
}
async function persistQueuePlanChanges(nextPoints, successMsg = '已更新今日排班时刻') {
  const account = (state.queueData && state.queueData.account) || (state.data && state.data.account) || '';
  try {
    await postJSON('/api/today/plan', {
      action: 'save',
      account,
      points: queuePointsForSave(nextPoints),
    });
    if (successMsg) toast(successMsg, 'ok');
    await Promise.all([loadTodayVideos(), loadHome()]);
  } catch (e) {
    toast('调整失败：' + e.message, 'bad');
    loadTodayVideos().catch(() => {});
  }
}
async function saveHomeSchedule() {
  const conflict = scheduleConflict();
  if (conflict) {
    toast(conflict, 'bad');
    return;
  }
  const btn = $('#btnSaveHomeSchedule');
  if (btn) btn.disabled = true;
  try {
    const baseCfg = state.config || await getJSON('/api/config');
    const plan = scheduleDraft();
    const payload = {
      ...baseCfg,
      account: (state.accounts && state.accounts.active) || baseCfg.account,
      enabled: $('#c_enabled') ? $('#c_enabled').value === 'true' : (baseCfg.enabled !== false),
      schedulePoints: plan.points,
      scheduleRandomMode: ($('#c_random_mode') && $('#c_random_mode').value === 'shared') ? 'shared' : 'independent',
      burstMinSec: plan.minSec,
      burstMaxSec: plan.maxSec,
      burstDurationFloor: plan.floor,
      burstFallbackSec: plan.fallbackSec,
      weekendRandomEnabled: $('#c_weekend_switch') ? $('#c_weekend_switch').classList.contains('on') : (baseCfg.weekendRandomEnabled !== false),
      dailyReadEnabled: $('#c_daily_read_switch') ? $('#c_daily_read_switch').classList.contains('on') : (baseCfg.dailyReadEnabled !== false),
      generateToday: true,
    };
    const saved = await postJSON('/api/config', payload);
    state.config = saved.config || payload;
    state.queueFocusedPointId = null;
    hydrateScheduleFields(state.config);
    toast('排班已保存，正在自动同步泳道并生成今日视频', 'ok');
    await Promise.all([loadHome(), loadTodayVideos()]);
  } catch (e) {
    toast('保存排班失败：' + e.message, 'bad');
  } finally {
    if (btn) btn.disabled = false;
  }
}
function renderSwimlanes() {
  const grid = $('#swimlaneGrid');
  const d = state.queueData;
  if (!grid) return;
  if (!d) {
    grid.innerHTML = '<div class="vq-empty-box">加载多好友泳道中…</div>';
    return;
  }
  const friends = Array.isArray(d.friends) ? d.friends : [];
  const points = Array.isArray(d.points) ? d.points : [];
  const sum = d.summary || {};

  const lanes = friends.map((f, idx) => ({
    key: f.name,
    name: f.name,
    shortUid: f.shortUid || '',
    color: SWIMLANE_COLORS[idx % SWIMLANE_COLORS.length],
  }));
  const unboundPts = points.filter((p) => !p.friend || !lanes.some((l) => l.key === p.friend));
  if (unboundPts.length || !lanes.length) {
    lanes.push({ key: '__auto__', name: lanes.length ? '未指定/自动' : '全部发送', shortUid: '', color: '#5b8cff' });
  }

  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const z = state.swimlaneZoom && typeof state.swimlaneZoom === 'object' ? state.swimlaneZoom : null;
  const vStart = z ? Math.max(0, Math.min(1380, Math.round(Number(z.start) || 0))) : 0;
  const vEnd = z ? Math.max(vStart + 60, Math.min(1440, Math.round(Number(z.end) || 1440))) : 1440;
  const span = Math.max(60, vEnd - vStart);
  const pct = (m) => ((m - vStart) / span) * 100;
  grid.classList.toggle('is-zoomed', !!z);

  if ($('#btnSlZoom')) {
    $('#btnSlZoom').textContent = z
      ? `返回全天 24h (${tpToHm(vStart)}–${vEnd === 1440 ? '24:00' : tpToHm(vEnd)})`
      : '放大当前时段';
  }
  if ($('#slSummaryPill')) {
    const laneLabel = friends.length > 1 ? `${friends.length} 条泳道 · ` : '';
    const totalAll = (sum.pendingTotal || 0) + (sum.sent || 0);
    $('#slSummaryPill').textContent = `${laneLabel}${sum.prepared || 0}/${sum.pendingTotal || 0} 已预选` + (sum.sent ? ` · 已发 ${sum.sent}/${totalAll}` : '');
  }

  const step = z ? (span <= 210 ? 15 : 30) : 180;
  let rulerMarks = '';
  let gridLines = '';
  for (let m = vStart; m <= vEnd; m += step) {
    const left = pct(m);
    gridLines += `<div class="sl-grid-line" style="left:${left.toFixed(2)}%"></div>`;
    if (m === vStart) rulerMarks += `<span style="position:absolute;left:6px">${tpToHm(m)}</span>`;
    else if (m === vEnd) rulerMarks += `<span style="position:absolute;right:6px">${m === 1440 ? '24:00' : tpToHm(m)}</span>`;
    else rulerMarks += `<span style="position:absolute;left:${left.toFixed(2)}%;transform:translateX(-50%)">${tpToHm(m)}</span>`;
  }
  const nowInView = nowMin >= vStart && nowMin <= vEnd;
  const nowTag = nowInView
    ? `<div class="sl-now-tag" style="left:${pct(nowMin).toFixed(2)}%">${tpToHm(nowMin)} 现在</div>`
    : '';

  const seenBands = new Set();
  let bandsHtml = '';
  for (const p of points) {
    if (p.mode !== 'random' || !p.from || !p.to) continue;
    const bKey = p.from + '-' + p.to;
    if (seenBands.has(bKey)) continue;
    seenBands.add(bKey);
    const a = hhmmMin(p.from);
    const b = hhmmMin(p.to);
    if (a === null || b === null || b <= a) continue;
    const va = Math.max(vStart, a);
    const vb = Math.min(vEnd, b);
    if (vb <= va) continue;
    const bLabel = p.from + '–' + p.to;
    const tip = z ? '双击返回全天 24h' : `双击放大 ${bLabel} 时段`;
    bandsHtml += `<div class="sl-band" data-band-from="${a}" data-band-to="${b}" data-band-label="${esc(bLabel)}" title="${esc(tip)}" style="left:${pct(va).toFixed(2)}%;width:${(((vb - va) / span) * 100).toFixed(2)}%"><span class="sl-band-hint">${z ? '双击返回 24h' : '双击放大'}</span></div>`;
  }

  const headerHtml = `
    <div class="sl-row sl-ruler-row">
      <div class="sl-lane-label" style="cursor:default"><span class="muted" style="font-size:11.5px">好友泳道</span></div>
      <div class="sl-ruler-track" data-vstart="${vStart}" data-vend="${vEnd}" title="${z ? '双击返回全天 24h' : '双击放大该时段'}">${rulerMarks}${nowTag}</div>
    </div>
  `;

  const lanesHtml = lanes.map((lane) => {
    const lanePoints = points.filter((p) => (
      lane.key === '__auto__'
        ? (!p.friend || !friends.some((f) => f.name === p.friend))
        : p.friend === lane.key
    ));
    const activeSlots = lanePoints.filter((p) => p.status !== 'skipped' && p.status !== 'aborted').reduce((n, p) => n + p.count, 0);
    const isLaneSelected = state.queueFriendFilter === lane.key;
    const isDimmedLane = state.queueFriendFilter !== 'all' && state.queueFriendFilter !== lane.key && lane.key !== '__auto__';

    let lastLblPct = -99;
    let lastPosPct = -99;
    let overlapSlot = 0;
    const handlesHtml = lanePoints.map((p) => {
      const m = queuePointMin(p);
      if (m < vStart || m > vEnd) return '';
      const posPct = pct(m);
      const nearPrev = (posPct - lastPosPct) < (state.swimlaneZoom ? 2.2 : 2.6);
      overlapSlot = nearPrev ? ((overlapSlot + 1) % 3) : 0;
      lastPosPct = posPct;
      const topPct = overlapSlot === 0 ? 50 : (overlapSlot === 1 ? 30 : 70);
      const isActive = state.queueFocusedPointId === p.id;
      const showLbl = isActive || (posPct - lastLblPct >= (state.swimlaneZoom ? 2.8 : 4.6));
      if (showLbl) lastLblPct = posPct;
      const isPending = p.status === 'pending';
      const isDone = p.status === 'done';
      const isSkip = p.status === 'skipped' || p.status === 'aborted';
      const cls = [
        'sl-handle',
        isActive ? 'is-active' : '',
        isDone ? 'is-done' : '',
        isSkip ? 'is-skipped' : '',
        !isPending ? 'is-locked' : '',
        isDimmedLane ? 'is-dimmed' : '',
      ].filter(Boolean).join(' ');

      const previewRows = (p.slots || []).slice(0, 2).map((s) => {
        const v = s.video;
        const coverSrc = v && v.coverUrl ? `/api/video-cover?url=${encodeURIComponent(v.coverUrl)}` : '';
        return `
          <div class="sl-hover-row">
            <span class="sl-hover-thumb">${coverSrc ? `<img src="${esc(coverSrc)}" alt="" onerror="this.remove()">` : '▶'}</span>
            <div style="min-width:0;flex:1">
              <div class="sl-hover-title">${v ? esc(v.title || '无标题视频') : (s.manualCleared ? '已手动清除' : '待自动选片')}</div>
              <div class="sl-hover-sub">${v ? esc(v.bucket || '推荐') : '到点现选'}${s.locked ? ' 🔒' : ''}</div>
            </div>
          </div>
        `;
      }).join('');

      const knobBg = p.manual ? '#f59e0b' : lane.color;
      const knobTextColor = p.manual ? '#111' : '#fff';
      return `
        <div class="${cls}" data-sl-handle="${esc(p.id)}" data-sl-pending="${isPending ? '1' : '0'}" style="left:${posPct.toFixed(2)}%;top:${topPct}%">
          <div class="sl-hover-card">
            <div class="sl-hover-head">
              <b>${esc(lane.name)}</b>
              <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace">${esc(tpToHm(m))} · ${p.count}条</span>
            </div>
            ${previewRows}
            ${(p.slots || []).length > 2 ? `<div class="sl-hover-sub" style="color:var(--acc);margin-top:4px">还有 ${p.slots.length - 2} 条，点击聚焦</div>` : ''}
          </div>
          <div class="sl-knob" style="background:${knobBg};color:${knobTextColor}">${p.count > 1 ? '×' + p.count : (isDone ? '✓' : '1')}</div>
          <div class="sl-time-lbl${showLbl ? ' is-shown' : ''}">${esc(tpToHm(m))}</div>
        </div>
      `;
    }).join('');

    return `
      <div class="sl-row">
        <div class="sl-lane-label ${isLaneSelected ? 'is-selected' : ''}" data-sl-lane="${esc(lane.key)}" title="点击筛选只看 ${esc(lane.name)}">
          <div class="sl-lane-name"><span class="sl-lane-dot" style="background:${lane.color}"></span><span>${esc(lane.name)}</span></div>
          <div class="sl-lane-sub">${activeSlots} 条${lane.shortUid ? ' · ' + esc(lane.shortUid) : ''}</div>
        </div>
        <div class="sl-track" data-sl-track="${esc(lane.key)}" data-vstart="${vStart}" data-vend="${vEnd}">
          ${gridLines}${bandsHtml}
          ${nowInView ? `<div class="sl-now" style="left:${pct(nowMin).toFixed(2)}%"></div>` : ''}
          ${handlesHtml}
        </div>
      </div>
    `;
  }).join('');

  grid.innerHTML = headerHtml + lanesHtml;
}
function queueSlotMatches(slot, friends) {
  if (state.queueFriendFilter !== 'all' && slot.friend !== state.queueFriendFilter) return false;
  if (state.queueStatusFilter === 'pending' && slot.status !== 'pending') return false;
  if (state.queueStatusFilter === 'unpicked' && (slot.status !== 'pending' || slot.video)) return false;
  if (state.queueStatusFilter === 'locked' && (slot.status !== 'pending' || !slot.locked)) return false;
  const q = String(state.queueSearch || '').trim().toLowerCase();
  if (q) {
    const fObj = (friends || []).find((f) => f.name === slot.friend);
    const friendHay = slot.friend === 'auto'
      ? '自动轮换'
      : `${slot.friend} ${slot.friendUid || ''} ${fObj ? fObj.userid + ' ' + fObj.shortUid : ''}`;
    const v = slot.video;
    const videoHay = v ? `${v.title || ''} ${v.author || ''} ${v.bucket || ''} ${v.awemeId || ''}` : '尚未预选 自动选片';
    if (!`${friendHay} ${videoHay}`.toLowerCase().includes(q)) return false;
  }
  return true;
}
function syncQueuePoolOptions(pools) {
  const sel = $('#queuePoolSelect');
  if (!sel) return;
  const prev = sel.value;
  const names = [...new Set([...(Array.isArray(pools) ? pools : []), '默认推荐'])];
  sel.innerHTML = '<option value="">换片：任意分类</option>'
    + names.map((n) => `<option value="${esc(n)}">换片：${esc(n)}</option>`).join('');
  if (prev && names.includes(prev)) sel.value = prev;
}
function setQueueBusy(busy) {
  state.queueBusy = !!busy;
  for (const id of ['#btnQueuePrepare', '#btnQueueSwapAll', '#btnQueueRefresh', '#btnSlRerollAll', '#btnSlAddTemp']) {
    if ($(id)) $(id).disabled = state.queueBusy;
  }
}
function renderTodayVideos() {
  const d = state.queueData;
  const badge = $('#homeQueueBadge');
  if (!d) {
    if (badge) badge.textContent = '-';
    return;
  }
  const sum = d.summary || {};
  if (badge) badge.textContent = d.autoPreparing ? '生成中…' : `${sum.prepared || 0}/${sum.pendingTotal || 0}`;
  const autoBanner = $('#queueAutoBanner');
  if (autoBanner) {
    if (d.autoPreparing) {
      autoBanner.hidden = false;
      autoBanner.innerHTML = `<div class="vq-auto-banner-main"><span class="vq-auto-dot" aria-hidden="true"></span><span>正在后台自动生成今日待发视频，稍后将自动展示封面…</span></div>`;
    } else if (d.autoPrepareError && (sum.prepared || 0) < (sum.pendingTotal || 0)) {
      const errStr = String(d.autoPrepareError || '');
      const isSessionErr = /session|会话|old \(max|登录/i.test(errStr);
      const niceMsg = isSessionErr
        ? `纯 API 会话已过期或不可用（${errStr}），请先刷新会话后再自动生成待发视频`
        : `自动生成暂停：${errStr}（可点「补齐未预选」重试）`;
      autoBanner.hidden = false;
      autoBanner.innerHTML = `
        <div class="vq-auto-banner-main"><span class="vq-auto-dot" aria-hidden="true"></span><span>${esc(niceMsg)}</span></div>
        ${isSessionErr ? `<div class="vq-auto-banner-actions">
          <button class="btn primary sm" type="button" id="btnQueueRefreshSession">立即刷新会话</button>
          <button class="btn ghost sm" type="button" id="btnQueueGotoAccounts">前往账户页</button>
        </div>` : ''}
      `;
      if ($('#btnQueueRefreshSession')) {
        $('#btnQueueRefreshSession').onclick = async () => {
          const btn = $('#btnQueueRefreshSession');
          if (btn) { btn.disabled = true; btn.textContent = '刷新中…'; }
          try {
            await postJSON('/api/api-session/refresh', { account: state.data && state.data.account });
            toast('已触发刷新纯 API 会话，完成后将自动生成今日视频', 'ok');
          } catch (e) {
            toast('触发刷新失败：' + e.message, 'bad');
            if (btn) { btn.disabled = false; btn.textContent = '立即刷新会话'; }
          }
        };
      }
      if ($('#btnQueueGotoAccounts')) {
        $('#btnQueueGotoAccounts').onclick = () => navigate('accounts');
      }
    } else {
      autoBanner.hidden = true;
    }
  }
  if ($('#queueCacheCount')) $('#queueCacheCount').textContent = sum.cacheCount ?? 0;
  if ($('#queueRejectedCount')) $('#queueRejectedCount').textContent = sum.rejectedCount ?? 0;
  syncQueuePoolOptions(d.pools);
  renderSwimlanes();

  const friends = Array.isArray(d.friends) ? d.friends : [];
  const points = Array.isArray(d.points) ? d.points : [];
  if (state.queueFriendFilter !== 'all' && state.queueFriendFilter !== 'auto'
    && !friends.some((f) => f.name === state.queueFriendFilter)) {
    state.queueFriendFilter = 'all';
  }
  const counts = { all: 0, auto: 0 };
  for (const f of friends) counts[f.name] = 0;
  for (const p of points) {
    for (const s of p.slots || []) {
      counts.all += 1;
      if (s.friend === 'auto') counts.auto += 1;
      else counts[s.friend] = (counts[s.friend] || 0) + 1;
    }
  }
  const friendPills = [
    { key: 'all', label: '全部泳道', count: counts.all },
    ...friends.map((f, idx) => ({
      key: f.name,
      label: f.shortUid ? `${f.name} (${f.shortUid})` : f.name,
      count: counts[f.name] || 0,
      color: SWIMLANE_COLORS[idx % SWIMLANE_COLORS.length],
    })),
    ...(counts.auto > 0 ? [{ key: 'auto', label: '自动轮换', count: counts.auto }] : []),
  ];
  const pillsBox = $('#queueFriendPills');
  if (pillsBox) {
    pillsBox.innerHTML = friendPills.map((item) => `
      <button type="button" class="vq-pill ${state.queueFriendFilter === item.key ? 'active' : ''}" data-q-friend="${esc(item.key)}">
        ${item.color ? `<span class="sl-lane-dot" style="background:${item.color}"></span>` : ''}
        <span>${esc(item.label)}</span><b>${item.count}</b>
      </button>
    `).join('');
  }
  $$('#queueStatusPills [data-q-status]').forEach((b) => {
    b.classList.toggle('active', b.dataset.qStatus === state.queueStatusFilter);
  });

  const focusBox = $('#queueFocusBanner');
  if (focusBox) {
    const fp = state.queueFocusedPointId ? points.find((x) => String(x.id) === String(state.queueFocusedPointId)) : null;
    if (fp) {
      focusBox.innerHTML = `<button class="btn ghost sm" type="button" id="btnQueueClearFocus">已聚焦 ${esc((fp.friend ? fp.friend + ' · ' : '') + (fp.timeHm || fp.label))} · 显示全部</button>`;
    } else {
      state.queueFocusedPointId = null;
      focusBox.innerHTML = '';
    }
  }

  const timeline = $('#queueTimeline');
  if (!timeline) return;
  const sections = [];
  for (const p of points) {
    if (state.queueFocusedPointId && String(p.id) !== String(state.queueFocusedPointId)) continue;
    const matched = (p.slots || []).filter((s) => queueSlotMatches(s, friends));
    if (!matched.length) continue;
    const isDone = p.status === 'done';
    const isSkipped = p.status === 'skipped';
    const isAborted = p.status === 'aborted';
    const isInactive = isDone || isSkipped || isAborted;
    const isPending = p.status === 'pending';
    const statusText = isDone ? '已发送 ✓' : (isSkipped ? '已跳过' : (isAborted ? '已中止' : `待发送 · ${matched.length}/${p.count} 条`));
    const statusClass = isDone ? 'pill ok' : 'pill';
    const pointHm = p.timeHm || p.resolvedTime || p.time || '09:00';
    const laneColor = p.friend ? swimlaneColorFor(p.friend, friends) : '#5b8cff';
    const originHint = p.manual ? '已手调' : (p.mode === 'random' && p.from && p.to ? `${p.from}–${p.to} 随机` : '固定时刻');

    const slotsHtml = matched.map((s) => {
      const fObj = friends.find((f) => f.name === s.friend);
      const isSent = s.status === 'sent';
      const canEdit = s.status === 'pending' && !isInactive;
      const friendOpts = [
        `<option value="auto" ${s.friend === 'auto' ? 'selected' : ''}>自动轮换</option>`,
        ...friends.map((f) => `<option value="${esc(f.name)}" ${s.friend === f.name ? 'selected' : ''}>发给 ${esc(f.name)}${f.shortUid ? ' (' + esc(f.shortUid) + ')' : ''}</option>`),
      ].join('');

      if (!s.video) {
        return `
          <div class="vq-slot empty ${isSent ? 'sent' : ''}">
            <div class="vq-slot-main">
              <div class="vq-cover">${isSent ? '已发' : (d.autoPreparing ? '生成中' : '待选')}</div>
              <div class="vq-info">
                <div class="vq-title">第 ${s.slot + 1} 条 · ${isSent ? '已发送' : (s.manualCleared ? '已手动清除预选' : (d.autoPreparing ? '正在自动生成视频…' : '尚未预选视频'))}</div>
                <div class="vq-meta">${isSent ? '该条已完成投递' : (s.manualCleared ? '不会自动覆盖，到点将按配置自动选片，或手动选一条' : '系统会自动预选；也可手动点击选一条预览')}</div>
              </div>
            </div>
            <div class="vq-side">
              ${canEdit ? `
                <select class="vq-select" data-q-action="friend" data-pid="${esc(p.id)}" data-slot="${s.slot}" aria-label="指定接收好友">${friendOpts}</select>
                <div class="vq-btns">
                  <button class="btn primary sm" type="button" data-q-action="swap" data-pid="${esc(p.id)}" data-slot="${s.slot}" ${state.queueBusy ? 'disabled' : ''}>选一条预览</button>
                </div>
              ` : `<span class="pill">${s.friend === 'auto' ? '自动轮换' : esc(s.friend)}</span>`}
            </div>
          </div>
        `;
      }

      const v = s.video;
      const dur = formatDurText(v.durationMs);
      const coverSrc = v.coverUrl ? `/api/video-cover?url=${encodeURIComponent(v.coverUrl)}` : '';
      const coverInner = coverSrc
        ? `<img src="${esc(coverSrc)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : '<span>视频</span>';
      return `
        <div class="vq-slot ${isSent ? 'sent' : ''}">
          <div class="vq-slot-main">
            <a class="vq-cover" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer" title="新标签打开抖音原视频">
              ${coverInner}
              ${dur ? `<span class="vq-cover-dur">${esc(dur)}</span>` : ''}
            </a>
            <div class="vq-info">
              <div class="vq-tags">
                ${v.bucket ? `<span class="vq-tag">${esc(v.bucket)}</span>` : ''}
                <span class="vq-tag friend">→ ${s.friend === 'auto' ? '自动轮换' : esc(s.friend) + (fObj && fObj.shortUid ? ' ' + esc(fObj.shortUid) : '')}</span>
                ${s.locked && canEdit ? '<span class="vq-tag lock">已锁定</span>' : ''}
              </div>
              <a class="vq-title" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(v.title || '无标题视频')}</a>
              <div class="vq-meta">
                ${v.author ? `<span>@${esc(v.author)}</span>` : ''}
                <span>❤ ${formatCompactCount(v.likes)}</span>
                ${v.comments ? `<span>💬 ${formatCompactCount(v.comments)}</span>` : ''}
                <a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">看原视频 ↗</a>
              </div>
            </div>
          </div>
          <div class="vq-side">
            ${canEdit ? `
              <select class="vq-select" data-q-action="friend" data-pid="${esc(p.id)}" data-slot="${s.slot}" aria-label="指定接收好友">${friendOpts}</select>
              <div class="vq-btns">
                <button class="btn soft sm" type="button" data-q-action="swap" data-pid="${esc(p.id)}" data-slot="${s.slot}" ${state.queueBusy ? 'disabled' : ''}>换一条</button>
                <button class="btn ghost sm" type="button" data-q-action="lock" data-pid="${esc(p.id)}" data-slot="${s.slot}" ${state.queueBusy ? 'disabled' : ''}>${s.locked ? '取消锁' : '锁定'}</button>
                <button class="btn ghost sm" type="button" data-q-action="clear" data-pid="${esc(p.id)}" data-slot="${s.slot}" ${state.queueBusy ? 'disabled' : ''}>清除</button>
              </div>
            ` : `<span class="pill ${isSent ? 'ok' : ''}">${isSent ? '已发给 ' : ''}${s.friend === 'auto' ? '自动轮换' : esc(s.friend)}</span>`}
          </div>
        </div>
      `;
    }).join('');

    sections.push(`
      <div class="card vq-point ${state.queueFocusedPointId === p.id ? 'is-focused' : ''}">
        <div class="vq-point-head">
          <div class="vq-point-title">
            ${p.friend ? `<span class="vq-friend-chip"><span class="sl-lane-dot" style="background:${laneColor}"></span>${esc(p.friend)}</span>` : ''}
            <div class="vq-point-time-ctrl">
              <input type="time" data-q-action="pt-time" data-pid="${esc(p.id)}" value="${esc(pointHm)}" ${isPending ? '' : 'disabled'} aria-label="修改发送时刻">
              ${isPending ? `
                <div class="tp-shift-group">
                  <button type="button" data-q-action="pt-shift" data-pid="${esc(p.id)}" data-delta="-15">-15m</button>
                  <button type="button" data-q-action="pt-shift" data-pid="${esc(p.id)}" data-delta="15">+15m</button>
                </div>
              ` : ''}
              ${isPending && p.mode === 'random' && p.from && p.to ? `<button class="btn soft sm" type="button" data-q-action="pt-reroll" data-pid="${esc(p.id)}">重随</button>` : ''}
            </div>
            <span class="muted" style="font-size:12px">${esc(originHint)}</span>
            <span class="${statusClass}">${statusText}</span>
          </div>
          <div class="vq-btns">
            ${!isInactive ? `<button class="btn ghost sm" type="button" data-q-action="swap-point" data-pid="${esc(p.id)}" ${state.queueBusy ? 'disabled' : ''}>↻ 换本组</button>` : ''}
            ${!isDone && !isAborted ? `<button class="btn ghost sm" type="button" data-q-action="pt-skip" data-pid="${esc(p.id)}">${isSkipped ? '恢复' : '跳过'}</button>` : ''}
          </div>
        </div>
        <div class="vq-slots">${slotsHtml}</div>
      </div>
    `);
  }

  timeline.innerHTML = sections.length
    ? sections.join('')
    : `<div class="card vq-empty-box">
        <div>当前筛选条件下没有待发视频</div>
        <button class="btn soft sm" type="button" id="btnQueueResetFilter">重置筛选</button>
      </div>`;
  if ($('#btnQueueResetFilter')) {
    $('#btnQueueResetFilter').onclick = () => {
      state.queueFriendFilter = 'all';
      state.queueStatusFilter = 'all';
      state.queueFocusedPointId = null;
      state.queueSearch = '';
      if ($('#queueSearch')) $('#queueSearch').value = '';
      if ($('#queueSearchClear')) $('#queueSearchClear').hidden = true;
      renderTodayVideos();
    };
  }
}
async function loadTodayVideos() {
  if (!hasAccounts()) return;
  const acc = state.data && state.data.account ? `?account=${encodeURIComponent(state.data.account)}` : '';
  const data = await getJSON('/api/today/videos' + acc);
  state.queueData = data;
  renderTodayVideos();
  clearTimeout(state.queueAutoTimer);
  if (data && data.autoPreparing) {
    state.queueAutoTimer = setTimeout(() => {
      if (state.view === 'home' && !state.queueBusy) loadTodayVideos().catch(() => {});
    }, 1800);
  }
}
async function prepareTodayVideos({ pointId = null, replaceUnlocked = false } = {}) {
  if (state.queueBusy) return;
  setQueueBusy(true);
  renderTodayVideos();
  try {
    const pool = $('#queuePoolSelect') ? $('#queuePoolSelect').value : '';
    const out = await postJSON('/api/today/videos/prepare', {
      account: state.data && state.data.account,
      pointId,
      pool,
      replaceUnlocked,
      friendFilter: replaceUnlocked ? state.queueFriendFilter : 'all',
    });
    state.queueData = out;
    renderTodayVideos();
    if (out.changed > 0) {
      toast(replaceUnlocked ? `已更换 ${out.changed} 条未锁定视频` : `已预选 ${out.changed} 条今日待发视频`, 'ok');
    } else if (out.errors && out.errors.length) {
      toast('预选失败：' + out.errors[0], 'bad');
    } else {
      toast(replaceUnlocked ? '当前筛选下没有可更换的未锁定视频' : '今日所有待发槽位均已预选', 'ok');
    }
  } catch (e) {
    toast('预选失败：' + e.message, 'bad');
  } finally {
    setQueueBusy(false);
    renderTodayVideos();
  }
}
async function swapTodayVideo(pointId, slot) {
  if (state.queueBusy) return;
  setQueueBusy(true);
  renderTodayVideos();
  try {
    const pool = $('#queuePoolSelect') ? $('#queuePoolSelect').value : '';
    const out = await postJSON('/api/today/videos/swap', {
      account: state.data && state.data.account,
      pointId,
      slot,
      pool,
    });
    state.queueData = out;
    toast(out.fromCache ? '已从缓存秒换一条新视频' : '已换一条新视频', 'ok');
  } catch (e) {
    toast('换片失败：' + e.message, 'bad');
  } finally {
    setQueueBusy(false);
    renderTodayVideos();
  }
}
async function updateTodayVideoSlot(pointId, slot, patch) {
  try {
    const out = await postJSON('/api/today/videos', {
      account: state.data && state.data.account,
      pointId,
      slot,
      ...patch,
    }, 'PATCH');
    state.queueData = out;
    renderTodayVideos();
    if (patch.clear) toast('已手动清除预选（不会自动回填，到点自动现选）', 'ok');
    else if (patch.locked !== undefined) toast(patch.locked ? '已锁定该条视频' : '已取消锁定', 'ok');
    else if (patch.friend !== undefined) toast(`已调整收件人为：${patch.friend === 'auto' ? '自动轮换' : patch.friend}`, 'ok');
  } catch (e) {
    toast('更新失败：' + e.message, 'bad');
  }
}
function bindHomeVideoQueue() {
  if ($('#homeTabs')) {
    $('#homeTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-home-tab]');
      if (btn) switchHomeTab(btn.dataset.homeTab);
    });
    $('#homeTabs').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const tabs = $$('#homeTabs [data-home-tab]');
      const i = tabs.findIndex((b) => b.dataset.homeTab === state.homeTab);
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      if (next) { e.preventDefault(); next.focus(); switchHomeTab(next.dataset.homeTab); }
    });
  }
  if ($('#btnToggleHomeRules')) {
    $('#btnToggleHomeRules').onclick = () => {
      state.homeRulesOpen = !state.homeRulesOpen;
      if ($('#homeRulesBody')) $('#homeRulesBody').hidden = !state.homeRulesOpen;
      $('#btnToggleHomeRules').setAttribute('aria-expanded', String(state.homeRulesOpen));
      $('#btnToggleHomeRules').textContent = state.homeRulesOpen ? '收起排班设置 ▴' : '展开排班设置 ▾';
    };
  }
  if ($('#btnToggleHomeRhythm')) {
    $('#btnToggleHomeRhythm').onclick = () => {
      state.homeRhythmOpen = !state.homeRhythmOpen;
      if ($('#homeRhythmBody')) $('#homeRhythmBody').hidden = !state.homeRhythmOpen;
      $('#btnToggleHomeRhythm').setAttribute('aria-expanded', String(state.homeRhythmOpen));
      $('#btnToggleHomeRhythm').textContent = state.homeRhythmOpen ? '⚙ 收起节奏与偏好 ▴' : '⚙ 节奏与偏好 ▾';
    };
  }
  if ($('#randomModeSeg')) {
    $('#randomModeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('[data-random-mode]');
      if (!b) return;
      setRandomModeUI(b.dataset.randomMode);
      state.homeScheduleDirty = true;
    });
  }
  $$('[data-sched-preset]').forEach((b) => {
    b.addEventListener('click', () => {
      applyConfigPreset(b.dataset.schedPreset);
    });
  });
  if ($('#btnSaveHomeSchedule')) $('#btnSaveHomeSchedule').onclick = saveHomeSchedule;
  function zoomToBandRange(fromMin, toMin, label) {
    const pad = 15;
    const start = Math.max(0, Math.floor((fromMin - pad) / 15) * 15);
    const end = Math.min(1440, Math.max(start + 90, Math.ceil((toMin + pad) / 15) * 15));
    state.swimlaneZoom = { start, end, label: label || `${tpToHm(fromMin)}–${tpToHm(toMin)}` };
  }
  if ($('#btnSlZoom')) {
    $('#btnSlZoom').onclick = () => {
      if (state.swimlaneZoom) {
        state.swimlaneZoom = null;
      } else {
        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        const pts = (state.queueData && Array.isArray(state.queueData.points)) ? state.queueData.points : [];
        const hit = pts.find((p) => {
          if (p.mode !== 'random' || !p.from || !p.to) return false;
          const a = hhmmMin(p.from);
          const b = hhmmMin(p.to);
          return a !== null && b !== null && nowMin >= a && nowMin <= b;
        });
        if (hit) {
          zoomToBandRange(hhmmMin(hit.from), hhmmMin(hit.to), hit.from + '–' + hit.to);
        } else {
          const center = Math.max(120, Math.min(1320, nowMin));
          const start = Math.max(0, Math.floor((center - 150) / 30) * 30);
          state.swimlaneZoom = { start, end: Math.min(1440, start + 300), label: '当前时段' };
        }
      }
      renderSwimlanes();
    };
  }
  if ($('#btnSlRerollAll')) {
    $('#btnSlRerollAll').onclick = async () => {
      const account = (state.queueData && state.queueData.account) || (state.data && state.data.account) || '';
      try {
        const res = await postJSON('/api/today/plan', { action: 'reroll', account, persist: true });
        toast(res.changed > 0 ? `已重新随机 ${res.changed} 个未手调时刻` : '当前没有可重随的随机时刻', 'ok');
        await Promise.all([loadTodayVideos(), loadHome()]);
      } catch (e) { toast('重随失败：' + e.message, 'bad'); }
    };
  }
  if ($('#btnSlAddTemp')) {
    $('#btnSlAddTemp').onclick = async () => {
      if (!state.queueData) return;
      const friends = Array.isArray(state.queueData.friends) && state.queueData.friends.length
        ? state.queueData.friends
        : [{ name: '', userid: '' }];
      const now = new Date();
      const baseMin = Math.min(23 * 60 + 40, now.getHours() * 60 + now.getMinutes() + 15);
      const nextPts = [...(state.queueData.points || [])];
      friends.forEach((f, idx) => {
        const m = Math.min(23 * 60 + 55, baseMin + idx * 5);
        nextPts.push({
          id: `temp_${Date.now()}_${idx}`,
          mode: 'fixed',
          origin: 'temp',
          manual: true,
          friend: f.name || '',
          friendUid: f.userid || '',
          timeHm: tpToHm(m),
          count: 1,
          status: 'pending',
        });
      });
      await persistQueuePlanChanges(nextPts, `已为 ${friends.length} 位好友各添加 1 个临时发送点，正在自动生成视频`);
    };
  }
  if ($('#btnQueuePrepare')) $('#btnQueuePrepare').onclick = () => prepareTodayVideos({ replaceUnlocked: false });
  if ($('#btnQueueSwapAll')) $('#btnQueueSwapAll').onclick = () => prepareTodayVideos({ replaceUnlocked: true });
  if ($('#btnQueueRefresh')) $('#btnQueueRefresh').onclick = () => loadTodayVideos().then(() => toast('已刷新待发队列', 'ok')).catch((e) => toast('刷新失败：' + e.message, 'bad'));
  if ($('#queueFriendPills')) {
    $('#queueFriendPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-q-friend]');
      if (!btn) return;
      state.queueFriendFilter = btn.dataset.qFriend;
      state.queueFocusedPointId = null;
      renderTodayVideos();
    });
  }
  if ($('#queueStatusPills')) {
    $('#queueStatusPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-q-status]');
      if (!btn) return;
      state.queueStatusFilter = btn.dataset.qStatus;
      renderTodayVideos();
    });
  }
  if ($('#queueFocusBanner')) {
    $('#queueFocusBanner').addEventListener('click', (e) => {
      if (e.target.closest('#btnQueueClearFocus')) {
        state.queueFocusedPointId = null;
        renderTodayVideos();
      }
    });
  }
  if ($('#queueSearch')) {
    $('#queueSearch').addEventListener('input', (e) => {
      state.queueSearch = e.target.value;
      if ($('#queueSearchClear')) $('#queueSearchClear').hidden = !state.queueSearch.trim();
      renderTodayVideos();
    });
  }
  if ($('#queueSearchClear')) {
    $('#queueSearchClear').onclick = () => {
      state.queueSearch = '';
      if ($('#queueSearch')) $('#queueSearch').value = '';
      $('#queueSearchClear').hidden = true;
      renderTodayVideos();
    };
  }
  const slGrid = $('#swimlaneGrid');
  if (slGrid) {
    let drag = null;
    slGrid.addEventListener('pointerdown', (e) => {
      const handle = e.target.closest('[data-sl-handle]');
      if (!handle) return;
      const pid = handle.dataset.slHandle;
      const isPending = handle.dataset.slPending === '1';
      const track = handle.closest('.sl-track');
      if (!track || !state.queueData) return;
      drag = { pid, isPending, track, startX: e.clientX, moved: false };
      if (isPending) {
        handle.classList.add('is-dragging');
        if (handle.setPointerCapture) handle.setPointerCapture(e.pointerId);
      }
    });
    slGrid.addEventListener('pointermove', (e) => {
      if (!drag || !drag.isPending || !state.queueData) return;
      if (Math.abs(e.clientX - drag.startX) > 4) drag.moved = true;
      if (!drag.moved) return;
      const rect = drag.track.getBoundingClientRect();
      const vStart = Number(drag.track.dataset.vstart) || 0;
      const vEnd = Number(drag.track.dataset.vend) || 1440;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const snap = state.swimlaneZoom ? 1 : 5;
      const nextMin = Math.max(0, Math.min(1439, Math.round((vStart + ratio * (vEnd - vStart)) / snap) * snap));
      const pt = (state.queueData.points || []).find((x) => String(x.id) === String(drag.pid));
      if (pt) {
        const nextHm = tpToHm(nextMin);
        if (pt.timeHm !== nextHm) {
          pt.timeHm = nextHm;
          pt.resolvedTime = nextHm;
          pt.manual = true;
          const handle = slGrid.querySelector(`[data-sl-handle="${CSS.escape(drag.pid)}"]`);
          if (handle) {
            handle.style.left = (((nextMin - vStart) / Math.max(1, vEnd - vStart)) * 100).toFixed(2) + '%';
            const lbl = handle.querySelector('.sl-time-lbl');
            if (lbl) lbl.textContent = nextHm;
          }
        }
      }
    });
    const finishDrag = async () => {
      if (!drag) return;
      const { pid, moved, isPending } = drag;
      drag = null;
      if (!moved) {
        state.queueFocusedPointId = state.queueFocusedPointId === pid ? null : pid;
        renderTodayVideos();
      } else if (isPending && state.queueData) {
        const pt = (state.queueData.points || []).find((x) => String(x.id) === String(pid));
        await persistQueuePlanChanges(state.queueData.points, pt ? `已调整发送时刻至 ${pt.timeHm}` : '已更新时刻');
      }
    };
    slGrid.addEventListener('pointerup', finishDrag);
    slGrid.addEventListener('pointercancel', finishDrag);
    slGrid.addEventListener('click', (e) => {
      const laneEl = e.target.closest('[data-sl-lane]');
      if (!laneEl) return;
      const key = laneEl.dataset.slLane;
      if (key === '__auto__') return;
      state.queueFriendFilter = state.queueFriendFilter === key ? 'all' : key;
      state.queueFocusedPointId = null;
      renderTodayVideos();
    });
    slGrid.addEventListener('dblclick', (e) => {
      if (e.target.closest('[data-sl-handle]') || e.target.closest('[data-sl-lane]')) return;
      if (state.swimlaneZoom) {
        state.swimlaneZoom = null;
        renderSwimlanes();
        return;
      }
      const band = e.target.closest('.sl-band');
      if (band) {
        const fromMin = Number(band.dataset.bandFrom);
        const toMin = Number(band.dataset.bandTo);
        if (Number.isFinite(fromMin) && Number.isFinite(toMin) && toMin > fromMin) {
          zoomToBandRange(fromMin, toMin, band.dataset.bandLabel);
          renderSwimlanes();
          return;
        }
      }
      const track = e.target.closest('.sl-track, .sl-ruler-track');
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const vStart = Number(track.dataset.vstart) || 0;
      const vEnd = Number(track.dataset.vend) || 1440;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const clickMin = vStart + ratio * (vEnd - vStart);
      const pts = (state.queueData && Array.isArray(state.queueData.points)) ? state.queueData.points : [];
      const hit = pts.find((p) => {
        if (p.mode !== 'random' || !p.from || !p.to) return false;
        const a = hhmmMin(p.from);
        const b = hhmmMin(p.to);
        return a !== null && b !== null && clickMin >= a && clickMin <= b;
      });
      if (hit) {
        zoomToBandRange(hhmmMin(hit.from), hhmmMin(hit.to), hit.from + '–' + hit.to);
      } else {
        const start = Math.max(0, Math.floor((clickMin - 90) / 30) * 30);
        state.swimlaneZoom = { start, end: Math.min(1440, start + 180), label: `${tpToHm(clickMin)} 附近` };
      }
      renderSwimlanes();
    });
  }
  if ($('#queueTimeline')) {
    $('#queueTimeline').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-q-action]');
      if (!btn || btn.tagName === 'SELECT' || btn.tagName === 'INPUT') return;
      const action = btn.dataset.qAction;
      const pid = btn.dataset.pid;
      const slot = Number(btn.dataset.slot);
      if (action === 'swap') swapTodayVideo(pid, slot);
      else if (action === 'swap-point') prepareTodayVideos({ pointId: pid, replaceUnlocked: true });
      else if (action === 'clear') updateTodayVideoSlot(pid, slot, { clear: true });
      else if (action === 'lock') {
        const pt = state.queueData && (state.queueData.points || []).find((x) => String(x.id) === String(pid));
        const sl = pt && (pt.slots || []).find((x) => Number(x.slot) === slot);
        updateTodayVideoSlot(pid, slot, { locked: !(sl && sl.locked) });
      } else if (action === 'pt-shift' && state.queueData) {
        const delta = Number(btn.dataset.delta) || 0;
        const pts = (state.queueData.points || []).map((x) => {
          if (String(x.id) !== String(pid)) return x;
          const nextMin = Math.max(0, Math.min(1439, queuePointMin(x) + delta));
          const hm = tpToHm(nextMin);
          return { ...x, timeHm: hm, resolvedTime: hm, manual: true };
        });
        await persistQueuePlanChanges(pts, '已微调发送时刻');
      } else if (action === 'pt-reroll' && state.queueData) {
        const account = state.queueData.account || (state.data && state.data.account) || '';
        try {
          await postJSON('/api/today/plan', { action: 'reroll', account, targetId: pid, persist: true });
          toast('已重新随机该时刻', 'ok');
          await Promise.all([loadTodayVideos(), loadHome()]);
        } catch (err) { toast('重随失败：' + err.message, 'bad'); }
      } else if (action === 'pt-skip' && state.queueData) {
        const pts = (state.queueData.points || []).map((x) => {
          if (String(x.id) !== String(pid)) return x;
          const nextSkip = x.status !== 'skipped';
          return { ...x, status: nextSkip ? 'skipped' : 'pending', skippedByUser: nextSkip };
        });
        await persistQueuePlanChanges(pts, '已更新该时刻状态');
      }
    });
    $('#queueTimeline').addEventListener('change', async (e) => {
      const sel = e.target.closest('select[data-q-action="friend"]');
      if (sel) {
        updateTodayVideoSlot(sel.dataset.pid, Number(sel.dataset.slot), { friend: sel.value });
        return;
      }
      const timeInp = e.target.closest('input[data-q-action="pt-time"]');
      if (timeInp && timeInp.value && state.queueData) {
        const pid = timeInp.dataset.pid;
        const pts = (state.queueData.points || []).map((x) => (
          String(x.id) === String(pid)
            ? { ...x, timeHm: timeInp.value, resolvedTime: timeInp.value, manual: true }
            : x
        ));
        await persistQueuePlanChanges(pts, `时刻已更新为 ${timeInp.value}`);
      }
    });
  }
}

function bindHeaderExpand() {
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  let frame = 0;
  const apply = () => {
    frame = 0;
    const raw = Math.max(0, Math.min(1, window.scrollY / 140));
    const p = raw * raw * (3 - 2 * raw);
    bar.style.setProperty('--head-title-scale', (1 - 0.05 * p).toFixed(3));
    bar.style.setProperty('--head-sub-opacity', (1 - 0.7 * p).toFixed(3));
    bar.style.setProperty('--head-sub-y', (-2 * p).toFixed(2) + 'px');
  };
  const onScroll = () => { if (!frame) frame = requestAnimationFrame(apply); };
  window.addEventListener('scroll', onScroll, { passive: true });
  apply();
}

function bindAmbientBackground() {
  const layer = $('#ambientBg');
  if (!layer) return;
  const blobs = $$('.ambient-blob', layer);
  const paint = () => {
    const w = window.innerWidth || 1200;
    const h = window.innerHeight || 800;
    const size = blobs[0] ? blobs[0].offsetWidth || 700 : 700;
    if (blobs[0]) blobs[0].style.transform = `translate3d(${0.76 * w - size / 2}px, ${0.22 * h - size / 2}px, 0)`;
    if (blobs[1]) blobs[1].style.transform = `translate3d(${0.22 * w - size / 2}px, ${0.78 * h - size / 2}px, 0)`;
    layer.style.setProperty('--ambient-hue', '224');
  };
  paint();
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(paint, 120);
  }, { passive: true });
}

async function init() {
  bindNav(); bindSideAccount(); bindHomeActions(); bindHomeVideoQueue(); bindConfigActions(); bindRecordsActions(); bindAIChat(); bindHintTips(); bindDiagnosticsActions();
  bindHeaderExpand();
  bindAmbientBackground();
  applyTheme(document.documentElement.dataset.theme || 'dark', false);
  $('#themeToggle').onclick = toggleTheme;
  // Accounts come first: with zero accounts (after deleting them all) the panel boots into the
  // 账户 page empty state instead of firing account-scoped requests that cannot succeed.
  try { state.accounts = await getJSON('/api/accounts'); } catch (e) { /* loadAccounts will report it */ }
  navigate(hasAccounts() ? 'home' : 'accounts');
  let lastAutoRefreshAt = Date.now();
  const refreshActiveView = () => {
    if (document.hidden || tpState.draggingId || state.slowPanelOpen) return;
    if (!$('#poolPanel').hidden || $('#dockerLoginDialog').open) return;
    lastAutoRefreshAt = Date.now();
    if (state.view === 'home') loadHome();
    else if (state.view === 'records') loadRecords();
    else if (state.view === 'accounts') loadAccounts();
  };
  setInterval(refreshActiveView, 15000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastAutoRefreshAt >= 15000) refreshActiveView();
  });
  setInterval(() => { if (!document.hidden && state.view === 'home') { tickSlow(); tickAutoReadCountdown(); } }, 1000);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.slowPanelOpen) closeSlowPanel();
  });
}
exposeHbBridge();
init();
emitHbState();
}
