// Pure schedule core: trigger points (fixed / random range), legacy migration, gap floor,
// and the per-day state machine.
const test = require('node:test');
const assert = require('node:assert');
const burst = require('../src/burst');

const DAY = '2026-11-25';
const at = (time) => burst.startAt(DAY, time);
function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('normalizePoint understands fixed times and random ranges', () => {
  assert.deepEqual(burst.normalizePoint({ mode: 'fixed', time: '9:05', count: 3 }), { mode: 'fixed', time: '09:05', count: 3 });
  assert.deepEqual(burst.normalizePoint({ time: '21:00', count: 2 }), { mode: 'fixed', time: '21:00', count: 2 });
  assert.deepEqual(burst.normalizePoint({ mode: 'random', from: '12:00', to: '14:00', count: 2 }), { mode: 'random', from: '12:00', to: '14:00', count: 2 });
  assert.equal(burst.normalizePoint({ mode: 'random', from: '14:00', to: '14:00', count: 2 }), null);
  assert.equal(burst.normalizePoint({ mode: 'fixed', time: '25:00', count: 2 }), null);
});

test('normalizePoints sorts, de-duplicates and caps the list', () => {
  const points = burst.normalizePoints([
    { mode: 'random', from: '21:00', to: '22:00', count: 2 },
    { time: '9:05', count: 3 },
    { time: '09:05', count: 9 },
    { mode: 'random', from: '07:00', to: '08:00', count: 1 },
  ]);
  assert.deepEqual(points.map((p) => p.mode + ':' + (p.mode === 'random' ? `${p.from}-${p.to}` : p.time)), [
    'random:07:00-08:00',
    'fixed:09:05',
    'random:21:00-22:00',
  ]);
  assert.equal(points[1].count, 3);
  const many = Array.from({ length: 20 }, (_, i) => ({ mode: 'fixed', time: `0${Math.floor(i / 6) + 1}:0${i % 6}`, count: 1 }));
  assert.equal(burst.normalizePoints(many).length, burst.MAX_POINTS);
});

test('pointsFromLegacy converts burst points, start/count and old bands', () => {
  assert.deepEqual(
    burst.pointsFromLegacy({ burstPoints: [{ time: '09:00', count: 2 }] }),
    [{ mode: 'fixed', time: '09:00', count: 2 }]
  );
  assert.deepEqual(
    burst.pointsFromLegacy({ burstStart: '12:34', burstCount: 4 }),
    [{ mode: 'fixed', time: '12:34', count: 4 }]
  );
  assert.deepEqual(
    burst.pointsFromLegacy({
      mode: 'manual',
      bands: [{ start_min: 540, end_min: 600, min_count: 2, max_count: 3 }],
    }),
    [{ mode: 'random', from: '09:00', to: '10:00', count: 2 }]
  );
  const spread = burst.pointsFromLegacy({
    mode: 'random',
    dailyTotal: 7,
    bands: [
      { start_min: 540, end_min: 600, min_count: 1, max_count: 3 },
      { start_min: 1200, end_min: 1380, min_count: 1, max_count: 9 },
    ],
  });
  assert.equal(spread.length, 2);
  assert.equal(spread.reduce((n, p) => n + p.count, 0), 7);
  assert.ok(spread.every((p) => p.mode === 'random'));
});

test('normalizeConfig clamps ranges and fills defaults', () => {
  const b = burst.normalizeConfig({
    points: [{ mode: 'fixed', time: '09:00', count: 0 }, { mode: 'random', from: '12:00', to: '14:00', count: 2 }],
    minSec: 0, maxSec: 5, floor: 'false', fallbackSec: 9999,
  });
  assert.equal(b.points[0].count, 1);
  assert.equal(b.pointCount, 2);
  assert.equal(b.totalCount, 3);
  assert.equal(b.minSec, 1);
  assert.equal(b.maxSec, 5);
  assert.equal(b.floor, false);
  assert.equal(b.fallbackSec, 600);

  const d = burst.normalizeConfig({});
  assert.deepEqual(d.points, [{ mode: 'fixed', time: '12:00', count: 6 }]);
  assert.equal(d.minSec, 10);
  assert.equal(d.maxSec, 50);
  assert.equal(d.floor, true);
  assert.equal(d.fallbackSec, 15);

  assert.equal(burst.normalizeConfig({ minSec: 40, maxSec: 10 }).maxSec, 40);
});

