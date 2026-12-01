/**
 * @file AI configuration, assistant, action proposal, and execution routes (`/api/ai/*`).
 */
const path = require('path');
const { spawn } = require('child_process');
const env = require('../env');
const repos = require('../repos');
const aiClient = require('../ai/client');
const aiAssistant = require('../ai/assistant');
const aiActions = require('../ai/actions');

module.exports = async function handleAiRoutes(req, res, u, ctx) {
  const {
    send, readJsonBody, currentAccount, accountFromInput,
    configFromDb, sanitize, persist, regenerateToday,
    loginWorkspace, manualSendBlocked, runSendJob, getSendJob,
  } = ctx;

  if (u.pathname === '/api/ai/status') {
    const acc = currentAccount();
    const conf = aiClient.load();
    send(res, 200, {
      ok: true,
      config: aiClient.publicConfig(conf),
      account: acc.label,
      accountName: acc.display_name || acc.label,
      aiMode: repos.getAccountSetting(acc.id, 'aiMode', 'off'),
    });
    return true;
  }

  if (u.pathname === '/api/ai/config' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const patch = {};
    for (const key of ['enabled', 'assistantEnabled']) {
      if (input[key] != null) patch[key] = !!input[key];
    }
    for (const key of ['baseUrl', 'model', 'apiKey']) {
      if (input[key] != null) patch[key] = String(input[key]).trim();
    }
    if (input.timeoutMs != null) patch.timeoutMs = Number(input.timeoutMs);
    const acc = accountFromInput(input);
    const modes = ['off', 'moderate', 'rank', 'rank+moderate'];
    if (input.aiMode != null) {
      if (!modes.includes(input.aiMode)) {
        send(res, 400, { ok: false, error: 'aiMode 必须是 off|moderate|rank|rank+moderate' });
        return true;
      }
      repos.setAccountSetting(acc.id, 'aiMode', input.aiMode);
    }
    const publicConf = aiClient.save(patch);
    send(res, 200, { ok: true, config: publicConf, account: acc.label, aiMode: repos.getAccountSetting(acc.id, 'aiMode', 'off') });
    return true;
  }

  if (u.pathname === '/api/ai/test' && req.method === 'POST') {
    try {
      const out = await aiClient.chat({
        messages: [{ role: 'user', content: '只回复两个字母：OK' }],
        timeoutMs: 15000,
      });
      send(res, 200, { ok: true, answer: out.content.slice(0, 200), usage: out.usage });
    } catch (e) {
      send(res, 502, { ok: false, error: e.message.split('\n')[0] });
    }
    return true;
  }

  if (u.pathname === '/api/ai/action' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    try {
      const out = await aiActions.propose({ acc, text: input.question, history: input.history });
      send(res, 200, { ok: true, answer: out.answer, actions: out.actions, model: out.model });
    } catch (e) {
      send(res, 502, { ok: false, error: e.message.split('\n')[0] });
    }
    return true;
  }

  if (u.pathname === '/api/ai/execute' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    const action = aiActions.validateAction(input.action, acc);
    if (!action) {
      send(res, 400, { ok: false, error: '不支持的 AI 操作或参数无效' });
      return true;
    }
    const publicAction = aiActions.publicAction(action, acc);
    let result = {};
    switch (action.type) {
      case 'set_enabled': {
        repos.setAccountEnabled(acc.id, action.args.enabled);
        repos.logEvent(action.args.enabled ? 'ai-resume' : 'ai-pause', { account: acc.label });
        result = { enabled: action.args.enabled };
        break;
      }
      case 'set_schedule': {
        const current = configFromDb(acc);
        const cfg = sanitize({
          ...current,
          schedulePoints: action.args.schedulePoints ?? current.schedulePoints,
          burstMinSec: action.args.burstMinSec ?? current.burstMinSec,
          burstMaxSec: action.args.burstMaxSec ?? current.burstMaxSec,
          burstDurationFloor: action.args.burstDurationFloor ?? current.burstDurationFloor,
          burstFallbackSec: action.args.burstFallbackSec ?? current.burstFallbackSec,
        });
        result = { config: persist(cfg, acc) };
        break;
      }
      case 'set_video_source': {
        repos.setAccountSetting(acc.id, 'videoSource', action.args.source);
        result = { videoSource: action.args.source };
        break;
      }
      case 'set_ai_mode': {
        repos.setAccountSetting(acc.id, 'aiMode', action.args.mode);
        result = { aiMode: action.args.mode };
        break;
      }
      case 'set_ban_words': {
        repos.setAccountSetting(acc.id, 'banWords', action.args.words);
        result = { banWords: action.args.words };
        break;
      }
      case 'set_pools': {
        for (const p of repos.listPools()) {
          repos.setAccountPoolEnabled(acc.id, p.name, action.args.pools.includes(p.name));
        }
        result = { pools: action.args.pools };
        break;
      }
      case 'set_natural_share': {
        repos.setAccountSetting(acc.id, 'naturalShare', !!action.args.enabled);
        result = { naturalShare: !!action.args.enabled };
        break;
      }
      case 'replan_today': {
        result = regenerateToday(acc);
        break;
      }
      case 'refresh_session': {
        if (loginWorkspace) {
          result = loginWorkspace.startRefresh(acc);
          break;
        }
        const child = spawn(process.execPath, [path.join(env.ROOT, 'src', 'index.js'), 'api:export', '--account', acc.label], {
          cwd: env.ROOT,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
        result = { started: true };
        break;
      }
      case 'send_now': {
        const blocked = manualSendBlocked(acc, false);
        if (blocked) {
          send(res, blocked.status, { ok: false, error: blocked.error });
          return true;
        }
        runSendJob({ accountLabel: acc.label }).catch(() => {});
        result = { started: true, jobId: getSendJob().id };
        break;
      }
      default:
        send(res, 400, { ok: false, error: '不支持的 AI 操作' });
        return true;
    }
    repos.logEvent('ai-action', { account: acc.label, type: action.type, summary: publicAction.summary });
    send(res, 200, { ok: true, type: action.type, summary: publicAction.summary, result });
    return true;
  }

  if (u.pathname === '/api/ai/ask' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    try {
      const out = await aiAssistant.ask({ acc, question: input.question, history: input.history });
      send(res, 200, { ok: true, answer: out.answer, usage: out.usage });
    } catch (e) {
      send(res, 502, { ok: false, error: e.message.split('\n')[0] });
    }
    return true;
  }

  if (u.pathname === '/api/ai/config-draft' && req.method === 'POST') {
    const input = await readJsonBody(req);
    const acc = accountFromInput(input);
    try {
      const out = await aiAssistant.draftConfig({ acc, text: input.text });
      send(res, 200, { ok: true, draft: out.draft, usage: out.usage });
    } catch (e) {
      send(res, 502, { ok: false, error: e.message.split('\n')[0] });
    }
    return true;
  }

  return false;
};
