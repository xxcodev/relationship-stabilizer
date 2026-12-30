<script setup>
import { onMounted, onUnmounted, ref } from 'vue';

const canvas = ref(null);
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const colors = ['#ff9865', '#ff7493', '#40bfb3', '#9990fa'];
let ctx, width, height, observer, timer, frame;
let bursts = [];

function resize() {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  width = canvas.value.clientWidth;
  height = canvas.value.clientHeight;
  canvas.value.width = width * ratio;
  canvas.value.height = height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function launch(x, y) {
  if (document.hidden || bursts.length >= 5) return;
  const scale = Math.min(height, width);
  const side = Math.random() > .5 ? 1 : -1;
  const offset = width < 740 ? width * .35 : width * .25 + 110;
  const targetX = x ?? (width / 2 + side * offset);
  const targetY = y ?? height * (width < 740 ? .16 : .23 + Math.random() * .36);
  const sparks = Array.from({ length: 100 }, (_, i) => {
    const angle = (i + Math.random()) * Math.PI / 50;
    const r = scale * (i % 4 === 0 ? .025 + .05 * Math.random() : .085 + .06 * Math.random());
    return { dx: Math.cos(angle) * r, dy: Math.sin(angle) * r, life: 1.2 + Math.random() * 1.2 };
  });
  bursts.push({ x: targetX, y: targetY, sparks, start: performance.now(), color: colors[Math.floor(Math.random() * colors.length)] });
  if (!frame) frame = requestAnimationFrame(draw);
}

function draw(now) {
  ctx.clearRect(0, 0, width, height);
  const light = document.documentElement.dataset.theme === 'light';
  ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
  const scale = Math.min(width, height);
  bursts = bursts.filter(({ x, y, start, sparks, color }) => {
    const t = (now - start) / 1000 - .65;
    if (t > 2.4) return false;
    if (t < 0) {
      const top = y + (.68 * height - y) * (t / .65) ** 2;
      const tail = ctx.createLinearGradient(x, top, x, top + scale * .11);
      tail.addColorStop(0, light ? color : '#fffada');
      tail.addColorStop(.18, color);
      tail.addColorStop(1, color + '00');
      ctx.fillStyle = tail;
      ctx.fillRect(x, top, 2, scale * .11);
      return true;
    }
    const spread = 1 - Math.exp(-2.4 * t);
    const glow = ctx.createRadialGradient(x, y, 0, x, y, scale * .16);
    glow.addColorStop(0, color);
    glow.addColorStop(1, color + '00');
    ctx.fillStyle = glow;
    ctx.globalAlpha = (light ? .16 : .55) * Math.exp(-3 * t);
    ctx.fillRect(x - scale * .16, y - scale * .16, scale * .32, scale * .32);
    for (const { dx, dy, life } of sparks) {
      if (t > life) continue;
      const px = x + dx * spread;
      const py = y + dy * spread + scale * .032 * t * t;
      ctx.globalAlpha = (1 - t / life) * (.8 + .2 * Math.sin(t * 25 + dx));
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px - dx * .36 * (1 - spread), py - dy * .36 * (1 - spread) - scale * .004 * t);
      ctx.stroke();
      ctx.fillStyle = light ? color : '#ffe3bf';
      ctx.fillRect(px - 1, py - 1, 2, 2);
    }
    ctx.globalAlpha = 1;
    return true;
  });
  frame = bursts.length ? requestAnimationFrame(draw) : null;
}

function autoplay() {
  clearInterval(timer);
  if (!reduced.matches) {
    launch();
    timer = setInterval(() => launch(), 3800);
  }
}

onMounted(() => {
  ctx = canvas.value.getContext('2d');
  observer = new ResizeObserver(resize);
  observer.observe(canvas.value);
  resize();
  reduced.addEventListener('change', autoplay);
  autoplay();
});
onUnmounted(() => {
  observer.disconnect();
  reduced.removeEventListener('change', autoplay);
  clearInterval(timer);
  cancelAnimationFrame(frame);
});
defineExpose({ launch });
</script>

<template>
  <canvas ref="canvas" aria-hidden="true" @click="launch($event.offsetX, $event.offsetY)"></canvas>
</template>

<style scoped>
canvas { display: block; width: 100%; height: 100%; pointer-events: auto; }
</style>