test('resolveTriggerAt keeps fixed times and picks a random second inside the range', () => {
  const fixed = { mode: 'fixed', time: '12:34', count: 1 };
  assert.equal(burst.resolveTriggerAt(DAY, fixed, () => 0.5), at('12:34'));

  const range = { mode: 'random', from: '12:00', to: '14:00', count: 1 };
  const low = burst.resolveTriggerAt(DAY, range, () => 0);
  const high = burst.resolveTriggerAt(DAY, range, () => 0.999999);
  assert.equal(low, at('12:00'));
  assert.ok(high > at('13:59') && high <= at('14:00'), `high=${high}`);
  assert.equal(burst.earliestTriggerAt(DAY, range), at('12:00'));
});

test('gapMs stays inside the range and never shorter than the previous video', () => {
  for (const r of [0, 0.25, 1]) {
    const g = burst.gapMs({ minSec: 10, maxSec: 50, prevDurationMs: 0, floor: false, random: () => r });
    assert.ok(g.gapMs >= 10000 && g.gapMs <= 50000, `gap ${g.gapMs}`);
  }
  const long = burst.gapMs({ minSec: 10, maxSec: 50, prevDurationMs: 42000, random: () => 0 });
  assert.equal(long.gapMs, 42000);
  assert.equal(long.floored, true);
  const short = burst.gapMs({ minSec: 10, maxSec: 50, prevDurationMs: 7000, random: () => 0 });
  assert.equal(short.gapMs, 10000);
  const fallback = burst.gapMs({ minSec: 10, maxSec: 20, prevDurationMs: 0, fallbackSec: 35, random: () => 0 });
  assert.equal(fallback.gapMs, 35000);
  const buffered = burst.gapMs({ minSec: 10, maxSec: 50, prevDurationMs: 42000, bufferSec: 5, random: () => 0 });
  assert.equal(buffered.gapMs, 47000);
  assert.equal(buffered.referenceMs, 47000);
  assert.equal(buffered.bufferMs, 5000);
  const bufferedFallback = burst.gapMs({ minSec: 10, maxSec: 20, prevDurationMs: 0, fallbackSec: 35, bufferSec: 5, random: () => 0 });
  assert.equal(bufferedFallback.gapMs, 40000);
});

test('freshState creates one trigger per point and resolves random times', () => {
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'fixed', time: '09:00', count: 2 },
      { mode: 'random', from: '21:00', to: '22:00', count: 1 },
    ],
  });
  const state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00'), random: seeded(3) });
  assert.equal(state.points.length, 2);
  assert.equal(state.points[0].mode, 'fixed');
  assert.equal(state.points[0].startAt, at('09:00'));
  assert.equal(state.points[1].mode, 'random');
  assert.ok(state.points[1].startAt >= at('21:00') && state.points[1].startAt <= at('22:00'));
  assert.equal(state.active, 0);
  assert.equal(state.status, 'pending');
});

test('settleState picks the first unsettled trigger and derives the day status', () => {
  const plan = burst.normalizeConfig({ points: [{ mode: 'fixed', time: '09:00', count: 1 }, { mode: 'fixed', time: '21:00', count: 1 }] });
  const state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00') });
  state.points[0] = { ...state.points[0], sent: 1, status: 'done', nextAt: null };
  burst.settleState(state);
  assert.equal(state.active, 1);
  assert.equal(state.sent, 1);
  assert.equal(state.status, 'running');

  state.points[1] = { ...state.points[1], status: 'skipped', nextAt: null };
  burst.settleState(state);
  assert.equal(state.active, 2);
  assert.equal(state.status, 'done');
});

