<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import appIconUrl from '../assets/app-icon.png';

const VIEW_LABELS = {
  home: '首页',
  accounts: '账户',
  config: '配置',
  records: '记录',
  diagnostics: '排查',
};

const TABS = [
  { id: 'home', icon: '🏠', label: '首页' },
  { id: 'accounts', icon: '👤', label: '账户' },
  { id: 'config', icon: '⚙️', label: '配置' },
  { id: 'records', icon: '📋', label: '记录' },
  { id: 'diagnostics', icon: '🩺', label: '排查' },
];

const drawerOpen = ref(false);
const authEnabled = ref(false);
const username = ref('');
const loggingOut = ref(false);
const switchingLabel = ref('');

const snap = ref({
  view: 'home',
  theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  activeAccountName: '-',
  activeAccountLabel: '',
  activeEnabled: false,
  svcText: '检查中…',
  svcType: '',
  slowActive: false,
  slowText: '开始慢递',
  sendDisabled: false,
  diagErrors: 0,
  accounts: [],
});

const pageTitle = computed(() => VIEW_LABELS[snap.value.view] || '火花计划');

const dotColor = computed(() => {
  if (snap.value.svcType === 'ok') return 'var(--ok)';
  if (snap.value.svcType === 'bad') return 'var(--bad)';
  if (snap.value.svcType === 'warn') return 'var(--warn)';
  return 'var(--dim2)';
});

function syncSnapshot() {
  const b = window.__hbBridge;
  if (!b || typeof b.getSnapshot !== 'function') return;
  const s = b.getSnapshot();
  if (s) snap.value = { ...snap.value, ...s };
}

function go(view) {
  drawerOpen.value = false;
  window.__hbBridge?.navigate?.(view);
}

function toggleTheme() {
  window.__hbBridge?.toggleTheme?.();
  syncSnapshot();
}

function triggerSend() {
  window.__hbBridge?.triggerSendNow?.();
}

function runControl(action) {
  drawerOpen.value = false;
  window.__hbBridge?.control?.(action);
}

function openSlow() {
  drawerOpen.value = false;
  window.__hbBridge?.slowTopAction?.();
}

async function switchAccount(label) {
  if (!label || switchingLabel.value) return;
  switchingLabel.value = label;
  try {
    await window.__hbBridge?.quickSwitchAccount?.(label);
    drawerOpen.value = false;
  } finally {
    switchingLabel.value = '';
    syncSnapshot();
  }
}

async function logout() {
  if (loggingOut.value) return;
  loggingOut.value = true;
  drawerOpen.value = false;
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
  } finally {
    window.location.replace('/login');
  }
}

function onKeyDown(e) {
  if (e.key === 'Escape' && drawerOpen.value) drawerOpen.value = false;
}

onMounted(async () => {
  syncSnapshot();
  window.addEventListener('hb:state', syncSnapshot);
  window.addEventListener('keydown', onKeyDown);
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      authEnabled.value = Boolean(data.authEnabled);
      username.value = data.username || '';
    }
  } catch {}
});

onUnmounted(() => {
  window.removeEventListener('hb:state', syncSnapshot);
  window.removeEventListener('keydown', onKeyDown);
});
</script>

