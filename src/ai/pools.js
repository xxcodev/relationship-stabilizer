/**
 * @file AI expansion of a video category into concrete child categories.
 * Returns names/keywords only; the dashboard validates and persists them.
 */
const client = require('./client');

const SYSTEM =
  '你是抖音内容分类助手。给一个父分类，生成 4–8 个具体、可搜索、互不重复的子分类。' +
  '分类名要短（2–12 个汉字或常见英文），搜索词可以更具体一点。' +
  '不要重复父分类或已有分类，不要写泛泛的“视频”“合集”“推荐”。' +
  '只返回 JSON：{"categories":[{"name":"洛丽塔","keyword":"洛丽塔穿搭"}]}。';

function clean(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[|<>{}[\]`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function validName(name, existing, parentName) {
  const n = clean(name, 20);
  if (n.length < 2) return null;
  if (n === parentName) return null;
  if (existing.some((x) => x.toLowerCase() === n.toLowerCase())) return null;
  return n;
}

const ANGLES = [
  { name: '细分圈层与流派', guidance: '从垂直亚文化、细分流派、特定受众圈层切入' },
  { name: '热梗玩法与高互动', guidance: '从抖音高互动玩法、二创挑战、整活热梗切入' },
  { name: '创作过程与技术干货', guidance: '从幕后制作、实操教程、工具装备或评测开箱切入' },
  { name: '审美风格与场景氛围', guidance: '从具体视觉美学、年代复古、场景穿搭或情绪氛围切入' },
  { name: '冷门垂直与宝藏向', guidance: '避开常见头部大词，挖掘小众垂直、细分题材与冷门宝藏方向' },
  { name: '跨界混搭与创意延伸', guidance: '从跨圈层联动、生活化落地或意想不到的创意结合切入' },
];

function normalizeOffset(raw) {
  if (raw == null || raw === '') return 50;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 50;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function offsetStrategy(offset) {
  const temperature = Number((0.35 + (offset / 100) * 0.9).toFixed(2));
  if (offset <= 30) {
    return {
      tier: 'low',
      temperature,
      guidance: '偏移量偏低（贴合模式）：紧扣父分类主流高相关方向，稳妥且易于搜出优质视频。',
    };
  }
  if (offset <= 70) {
    return {
      tier: 'mid',
      temperature,
      guidance: '偏移量适中（均衡发散）：兼顾强相关性与新鲜感，主动避开最泛滥的套路大词，挖掘中腰部具体垂类。',
    };
  }
  return {
    tier: 'high',
    temperature,
    guidance: '偏移量较高（探索发散）：刻意跳出常规高频词，优先挖掘小众垂直、细分美学、圈层热梗或跨界创意方向。',
  };
}

/**
 * @param {{parent:{name:string,keyword:string}, existing:string[], hint?:string, offset?:number, angleIndex?:number, cfg?:object, fetchImpl?:Function, random?:Function}} opts
 */
async function expand({ parent, existing = [], hint = '', offset = 50, angleIndex = null, cfg = null, fetchImpl = null, random = Math.random } = {}) {
  const conf = cfg || client.load();
  if (!client.configured(conf)) throw new Error('AI 未启用或缺少 API Key');
  const parentName = clean(parent && parent.name, 20);
  if (!parentName) throw new Error('缺少父分类');
  const offsetPct = normalizeOffset(offset);
  const strat = offsetStrategy(offsetPct);
  const idx = Number.isInteger(angleIndex)
    ? ((angleIndex % ANGLES.length) + ANGLES.length) % ANGLES.length
    : Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * ANGLES.length);
  const angle = ANGLES[idx];
  const seedTag = Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * 9000 + 1000);
  const out = await client.chatJson({
    cfg: conf,
    temperature: strat.temperature,
    fetchImpl: fetchImpl || global.fetch,
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: [
          `父分类：${parentName}`,
          `父分类搜索词：${clean(parent.keyword, 60)}`,
          `已有分类（禁止重复或近义改写）：${JSON.stringify(existing.slice(0, 80))}`,
          `发散偏移量：${offsetPct}% — ${strat.guidance}`,
          `本次切入维度（#${seedTag}）：${angle.name}（${angle.guidance}）`,
          hint ? `用户希望优先覆盖的方向：${clean(hint, 80)}` : '',
        ].filter(Boolean).join('\n'),
      },
    ],
  });
  const data = out.data || {};
  const list = Array.isArray(data.categories) ? data.categories : (Array.isArray(data.items) ? data.items : []);
  const categories = [];
  const names = new Set();
  for (const item of list) {
    const name = validName(item && item.name, [...existing, ...names], parentName);
    if (!name || names.has(name.toLowerCase())) continue;
    const keyword = clean(item && (item.keyword || item.search || name), 40) || name;
    categories.push({ name, keyword });
    names.add(name.toLowerCase());
    if (categories.length >= 8) break;
  }
  if (!categories.length) throw new Error('AI 没有生成可用分类');
  return { categories, model: conf.model, offset: offsetPct, angle: angle.name, temperature: strat.temperature };
}

module.exports = { expand, SYSTEM, ANGLES, normalizeOffset, offsetStrategy };