test('reconcileState keeps progress and the resolved random moment', () => {
  const plan = burst.normalizeConfig({ points: [{ mode: 'random', from: '09:00', to: '10:00', count: 2 }] });
  const state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00'), random: seeded(7) });
  const resolved = state.points[0].startAt;
  state.points[0] = { ...state.points[0], sent: 1, status: 'running', lastAt: resolved, lastDurationMs: 12000, nextAt: resolved + 12000 };
  burst.settleState(state);

  const same = burst.reconcileState(state, { day: DAY, burst: plan, nowMs: at('09:30'), random: seeded(99) });
  assert.equal(same.points[0].startAt, resolved);
  assert.equal(same.points[0].sent, 1);
  assert.equal(same.updatedAt, state.updatedAt);

  const nextDay = burst.reconcileState(same, { day: '2026-11-26', burst: plan, nowMs: at('09:30') + 86400000, random: seeded(4) });
  assert.equal(nextDay.day, '2026-11-26');
  assert.equal(nextDay.points[0].sent, 0);
});

test('reconcileState adds/removes triggers and keeps the ones that remain', () => {
  const plan = burst.normalizeConfig({ points: [{ mode: 'fixed', time: '09:00', count: 1 }, { mode: 'fixed', time: '21:00', count: 1 }] });
  let state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00') });
  state.points[0] = { ...state.points[0], sent: 1, status: 'done', nextAt: null };
  burst.settleState(state);

  const changed = burst.normalizeConfig({
    points: [
      { mode: 'fixed', time: '09:00', count: 1 },
      { mode: 'random', from: '18:00', to: '19:00', count: 2 },
    ],
  });
  const next = burst.reconcileState(state, { day: DAY, burst: changed, nowMs: at('10:00'), random: seeded(5) });
  assert.equal(next.points.length, 2);
  assert.equal(next.points[0].status, 'done');
  assert.equal(next.points[1].mode, 'random');
  assert.equal(next.points[1].status, 'pending');
  assert.ok(next.points[1].startAt >= at('18:00') && next.points[1].startAt <= at('19:00'));
  assert.equal(next.active, 1);
});

test('a finished trigger keeps its total when the count is edited afterwards', () => {
  const plan = burst.normalizeConfig({ points: [{ mode: 'fixed', time: '09:00', count: 2 }] });
  const state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00') });
  state.points[0] = { ...state.points[0], sent: 2, status: 'done', nextAt: null };
  burst.settleState(state);

  const edited = burst.reconcileState(state, {
    day: DAY,
    burst: burst.normalizeConfig({ points: [{ mode: 'fixed', time: '09:00', count: 9 }] }),
    nowMs: at('10:00'),
  });
  assert.equal(edited.points[0].status, 'done');
  assert.equal(edited.points[0].sent, 2);
  assert.equal(edited.points[0].count, 2);
  assert.equal(edited.status, 'done');
});

test('missed or aborted triggers are not replayed by a config edit', () => {
  const plan = burst.normalizeConfig({ points: [{ mode: 'fixed', time: '09:00', count: 2 }] });
  const state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00') });
  state.points[0] = { ...state.points[0], status: 'skipped', nextAt: null, lastError: 'late-start' };
  burst.settleState(state);

  const edited = burst.reconcileState(state, {
    day: DAY,
    burst: burst.normalizeConfig({ points: [{ mode: 'fixed', time: '09:00', count: 2 }], minSec: 5 }),
    nowMs: at('10:00'),
  });
  assert.equal(edited.points[0].status, 'skipped');
  assert.equal(edited.status, 'done');
});

test('resetPlan forces only the first trigger to start now when its time passed', () => {
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'fixed', time: '09:00', count: 2 },
      { mode: 'random', from: '20:00', to: '21:00', count: 1 },
    ],
  });
  const now = at('15:00');
  const reset = burst.resetPlan({ day: DAY, burst: plan, nowMs: now, random: seeded(2) });
  assert.equal(reset.points[0].startAt, now);
  assert.equal(reset.points[0].nextAt, now);
  assert.ok(reset.points[1].startAt >= at('20:00'));

  const early = burst.resetPlan({ day: DAY, burst: plan, nowMs: at('07:00'), random: seeded(2) });
  assert.equal(early.points[0].startAt, at('09:00'));
});

