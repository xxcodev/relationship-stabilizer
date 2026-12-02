<script setup>
import { ref, onMounted } from 'vue';

const authEnabled = ref(false);
const username = ref('');
const loggingOut = ref(false);

onMounted(async () => {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      authEnabled.value = Boolean(data.authEnabled);
      username.value = data.username || '';
    }
  } catch {}
});

async function logout() {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
  } finally {
    window.location.replace('/login');
  }
}
</script>

<template>
  <button
    v-if="authEnabled"
    type="button"
    class="side-theme flex items-center justify-between gap-2"
    :disabled="loggingOut"
    :title="username ? `当前登录：${username}，点击退出` : '退出登录'"
    @click="logout"
  >
    <span class="flex items-center gap-2 min-w-0">
      <span>🚪</span>
      <span class="truncate">{{ loggingOut ? '退出中…' : '退出登录' }}</span>
    </span>
    <span v-if="username" class="text-[11px] opacity-65 truncate max-w-[72px]">{{ username }}</span>
  </button>
</template>