<template>
  <!-- Mobile-only Sticky Top Header (hidden on >860px via CSS) -->
  <header class="hb-mobile-header">
    <div class="flex items-center gap-2.5 min-w-0">
      <button
        type="button"
        class="hb-mobile-icon-btn"
        aria-label="打开菜单与账户切换"
        @click="drawerOpen = true"
      >
        ☰
      </button>
      <div class="min-w-0">
        <div class="text-[15px] font-bold leading-tight truncate">{{ pageTitle }}</div>
        <div class="text-[11.5px] leading-tight mt-0.5 flex items-center gap-1.5 truncate" style="color: var(--dim);">
          <span class="w-1.5 h-1.5 rounded-full shrink-0" :style="{ background: dotColor }"></span>
          <span class="truncate">{{ snap.activeAccountName }} · {{ snap.svcText }}</span>
        </div>
      </div>
    </div>

    <div v-if="snap.accounts.length" class="flex items-center gap-1.5 shrink-0">
      <button
        type="button"
        class="btn primary sm"
        :disabled="snap.sendDisabled"
        @click="triggerSend"
      >
        立即发送
      </button>
    </div>
  </header>

  <!-- Mobile-only Fixed Bottom Tab Bar -->
  <nav class="hb-mobile-tabbar" aria-label="移动端主导航">
    <button
      v-for="tab in TABS"
      :key="tab.id"
      type="button"
      class="hb-mobile-tab"
      :class="{ 'is-active': snap.view === tab.id }"
      @click="go(tab.id)"
    >
      <span class="text-[17px] leading-none">{{ tab.icon }}</span>
      <span class="text-[11px] font-medium mt-1 leading-none">{{ tab.label }}</span>
      <span
        v-if="tab.id === 'diagnostics' && snap.diagErrors > 0"
        class="hb-mobile-badge"
      >
        {{ snap.diagErrors > 99 ? '99+' : snap.diagErrors }}
      </span>
    </button>
  </nav>

  <!-- Mobile Slide-Out Drawer -->
  <Teleport to="body">
    <div
      v-if="drawerOpen"
      class="hb-mobile-drawer-mask"
      role="dialog"
      aria-modal="true"
      aria-label="导航与快捷操作"
      @click.self="drawerOpen = false"
    >
      <aside class="hb-mobile-drawer">
        <div class="flex items-center justify-between gap-2 pb-3" style="border-bottom: 1px solid var(--line);">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="logo" style="width: 34px; height: 34px;"><img :src="appIconUrl" alt="火花计划" class="logo-img" /></div>
            <div class="min-w-0">
              <div class="font-bold text-sm truncate">火花计划</div>
              <div class="text-[11px] truncate" style="color: var(--dim2);">
                {{ username ? `管理员：${username}` : '移动控制台' }}
              </div>
            </div>
          </div>
          <button
            type="button"
            class="hb-mobile-icon-btn"
            style="width: 32px; height: 32px;"
            aria-label="关闭菜单"
            @click="drawerOpen = false"
          >
            ✕
          </button>
        </div>

        <!-- Account Switcher -->
        <div class="space-y-2">
          <div class="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider" style="color: var(--dim2);">
            <span>快速切换账户</span>
            <button type="button" class="link text-[11px]" @click="go('accounts')">管理</button>
          </div>

          <div v-if="snap.accounts.length" class="space-y-1.5 max-h-[210px] overflow-y-auto">
            <button
              v-for="acc in snap.accounts"
              :key="acc.label"
              type="button"
              class="hb-drawer-acct"
              :class="{ 'is-active': acc.label === snap.activeAccountLabel }"
              :disabled="switchingLabel === acc.label"
              @click="switchAccount(acc.label)"
            >
              <span class="dot" :class="{ on: acc.enabled }"></span>
              <div class="min-w-0 flex-1 text-left">
                <div class="text-xs font-semibold truncate">{{ acc.displayName || acc.label }}</div>
                <div class="text-[11px] truncate" style="color: var(--dim2);">
                  {{ acc.enabled ? '运行中' : '已暂停' }}{{ acc.friend ? ` · ${acc.friend}` : '' }}
                </div>
              </div>
              <span v-if="acc.label === snap.activeAccountLabel" class="text-xs font-bold" style="color: var(--acc);">✓</span>
            </button>
          </div>
          <div v-else class="text-xs py-2" style="color: var(--dim2);">暂无账户</div>
        </div>

        <!-- Service Controls -->
        <div v-if="snap.accounts.length" class="space-y-2">
          <div class="text-[11px] font-semibold uppercase tracking-wider" style="color: var(--dim2);">服务与慢递控制</div>
          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="btn soft sm"
              @click="runControl(snap.activeEnabled ? 'pause' : 'resume')"
            >
              {{ snap.activeEnabled ? '暂停发送' : '继续发送' }}
            </button>
            <button type="button" class="btn soft sm" @click="runControl('restart')">
              重启服务
            </button>
            <button
              type="button"
              class="btn slow-top sm col-span-2"
              :class="{ live: snap.slowActive }"
              @click="openSlow"
            >
              <span class="slow-top-mark" aria-hidden="true"></span>
              <span>{{ snap.slowText }}</span>
            </button>
          </div>
        </div>

        <!-- Theme & Logout -->
        <div class="mt-auto pt-3 grid gap-2" :class="authEnabled ? 'grid-cols-2' : 'grid-cols-1'" style="border-top: 1px solid var(--line);">
          <button type="button" class="btn ghost sm" @click="toggleTheme">
            {{ snap.theme === 'light' ? '🌙 黑夜模式' : '☀️ 白天模式' }}
          </button>
          <button
            v-if="authEnabled"
            type="button"
            class="btn danger sm"
            :disabled="loggingOut"
            @click="logout"
          >
            {{ loggingOut ? '退出中…' : '🚪 退出登录' }}
          </button>
        </div>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.hb-mobile-header,