test('a legacy flat single-point state is migrated instead of replayed', () => {
  const plan = burst.normalizeConfig({ points: [{ mode: 'fixed', time: '23:40', count: 6 }] });
  const legacy = {
    day: DAY, mode: 'burst', configKey: 'x', start: '23:40',
    startAt: at('23:40'), nextAt: at('23:41'), count: 6,
    sent: 6, status: 'done', lastAt: at('23:40'), lastDurationMs: 9000,
    lastTitle: 'x', lastError: '', updatedAt: '2026-11-25T15:49:15.000Z',
  };
  const next = burst.reconcileState(legacy, { day: DAY, burst: plan, nowMs: at('23:59') });
  assert.equal(next.points.length, 1);
  assert.equal(next.points[0].mode, 'fixed');
  assert.equal(next.points[0].status, 'done');
  assert.equal(next.points[0].sent, 6);
  assert.equal(next.status, 'done');
});

test('counts, summary and estimate describe every trigger', () => {
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'fixed', time: '09:00', count: 6 },
      { mode: 'random', from: '21:00', to: '22:00', count: 2 },
    ],
    minSec: 10, maxSec: 50, floor: true, fallbackSec: 15,
  });
  const state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00'), random: seeded(1) });
  state.points[0] = { ...state.points[0], sent: 2, status: 'done', nextAt: null };
  burst.settleState(state);
  assert.deepEqual(burst.counts(state), {
    points: 2, total: 8, sent: 2, done: 1, skipped: 0, aborted: 0, unsettled: 1,
  });

  assert.match(burst.summary(plan), /09:00×6/);
  assert.match(burst.summary(plan), /21:00–22:00 随机×2/);
  const est = burst.estimate(plan);
  assert.equal(est.totalCount, 8);
  assert.equal(est.points[0].end, '09:03');
  assert.equal(est.points[1].end, '22:01');
});

test('weekendRandom swaps weekday schedule for concentrated random clusters on Saturday and Sunday', () => {
  const SATURDAY = '2026-11-28';
  const SUNDAY = '2026-11-29';
  const MONDAY = '2026-11-30';
  assert.equal(burst.isWeekendDay(DAY), false);
  assert.equal(burst.isWeekendDay(SATURDAY), true);
  assert.equal(burst.isWeekendDay(SUNDAY), true);
  assert.equal(burst.isWeekendDay(MONDAY), false);

  const plan = burst.normalizeConfig({
    points: [
      { mode: 'fixed', time: '09:00', count: 3 },
      { mode: 'fixed', time: '18:00', count: 3 },
    ],
    weekendRandom: true,
  });
  const satState = burst.freshState({ day: SATURDAY, burst: plan, nowMs: burst.startAt(SATURDAY, '08:00'), random: seeded(7) });
  assert.equal(satState.weekendMode, true);
  assert.equal(satState.points.length, 3);
  assert.equal(satState.points.reduce((n, p) => n + p.count, 0), 6);
  assert.ok(satState.points.every((p) => p.mode === 'random'));

  // Subsequent ticks must preserve today's already rolled weekend clusters instead of re-rolling.
  const tickState = burst.reconcileState(satState, { day: SATURDAY, burst: plan, nowMs: burst.startAt(SATURDAY, '09:00'), random: seeded(99) });
  assert.deepEqual(tickState.points, satState.points);
  assert.equal(tickState.updatedAt, satState.updatedAt);

  // Rolling into Monday restores the configured weekday schedule points.
  const monState = burst.freshState({ day: MONDAY, burst: plan, nowMs: burst.startAt(MONDAY, '08:00'), random: seeded(7) });
  assert.equal(monState.weekendMode, false);
  assert.deepEqual(monState.points.map((p) => p.time), ['09:00', '18:00']);
});

