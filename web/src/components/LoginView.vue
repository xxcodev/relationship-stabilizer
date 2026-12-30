<script setup>
import { ref, onMounted } from 'vue';
import Fireworks from './Fireworks.vue';

const sky = ref(null);

const username = ref('');
const password = ref('');
const remember = ref(false);
const showPassword = ref(false);
const loading = ref(false);
const checking = ref(true);
const authEnabled = ref(true);
const error = ref('');
const theme = ref(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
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
    error.value = '请输入账号和密码';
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
    error.value = '连接失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <main class="welcome">
    <div class="scenery">
      <Fireworks ref="sky" />
    </div>
    <header>
      <div class="wordmark">
        <img src="../assets/app-icon.png" alt="" width="44" height="44" />
        <div>火花计划<small>SPARK PLAN</small></div>
      </div>
      <button class="theme" type="button" :aria-label="theme === 'light' ? '切换深色模式' : '切换浅色模式'" @click="toggleTheme">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path v-if="theme === 'light'" d="M21 13a9 9 0 1 1-10-10 7.5 7.5 0 0 0 10 10Z"/>
          <g v-else><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></g>
        </svg>
      </button>
    </header>

    <section class="login-panel" aria-labelledby="welcome-title">
      <h1 id="welcome-title">欢迎回来<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="#ff946e" d="M12 7Q13 17 23 18 13 19 12 30 11 19 1 18 11 17 12 7"/><path fill="#ffbc72" d="M24 0Q25 7 31 8 25 9 24 16 23 9 17 8 23 7 24 0"/></svg></h1>
      <p>把喜欢的视频，分享给在意的人。</p>
      <form @submit.prevent="submit">
        <template v-if="authEnabled">
          <label for="login-username">账号</label>
          <div class="field">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 6.5 0 0 1 15 0"/></svg>
            <input id="login-username" v-model="username" autocomplete="username" placeholder="请输入账号" :disabled="loading" />
          </div>
          <label for="login-password">密码</label>
          <div class="field">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10" width="15" height="11" rx="3"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/></svg>
            <input id="login-password" v-model="password" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" placeholder="请输入密码" :disabled="loading" />
            <button type="button" :aria-label="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2 12Q12-3 22 12 12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>
                <path v-if="!showPassword" d="M4 4l16 16"/>
              </svg>
            </button>
          </div>
          <label class="remember"><input v-model="remember" type="checkbox" />7 天内保持登录</label>
        </template>
        <p v-if="error" role="alert">{{ error }}</p>
        <button class="submit" type="submit" :disabled="loading || checking">
          {{ checking ? '请稍候…' : !authEnabled ? '进入首页' : loading ? '登录中…' : '登录' }}
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
        </button>
      </form>
    </section>
    <button class="launch" type="button" @click="sky.launch()">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7V3m0 18v-4m5-5h4M3 12h4m8.5-3.5 3-3m-13 13 3-3m7 0 3 3m-13-13 3 3"/><circle cx="12" cy="12" r="1"/></svg>
      放一束烟花
    </button>
  </main>
</template>
