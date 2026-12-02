<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';

const selected = ref(null);
const copied = ref(false);
const refreshing = ref(false);
const mobileSheetOpen = ref(false);

const diagnosis = computed(() => {
  const ev = selected.value;
  if (!ev) return null;
  const code = String(ev.event || '');
  const raw = String(ev.raw || '');
  const summary = String(ev.summary || '');
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {}

  if (code === 'docker-session-refresh' && ev.tone === 'error') {
    const detail = parsed?.detail || null;
    const hints = [];
    if (detail?.url) hints.push(`失败页面：${detail.url}`);
    if (detail?.shot) hints.push(`失败截图：${detail.shot}`);
    if (detail?.shareButtonCount === 0) hints.push('页面未检测到视频播放器分享按钮（可能停留在精选网格页或弹窗遮挡）');
    return {
      cause: hints.length ? hints.join('；') : '后台自动刷新会话时未能在规定时间内打开抖音分享面板。',
      action: '点击下方「立即刷新会话」触发重试；若持续失败，请前往「账户」页重新扫码登录。',
      canRefreshSession: true,
    };
  }

  if (/session is .* old|纯 API 会话不可用|no session/i.test(summary + raw)) {
    return {
      cause: '纯 API 会话已超过有效期或缺失，导致定时投递与自动已读被拦截。',
      action: '先点下方「立即刷新会话」续期；若浏览器会话本身已退出登录，请在「账户」页重新扫码。',
      canRefreshSession: true,
    };
  }

  if (code === 'feed-capture-missing') {
    return {
      cause: '导出会话时未能捕获抖音首页推荐流请求，因此「抖音默认推荐」选片暂不可用。',
      action: '切换到「视频池搜索」或重新刷新一次会话以捕获推荐流。',
      canRefreshSession: true,
    };
  }

  if (ev.tone === 'error') {
    return {
      cause: summary || '运行过程中触发异常，请结合下方原始 JSON 排查。',
      action: '检查网络连通性、好友状态与纯 API 会话是否有效。',
      canRefreshSession: false,
    };
  }

  return {
    cause: summary || '常规运行状态记录。',
    action: '当前事件无需额外处理。',
    canRefreshSession: false,
  };
});

const tonePillClass = computed(() => {
  const t = selected.value?.tone;
  if (t === 'error') return 'bad';
  if (t === 'warn') return 'warn';
  if (t === 'ok') return 'ok';
  return 'blue';
});

function onSelect(e) {
  const detail = e?.detail || null;
  selected.value = detail?.item || null;
  if (detail?.openSheet && window.innerWidth <= 1120 && selected.value) {
    mobileSheetOpen.value = true;
  }
}

async function copyRaw() {
  if (!selected.value?.raw) return;
  try {
    await navigator.clipboard.writeText(selected.value.raw);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1600);
  } catch {}
}

async function triggerRefreshSession() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await window.__hbBridge?.refreshApiSession?.();
  } finally {
    refreshing.value = false;
  }
}

function goSessionConfig() {
  mobileSheetOpen.value = false;
  window.__hbBridge?.navigate?.('accounts');
}

onMounted(() => {
  window.addEventListener('hb:diag-select', onSelect);
});

onUnmounted(() => {
  window.removeEventListener('hb:diag-select', onSelect);
});
</script>