test('applyCustomTodayPlan locks dragged times, protects done points, and preserves custom points across reconcileState', () => {
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'fixed', time: '09:00', count: 2 },
      { mode: 'random', from: '12:00', to: '14:00', count: 3 },
    ],
    minSec: 15, maxSec: 45, floor: true, fallbackSec: 20,
  });
  const initial = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00'), random: seeded(5) });
  initial.points[0] = { ...initial.points[0], sent: 2, status: 'done', nextAt: null };
  burst.settleState(initial);

  // User drags the random range point to 13:15 (even tries to alter the done point -> must stay protected)
  // and adds a temporary point at 20:30.
  const customized = burst.applyCustomTodayPlan(initial, [
    { id: initial.points[0].id, mode: 'fixed', timeHm: '10:00', count: 9, status: 'pending' },
    { id: initial.points[1].id, mode: 'random', from: '12:00', to: '14:00', timeHm: '13:15', count: 2, manual: true },
    { id: 'temp_1', mode: 'fixed', origin: 'temp', timeHm: '20:30', count: 1, manual: true },
  ], { day: DAY, burst: plan, nowMs: at('10:00') });

  assert.equal(customized.customized, true);
  assert.equal(customized.points.length, 3);
  assert.equal(customized.points[0].status, 'done');
  assert.equal(customized.points[0].count, 2, 'done trigger cannot be modified');
  assert.equal(customized.points[0].startAt, at('09:00'));

  assert.equal(customized.points[1].startAt, at('13:15'));
  assert.equal(customized.points[1].count, 2);
  assert.equal(customized.points[1].manual, true);
  assert.equal(customized.points[1].from, '12:00');
  assert.equal(customized.points[1].to, '14:00');

  assert.equal(customized.points[2].origin, 'temp');
  assert.equal(customized.points[2].startAt, at('20:30'));

  // Scheduler loop ticks must preserve customized points and updatedAt
  const synced = burst.reconcileState(customized, { day: DAY, burst: plan, nowMs: at('11:00'), random: seeded(99) });
  assert.deepEqual(synced.points, customized.points);
  assert.equal(synced.updatedAt, customized.updatedAt);

  // Rolling into tomorrow restores the long-term schedule automatically
  const tomorrow = burst.reconcileState(synced, { day: '2026-11-26', burst: plan, nowMs: at('08:00') + 86400000, random: seeded(2) });
  assert.equal(tomorrow.customized, false);
  assert.equal(tomorrow.points.length, 2);
});

test('rerollTodayPlan re-rolls random pending points while preserving manually adjusted ones', () => {
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'random', from: '10:00', to: '12:00', count: 2 },
      { mode: 'random', from: '14:00', to: '16:00', count: 2 },
    ],
  });
  const state = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00'), random: seeded(3) });
  const custom = burst.applyCustomTodayPlan(state, [
    { ...state.points[0], timeHm: '10:25', manual: true },
    { ...state.points[1], manual: false },
  ], { day: DAY, burst: plan, nowMs: at('08:05') });

  const rolled = burst.rerollTodayPlan(custom, { day: DAY, burst: plan, nowMs: at('08:10'), random: seeded(42) });
  assert.equal(rolled.changed, 1);
  assert.equal(rolled.state.points[0].startAt, at('10:25'), 'manual point kept');
  assert.notEqual(rolled.state.points[1].startAt, custom.points[1].startAt, 'unmodified random point re-rolled');
});

test('expandPointPreview expands per-send estimated times', () => {
  const plan = burst.normalizeConfig({ minSec: 20, maxSec: 40, floor: true, fallbackSec: 30 });
  const exp = burst.expandPointPreview({ mode: 'fixed', time: '12:00', startAt: at('12:00'), count: 3 }, plan, DAY);
  assert.equal(exp.perSec, 30);
  assert.equal(exp.startHm, '12:00');
  assert.equal(exp.items.length, 3);
  assert.equal(exp.items[0].exact, true);
  assert.equal(exp.items[1].exact, false);
  assert.equal(exp.items[1].atMs - exp.items[0].atMs, 30000);
});