.hb-mobile-tabbar {
  display: none;
}

@media (max-width: 860px) {
  .hb-mobile-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    position: sticky;
    top: 0;
    z-index: 35;
    box-sizing: border-box;
    height: var(--mobile-header-h, calc(56px + env(safe-area-inset-top, 0px)));
    min-height: var(--mobile-header-h, calc(56px + env(safe-area-inset-top, 0px)));
    padding: 8px 12px;
    padding-top: calc(8px + env(safe-area-inset-top, 0px));
    background: var(--mobile-bar-bg, var(--card));
    border-bottom: 1px solid var(--line);
    backdrop-filter: blur(18px) saturate(1.3);
    -webkit-backdrop-filter: blur(18px) saturate(1.3);
  }

  .hb-mobile-icon-btn {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    border: 1px solid var(--line2);
    background: var(--mobile-btn-bg, rgba(255, 255, 255, 0.05));
    color: var(--txt);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    cursor: pointer;
    flex: 0 0 auto;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }

  .hb-mobile-tabbar {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 2px;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    padding: 6px 8px calc(8px + env(safe-area-inset-bottom, 0px));
    background: var(--mobile-bar-bg, var(--card));
    border-top: 1px solid var(--line);
    backdrop-filter: blur(18px) saturate(1.3);
    -webkit-backdrop-filter: blur(18px) saturate(1.3);
    box-shadow: var(--mobile-tabbar-shadow, 0 -8px 24px rgba(0, 0, 0, 0.14));
  }

  .hb-mobile-tab {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 46px;
    padding: 6px 2px;
    border-radius: 10px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--dim);
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .hb-mobile-tab.is-active {
    background: rgba(91, 140, 255, 0.14);
    border-color: rgba(91, 140, 255, 0.28);
    color: var(--acc);
  }

  .hb-mobile-badge {
    position: absolute;
    top: 2px;
    right: 10px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--bad);
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    line-height: 16px;
    text-align: center;
  }
}

.hb-mobile-drawer-mask {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(6, 10, 18, 0.56);
  backdrop-filter: blur(4px);
  display: flex;
}

.hb-mobile-drawer {
  width: min(300px, 84vw);
  height: 100%;
  padding: 16px;
  padding-top: calc(16px + env(safe-area-inset-top, 0px));
  padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  background: var(--card2);
  border-right: 1px solid var(--line2);
  box-shadow: 16px 0 42px rgba(0, 0, 0, 0.35);
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
}

.hb-drawer-acct {
  width: 100%;
  min-height: 44px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--mobile-btn-bg, rgba(255, 255, 255, 0.03));
  color: var(--txt);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.hb-drawer-acct.is-active {
  border-color: rgba(91, 140, 255, 0.45);
  background: rgba(91, 140, 255, 0.1);
}
</style>