<template>
  <!-- Desktop / Tablet Inline Sticky Inspector -->
  <div class="card hb-diag-inspector" v-if="selected">
    <div class="flex items-start justify-between gap-2 pb-3" style="border-bottom: 1px solid var(--line);">
      <div class="min-w-0">
        <div class="eyebrow">事件详情 & 自动归因</div>
        <div class="text-base font-bold mt-1 leading-snug break-words">{{ selected.title }}</div>
        <div class="text-xs mt-0.5 tabular-nums" style="color: var(--dim2);">{{ selected.fullTime }}</div>
      </div>
      <span class="pill shrink-0" :class="tonePillClass">{{ selected.event }}</span>
    </div>

    <div v-if="diagnosis" class="hb-diag-box mt-3.5 space-y-2.5 text-xs">
      <div>
        <div class="font-semibold mb-1" style="color: var(--txt);">🔍 归因分析</div>
        <p class="leading-relaxed m-0 break-words" style="color: var(--dim);">{{ diagnosis.cause }}</p>
      </div>
      <div>
        <div class="font-semibold mb-1" style="color: var(--txt);">💡 建议操作</div>
        <p class="leading-relaxed m-0 break-words" style="color: var(--acc);">{{ diagnosis.action }}</p>
      </div>
    </div>

    <div v-if="selected.raw" class="mt-3.5 space-y-1.5">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-semibold" style="color: var(--dim2);">原始事件数据 (JSON)</span>
        <button type="button" class="btn ghost sm" @click="copyRaw">
          {{ copied ? '已复制 ✓' : '复制 JSON' }}
        </button>
      </div>
      <pre class="hb-diag-pre">{{ selected.raw }}</pre>
    </div>

    <div class="flex flex-wrap gap-2 mt-4 pt-3" style="border-top: 1px solid var(--line);">
      <button
        v-if="diagnosis?.canRefreshSession"
        type="button"
        class="btn primary sm"
        :disabled="refreshing"
        @click="triggerRefreshSession"
      >
        {{ refreshing ? '正在刷新会话…' : '立即刷新会话' }}
      </button>
      <button type="button" class="btn soft sm" @click="goSessionConfig">管理纯 API 会话</button>
    </div>
  </div>

  <div v-else class="card hb-diag-inspector text-center py-10">
    <div class="text-sm font-semibold">选择左侧事件查看详情</div>
    <div class="text-xs mt-1.5" style="color: var(--dim2);">
      点击任意运行事件即可在此展开自动归因分析与原始 JSON 数据
    </div>
  </div>

  <!-- Mobile Bottom Sheet Inspector (<=1120px when user taps an event) -->
  <Teleport to="body">
    <div
      v-if="mobileSheetOpen && selected"
      class="hb-diag-sheet-mask"
      role="dialog"
      aria-modal="true"
      aria-label="事件详情"
      @click.self="mobileSheetOpen = false"
    >
      <div class="hb-diag-sheet">
        <div class="flex items-start justify-between gap-2 pb-3" style="border-bottom: 1px solid var(--line);">
          <div class="min-w-0">
            <div class="text-sm font-bold leading-snug">{{ selected.title }}</div>
            <div class="text-xs mt-0.5 tabular-nums" style="color: var(--dim2);">{{ selected.fullTime }} · {{ selected.event }}</div>
          </div>
          <button type="button" class="btn ghost sm" @click="mobileSheetOpen = false">关闭</button>
        </div>

        <div class="overflow-y-auto space-y-3 py-3">
          <div v-if="diagnosis" class="hb-diag-box space-y-2 text-xs">
            <div>
              <div class="font-semibold mb-1">🔍 归因分析</div>
              <p class="leading-relaxed m-0 break-words" style="color: var(--dim);">{{ diagnosis.cause }}</p>
            </div>
            <div>
              <div class="font-semibold mb-1">💡 建议操作</div>
              <p class="leading-relaxed m-0 break-words" style="color: var(--acc);">{{ diagnosis.action }}</p>
            </div>
          </div>

          <div v-if="selected.raw" class="space-y-1.5">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold" style="color: var(--dim2);">原始 JSON</span>
              <button type="button" class="btn ghost sm" @click="copyRaw">{{ copied ? '已复制 ✓' : '复制' }}</button>
            </div>
            <pre class="hb-diag-pre">{{ selected.raw }}</pre>
          </div>
        </div>

        <div class="flex flex-wrap gap-2 pt-3" style="border-top: 1px solid var(--line);">
          <button
            v-if="diagnosis?.canRefreshSession"
            type="button"
            class="btn primary sm flex-1"
            :disabled="refreshing"
            @click="triggerRefreshSession"
          >
            {{ refreshing ? '刷新中…' : '立即刷新会话' }}
          </button>
          <button type="button" class="btn soft sm flex-1" @click="goSessionConfig">管理会话</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.hb-diag-box {
  padding: 12px 13px;
  border-radius: 11px;
  border: 1px solid var(--line);
  background: var(--diag-box-bg, rgba(255, 255, 255, 0.025));
}

.hb-diag-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--diag-pre-bg, rgba(0, 0, 0, 0.18));
  color: var(--dim);
  font: 11.5px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 320px;
  overflow: auto;
}

.hb-diag-sheet-mask {
  position: fixed;
  inset: 0;
  z-index: 92;
  background: rgba(6, 10, 18, 0.56);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: flex-end;
}

.hb-diag-sheet {
  width: 100%;
  max-height: 82vh;
  background: var(--card2);
  border-top: 1px solid var(--line2);
  border-radius: 18px 18px 0 0;
  padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  box-shadow: 0 -16px 40px rgba(0, 0, 0, 0.35);
}

@media (max-width: 1120px) {
  .hb-diag-inspector {
    display: none;
  }
}
</style>