test('spread:true expands a random interval into N distinct spaced trigger points and preserves manual points on reroll', () => {
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'random', from: '09:00', to: '12:00', count: 6, spread: true },
    ],
    minSec: 15, maxSec: 45, floor: true, fallbackSec: 20, weekendRandom: false,
  });
  assert.equal(plan.points[0].spread, true);
  assert.equal(plan.totalCount, 6);

  const st = burst.freshState({ day: DAY, burst: plan, nowMs: at('07:00'), random: seeded(11) });
  assert.equal(st.points.length, 6);
  const startAts = st.points.map((p) => p.startAt);
  assert.equal(new Set(startAts).size, 6, 'all 6 random times should be distinct');
  for (let i = 0; i < st.points.length; i += 1) {
    assert.equal(st.points[i].spread, true);
    assert.equal(st.points[i].count, 1);
    assert.ok(st.points[i].groupId);
    assert.ok(st.points[i].startAt >= at('09:00') && st.points[i].startAt <= at('12:00'));
    if (i > 0) assert.ok(st.points[i].startAt > st.points[i - 1].startAt);
  }

  // Reconcile without changes preserves generated points and timestamps
  const reconciled = burst.reconcileState(st, { day: DAY, burst: plan, nowMs: at('07:30'), random: seeded(99) });
  assert.deepEqual(reconciled.points.map((p) => p.startAt), startAts);

  // User adjusts point #1 manually, then rerolls remaining group points
  const custom = burst.applyCustomTodayPlan(st, [
    { ...st.points[0], timeHm: '09:15', manual: true },
    ...st.points.slice(1).map((p) => ({ ...p, manual: false })),
  ], { day: DAY, burst: plan, nowMs: at('07:35') });
  assert.equal(custom.points[0].groupId, st.points[0].groupId);
  assert.equal(custom.points[0].spread, true);

  const rolled = burst.rerollTodayPlan(custom, {
    day: DAY,
    burst: plan,
    nowMs: at('07:40'),
    groupId: st.points[0].groupId,
    random: seeded(77),
  });
  assert.equal(rolled.changed, 5);
  const manualPt = rolled.state.points.find((p) => p.id === st.points[0].id);
  assert.equal(manualPt.startAt, at('09:15'), 'manual point kept during reroll');
  rolled.state.points.forEach((p) => {
    assert.ok(p.startAt >= at('09:00') && p.startAt <= at('12:00'));
  });
});

test('per-friend swimlane scheduling gives every enabled friend the full configured count', () => {
  const friends = [
    { name: '俺滴钱啊', userid: '3068' },
    { name: 'Hime', userid: '8821' },
  ];
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'fixed', time: '12:00', count: 3 },
      { mode: 'random', from: '19:00', to: '21:00', count: 2, spread: true },
    ],
    randomMode: 'independent',
  });
  const st = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00'), random: seeded(23), friends });
  // Each friend gets 1 fixed point (count 3) + 2 spread random points (count 1 each) = 5 videos per friend, 10 total.
  const byFriend = { '俺滴钱啊': 0, Hime: 0 };
  for (const p of st.points) {
    assert.ok(p.friend === '俺滴钱啊' || p.friend === 'Hime');
    byFriend[p.friend] += p.count;
  }
  assert.deepEqual(byFriend, { '俺滴钱啊': 5, Hime: 5 });

  // Adding a 3rd friend reconciles cleanly and gives all 3 friends 5 videos each (15 total).
  const threeFriends = [...friends, { name: '小陈', userid: '9911' }];
  const expanded = burst.reconcileState(st, { day: DAY, burst: plan, nowMs: at('08:10'), random: seeded(29), friends: threeFriends });
  const totals3 = {};
  for (const p of expanded.points) totals3[p.friend] = (totals3[p.friend] || 0) + p.count;
  assert.deepEqual(totals3, { '俺滴钱啊': 5, Hime: 5, '小陈': 5 });

  // Shared random mode gives every friend identical rolled timestamps for random spread rules.
  const sharedPlan = burst.normalizeConfig({
    points: [{ mode: 'random', from: '19:00', to: '21:00', count: 2, spread: true }],
    randomMode: 'shared',
  });
  const sharedSt = burst.freshState({ day: DAY, burst: sharedPlan, nowMs: at('08:00'), random: seeded(17), friends });
  const aTimes = sharedSt.points.filter((p) => p.friend === '俺滴钱啊').map((p) => p.startAt);
  const bTimes = sharedSt.points.filter((p) => p.friend === 'Hime').map((p) => p.startAt);
  assert.deepEqual(aTimes, bTimes);

  // Disabling a friend removes all their swimlane points (including done/skipped), leaving only enabled friends.
  const midDay = burst.freshState({ day: DAY, burst: plan, nowMs: at('08:00'), random: seeded(23), friends });
  const disabledPts = midDay.points.filter((p) => p.friend === '俺滴钱啊');
  disabledPts[0].status = 'done';
  disabledPts[0].sent = disabledPts[0].count;
  disabledPts[1].status = 'skipped';
  burst.settleState(midDay);
  const afterDisable = burst.reconcileState(midDay, {
    day: DAY,
    burst: plan,
    nowMs: at('12:30'),
    random: seeded(31),
    friends: [friends[1]],
  });
  assert.ok(afterDisable.points.length > 0);
  assert.ok(afterDisable.points.every((p) => p.friend === 'Hime'));
  assert.equal(burst.counts(afterDisable).total, 5);

  // Customized plan also cleans up disabled friend's lane when friends change.
  const customSt = { ...midDay, customized: true };
  const afterCustomDisable = burst.reconcileState(customSt, {
    day: DAY,
    burst: plan,
    nowMs: at('12:35'),
    random: seeded(37),
    friends: [friends[1]],
  });
  assert.ok(afterCustomDisable.points.every((p) => p.friend === 'Hime'));
  assert.equal(burst.counts(afterCustomDisable).total, 5);
});

