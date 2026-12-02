<script setup>
import { ref, onMounted } from 'vue';

const username = ref('admin');
const password = ref('');
const remember = ref(true);
const showPassword = ref(false);
const loading = ref(false);
const checking = ref(true);
const authEnabled = ref(true);
const error = ref('');
const theme = ref(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const version = ref(
  window.__HB_VERSION__ && window.__HB_VERSION__ !== '__APP_VERSION__' ? window.__HB_VERSION__ : ''
);

function toggleTheme() {
  const next = theme.value === 'light' ? 'dark' : 'light';
  theme.value = next;
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('heartbeat-theme', next);
  } catch {}
}

onMounted(async () => {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data.version) version.value = data.version;
      authEnabled.value = data.authEnabled !== false;
      if (data.authEnabled && data.authenticated) {
        window.location.replace('/');
        return;
      }
    }
  } catch {
    // Allow form render even if check momentarily fails.
  } finally {
    checking.value = false;
  }
});

async function submit() {
  error.value = '';
  if (!authEnabled.value) {
    window.location.assign('/');
    return;
  }
  const u = username.value.trim();
  if (!u || !password.value) {
    error.value = '请输入管理员账号与访问密码';
    return;
  }
  loading.value = true;
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        username: u,
        password: password.value,
        remember: remember.value,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      error.value = data.error || '登录失败，请检查账号或密码';
      return;
    }
    window.location.replace('/');
  } catch {
    error.value = '无法连接到控制台服务，请稍后重试';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="min-h-screen w-full flex flex-col lg:grid lg:grid-cols-12">
    <!-- Left Showcase (Desktop) -->
    <section class="hidden lg:flex lg:col-span-7 xl:col-span-7 p-10 xl:p-16 flex-col justify-between">
      <div class="flex items-center gap-3.5">
        <div
          class="w-12 h-12 rounded-2xl flex items-center justify-center text-2xl shrink-0"
          style="background: linear-gradient(135deg, rgba(255,196,230,.52), rgba(198,202,255,.42), rgba(184,255,238,.42)); border: 1px solid var(--hb-border-strong);"
        >
          💌
        </div>
        <div>
          <div class="font-bold text-lg tracking-tight">心动投递</div>
          <div class="text-xs uppercase tracking-wider" style="color: var(--hb-subtle);">
            Heartbeat Delivery{{ version ? ` · v${version}` : '' }}
          </div>
        </div>
      </div>

      <div class="max-w-xl my-auto py-12 space-y-6">
        <div
          class="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-medium"
          style="background: var(--hb-primary-soft); color: var(--hb-primary); border: 1px solid var(--hb-border-strong);"
        >
          <span class="w-2 h-2 rounded-full" style="background: var(--hb-ok);"></span>
          纯 API 调度 · 宽屏自适应 · 手机端随时管理
        </div>

        <h1 class="text-4xl xl:text-[42px] font-bold leading-tight tracking-tight">
          把喜欢的视频，<br />按自己的节奏慢慢递给重要的人
        </h1>

        <p class="text-sm leading-relaxed" style="color: var(--hb-muted);">
          统一管理多账号每日排班、今日待发视频预选、慢递、互关自动已读与纯 API 会话自动续期。
        </p>

        <div class="grid grid-cols-3 gap-3.5 pt-2">
          <div class="hb-card rounded-2xl p-4">
            <div class="text-xs" style="color: var(--hb-subtle);">会话保活</div>
            <div class="text-base font-bold mt-1">自动续期</div>
            <div class="text-xs mt-1" style="color: var(--hb-muted);">异常切帧重试 + 截图归因</div>
          </div>
          <div class="hb-card rounded-2xl p-4">
            <div class="text-xs" style="color: var(--hb-subtle);">全端适配</div>
            <div class="text-base font-bold mt-1">宽屏 + 手机</div>
            <div class="text-xs mt-1" style="color: var(--hb-muted);">2K 流式多栏 / 移动底栏</div>
          </div>
          <div class="hb-card rounded-2xl p-4">
            <div class="text-xs" style="color: var(--hb-subtle);">会话安全</div>
            <div class="text-base font-bold mt-1">HttpOnly</div>
            <div class="text-xs mt-1" style="color: var(--hb-muted);">签名 Cookie + 兼容 Basic</div>
          </div>
        </div>
      </div>

      <div class="text-xs flex flex-wrap items-center gap-3" style="color: var(--hb-subtle);">
        <span>使用环境变量 DASH_USERNAME / DASH_PASSWORD 登录</span>
        <span>·</span>
        <span>支持 Docker / 桌面应用 / 局域网访问</span>
      </div>
    </section>

    <!-- Right / Mobile Login Form -->
    <main class="flex-1 lg:col-span-5 xl:col-span-5 flex items-center justify-center p-5 sm:p-8 lg:p-12">
      <div class="hb-card w-full max-w-md rounded-3xl p-6 sm:p-8 space-y-6">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <div
              class="w-11 h-11 rounded-2xl flex items-center justify-center text-xl shrink-0"
              style="background: linear-gradient(135deg, rgba(255,196,230,.52), rgba(198,202,255,.42), rgba(184,255,238,.42)); border: 1px solid var(--hb-border-strong);"
            >
              💌
            </div>
            <div class="min-w-0">
              <div class="font-bold text-xl leading-tight truncate">欢迎回来</div>
              <div class="text-xs mt-0.5 truncate" style="color: var(--hb-muted);">登录心动投递控制台</div>
            </div>
          </div>

          <button
            type="button"
            class="w-10 h-10 rounded-xl flex items-center justify-center text-base shrink-0 cursor-pointer transition"
            style="border: 1px solid var(--hb-border); background: var(--hb-surface-solid);"
            :title="theme === 'light' ? '切换深色模式' : '切换浅色模式'"
            :aria-label="theme === 'light' ? '切换深色模式' : '切换浅色模式'"
            @click="toggleTheme"
          >
            {{ theme === 'light' ? '🌙' : '☀️' }}
          </button>
        </div>

        <div
          v-if="!checking && !authEnabled"
          class="rounded-2xl p-4 text-xs leading-relaxed space-y-2"
          style="background: var(--hb-ok-soft); color: var(--hb-ok); border: 1px solid rgba(18,138,70,.28);"
        >
          <div class="font-semibold">当前未启用密码验证</div>
          <p class="opacity-90">
            环境变量未配置 <code>DASH_PASSWORD</code>，本地模式下可直接进入控制台；如需开启登录保护，配置 <code>DASH_PASSWORD</code> 后重启即可。
          </p>
        </div>

        <div
          v-if="error"
          role="alert"
          class="rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2"
          style="background: var(--hb-bad-soft); color: var(--hb-bad); border: 1px solid rgba(217,45,32,.28);"
        >
          <span>⚠️</span>
          <span>{{ error }}</span>
        </div>

        <form class="space-y-4" @submit.prevent="submit">
          <template v-if="authEnabled">
            <div class="space-y-1.5">
              <label for="login-username" class="block text-xs font-medium" style="color: var(--hb-muted);">
                管理员账号
              </label>
              <input
                id="login-username"
                v-model="username"
                type="text"
                autocomplete="username"
                placeholder="默认 admin"
                class="hb-input w-full rounded-xl px-3.5 py-3 text-base sm:text-sm"
                :disabled="loading"
              />
            </div>

            <div class="space-y-1.5">
              <label for="login-password" class="block text-xs font-medium" style="color: var(--hb-muted);">
                访问密码
              </label>
              <div class="relative">
                <input
                  id="login-password"
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  autocomplete="current-password"
                  placeholder="请输入 DASH_PASSWORD"
                  class="hb-input w-full rounded-xl pl-3.5 pr-16 py-3 text-base sm:text-sm"
                  :disabled="loading"
                />
                <button
                  type="button"
                  class="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs px-2.5 py-1.5 rounded-lg cursor-pointer"
                  style="color: var(--hb-muted);"
                  @click="showPassword = !showPassword"
                >
                  {{ showPassword ? '隐藏' : '显示' }}
                </button>
              </div>
            </div>

            <div class="flex items-center justify-between text-xs pt-0.5">
              <label class="inline-flex items-center gap-2 cursor-pointer select-none" style="color: var(--hb-muted);">
                <input v-model="remember" type="checkbox" class="w-4 h-4 rounded accent-blue-500" />
                <span>7 天内保持登录</span>
              </label>
              <span style="color: var(--hb-subtle);">HttpOnly 安全会话</span>
            </div>
          </template>

          <button
            type="submit"
            class="hb-btn-primary w-full py-3 rounded-xl text-sm font-semibold cursor-pointer"
            :disabled="loading || checking"
          >
            <template v-if="checking">检查登录状态…</template>
            <template v-else-if="!authEnabled">直接进入控制台</template>
            <template v-else>{{ loading ? '登录中…' : '登录控制台' }}</template>
          </button>
        </form>

        <div
          class="pt-4 text-xs flex items-center justify-between"
          style="border-top: 1px solid var(--hb-border); color: var(--hb-subtle);"
        >
          <span>心动投递 · Heartbeat Delivery</span>
          <span v-if="version">v{{ version }}</span>
        </div>
      </div>
    </main>
  </div>
</template>