test('weekend refreshPendingPlan and reconcileState respect daily quota, avoid snowballing, self-heal duplicates, and keep multi-friend lanes stable', () => {
  const SUNDAY = '2026-12-06';
  const sunAt = (hm) => burst.startAt(SUNDAY, hm);
  const friends1 = [{ name: 'Hime', userid: '7640' }];
  const plan = burst.normalizeConfig({
    points: [
      { mode: 'random', from: '08:00', to: '10:00', count: 3, spread: true },
      { mode: 'random', from: '12:00', to: '14:00', count: 8, spread: true },
      { mode: 'random', from: '19:00', to: '23:00', count: 9, spread: true },
    ],
    weekendRandom: true,
  });

  // Start Sunday with 20 total (4 clusters of 5), mark first done and second running (2/5 sent).
  const initial = burst.freshState({ day: SUNDAY, burst: plan, nowMs: sunAt('09:00'), random: seeded(11), friends: friends1 });
  assert.equal(burst.counts(initial).total, 20);
  initial.points[0] = { ...initial.points[0], status: 'done', sent: initial.points[0].count, nextAt: null };
  initial.points[1] = { ...initial.points[1], status: 'running', sent: 2, lastAt: sunAt('11:35') };
  burst.settleState(initial);

  // User saves an edited schedule (12:00 -> 11:40) mid-day: total must stay 20, not stack 10 + 20 = 30.
  const editedPlan = burst.normalizeConfig({
    points: [
      { mode: 'random', from: '08:00', to: '10:00', count: 3, spread: true },
      { mode: 'random', from: '11:40', to: '14:00', count: 8, spread: true },
      { mode: 'random', from: '19:00', to: '23:00', count: 9, spread: true },
    ],
    weekendRandom: true,
  });
  const refreshed = burst.refreshPendingPlan(initial, { day: SUNDAY, burst: editedPlan, nowMs: sunAt('11:40'), random: seeded(22), friends: friends1 });
  assert.equal(burst.counts(refreshed).total, 20);
  assert.equal(refreshed.points.filter((p) => p.status === 'done' || p.status === 'running').length, 2);

  // Repeated reconcileState calls must remain completely stable (no re-roll / no snowballing).
  const tick1 = burst.reconcileState(refreshed, { day: SUNDAY, burst: editedPlan, nowMs: sunAt('11:41'), random: seeded(33), friends: friends1 });
  assert.deepEqual(tick1.points, refreshed.points);
  assert.equal(tick1.updatedAt, refreshed.updatedAt);

  // A previously snowballed 45-item state (done + running + excess pending clusters) self-heals back to 20.
  const corrupted = {
    ...refreshed,
    points: [
      ...refreshed.points,
      ...burst.freshState({ day: SUNDAY, burst: editedPlan, nowMs: sunAt('11:42'), random: seeded(44), friends: friends1 }).points.map((p, i) => ({
        ...p, id: `dup_${i}`,
      })),
    ],
  };
  assert.ok(burst.counts(corrupted).total > 20);
  const healed = burst.reconcileState(corrupted, { day: SUNDAY, burst: editedPlan, nowMs: sunAt('11:43'), random: seeded(55), friends: friends1 });
  assert.equal(burst.counts(healed).total, 20);
  const afterHeal = burst.reconcileState(healed, { day: SUNDAY, burst: editedPlan, nowMs: sunAt('11:44'), random: seeded(66), friends: friends1 });
  assert.deepEqual(afterHeal.points, healed.points);

  // Multi-friend weekend reconcileState must NOT multiply clusters by laneCount.
  const friends2 = [{ name: 'Hime', userid: '7640' }, { name: '拍拍', userid: '8821' }];
  const twoLane = burst.freshState({ day: SUNDAY, burst: plan, nowMs: sunAt('09:00'), random: seeded(77), friends: friends2 });
  assert.equal(burst.counts(twoLane).total, 40);
  const twoLaneTick = burst.reconcileState(twoLane, { day: SUNDAY, burst: plan, nowMs: sunAt('09:10'), random: seeded(88), friends: friends2 });
  assert.equal(burst.counts(twoLaneTick).total, 40);
  assert.deepEqual(twoLaneTick.points, twoLane.points);

  // Mid-day (16:41) weekend refresh/self-heal drops skipped(sent=0) ghosts and places ALL new pending
  // clusters strictly in the future (>= 16:46), never back into 10:44 / 14:55 overlapping old dots.
  const overlappingAfternoon = {
    ...refreshed,
    points: [
      { id: 's1', mode: 'random', origin: 'weekend', from: '10:30', to: '11:10', count: 2, sent: 0, status: 'skipped', startAt: sunAt('10:44'), nextAt: null, friend: 'Hime', friendUid: '7640' },
      { id: 'p1', mode: 'random', origin: 'weekend', from: '10:30', to: '11:10', count: 2, sent: 0, status: 'pending', startAt: sunAt('10:44'), nextAt: sunAt('10:44'), friend: 'Hime', friendUid: '7640' },
      { id: 's2', mode: 'random', origin: 'weekend', from: '14:30', to: '15:10', count: 5, sent: 0, status: 'skipped', startAt: sunAt('14:55'), nextAt: null, friend: 'Hime', friendUid: '7640' },
      { id: 'p2', mode: 'random', origin: 'weekend', from: '14:30', to: '15:10', count: 2, sent: 0, status: 'pending', startAt: sunAt('14:55'), nextAt: sunAt('14:55'), friend: 'Hime', friendUid: '7640' },
      { id: 'd1', mode: 'random', origin: 'weekend', from: '16:00', to: '16:40', count: 5, sent: 5, status: 'done', startAt: sunAt('16:18'), nextAt: null, friend: 'Hime', friendUid: '7640' },
      { id: 'p3', mode: 'random', origin: 'weekend', from: '21:20', to: '22:00', count: 2, sent: 0, status: 'pending', startAt: sunAt('21:46'), nextAt: sunAt('21:46'), friend: 'Hime', friendUid: '7640' },
    ],
  };
  const afternoonHealed = burst.reconcileState(overlappingAfternoon, {
    day: SUNDAY, burst: editedPlan, nowMs: sunAt('16:41'), random: seeded(99), friends: friends1,
  });
  assert.equal(burst.counts(afternoonHealed).total, 20);
  assert.equal(afternoonHealed.points.filter((p) => p.status === 'skipped').length, 0);
  assert.equal(afternoonHealed.points.filter((p) => p.status === 'done').length, 1);
  const newPending = afternoonHealed.points.filter((p) => p.status === 'pending');
  assert.ok(newPending.length > 0);
  assert.ok(newPending.every((p) => p.startAt >= sunAt('16:46')), 'all newly scheduled weekend pending points must be in the future');
  const afternoonStable = burst.reconcileState(afternoonHealed, {
    day: SUNDAY, burst: editedPlan, nowMs: sunAt('16:42'), random: seeded(101), friends: friends1,
  });
  assert.deepEqual(afternoonStable.points, afternoonHealed.points);
});
