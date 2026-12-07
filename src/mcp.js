/**
 * @file Stateless MCP Streamable HTTP endpoint (`POST /mcp`, JSON-RPC 2.0).
 *
 * Disabled unless `MCP_TOKEN` is configured. Authorizes via `Authorization: Bearer <MCP_TOKEN>`
 * (and also accepts valid dashboard Basic Auth / session cookies when dashboard auth is enabled).
 * Never exposes raw cookies, protobuf templates, or secrets.
 */
const crypto = require('node:crypto');
const httpAuth = require('./http-auth');
const repos = require('./repos');
const apiSession = require('./api-session');
const apiSender = require('./api-sender');
const apiProto = require('./api-proto');
const autoRead = require('./auto-read');
const burstPlanner = require('./burst');
const slowMail = require('./slow-mail');
const service = require('./service');
const doctor = require('./doctor');
const dbConfig = require('./db-config');

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = '2025-03-26';
const MAX_BODY_BYTES = 256 * 1024;

function resolvedToken(envObj = process.env) {
  return String(envObj?.MCP_TOKEN || '').trim();
}

function isEnabled(envObj = process.env) {
  return resolvedToken(envObj).length > 0;
}

function constantTimeTokenMatch(given, expected) {
  if (!given || !expected) return false;
  return crypto.timingSafeEqual(httpAuth.digest(String(given)), httpAuth.digest(String(expected)));
}

function authorize(req, res, { activeAuth = null, envObj = process.env } = {}) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (!httpAuth.sameOrigin(req)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify({ ok: false, error: 'Origin denied' }));
    return false;
  }
  const token = resolvedToken(envObj);
  if (!token) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify({ ok: false, error: 'MCP not enabled' }));
    return false;
  }
  const authHeader = String(req?.headers?.authorization || '');
  const bearer = /^Bearer\s+(\S+)$/i.exec(authHeader)?.[1] || '';
  if (bearer && constantTimeTokenMatch(bearer, token)) return true;
  if (activeAuth && activeAuth.authenticated(req)) return true;
  res.writeHead(401, {
    'Content-Type': 'application/json; charset=utf-8',
    'WWW-Authenticate': 'Bearer realm="Heartbeat Delivery MCP"',
  }).end(JSON.stringify({ ok: false, error: 'MCP authentication required' }));
  return false;
}

function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        req.pause();
        fail(Object.assign(new Error('MCP request body too large'), { statusCode: 413 }));
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(body);
    });
    req.on('error', fail);
  });
}

function parseJsonSafe(raw, fallback = null) {
  try {
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function templateConversationMeta(session) {
  if (!session?.template?.bodyB64) return null;
  try {
    const tpl = apiProto.templateConversation(session.template.bodyB64);
    if (!tpl || !tpl.conversationId) return null;
    return {
      conversationId: String(tpl.conversationId),
      hasShortId: Boolean(tpl.conversationShortId),
    };
  } catch (e) {
    return null;
  }
}

function sessionSummary(acc, session, ctx) {
  const state = apiSession.status(session, null);
  const refreshJob = ctx.loginWorkspace
    ? ctx.loginWorkspace.getRefreshJob(acc.label)
    : (ctx.apiRefreshJobs ? ctx.apiRefreshJobs.get(acc.label) || null : null);
  return {
    present: !!session,
    valid: !!state.valid,
    reason: state.reason || null,
    ageHours: state.ageHours,
    createdAt: (session && session.createdAt) || null,
    storage: (session && session._source) || null,
    douyinUid: apiSession.extractUid(session) || null,
    friend: (session && session.friend) || null,
    cookieCount: session && Array.isArray(session.cookies) ? session.cookies.length : 0,
    friendCount: session && Array.isArray(session.friends) ? session.friends.length : 0,
    hasCreateTemplate: !!(session && session.createTemplate && session.createTemplate.bodyB64),
    canCreateConversation: apiSender.canCreateConversation(session),
    hasFeedUrl: !!(session && session.feedUrl),
    hasSearchUrl: !!(session && session.searchUrl),
    feedPaths: session && Array.isArray(session.feedPaths) ? session.feedPaths : [],
    templateConversation: templateConversationMeta(session),
    refreshJob,
    ...(ctx.loginWorkspace ? ctx.loginWorkspace.accountStatus(acc, session) : {}),
  };
}

function resolveAccount(accountArg, ctx) {
  const label = String(accountArg || '').trim();
  if (label) {
    const acc = repos.getAccount(label);
    if (!acc) throw Object.assign(new Error(`账户不存在: ${label}`), { statusCode: 404 });
    return acc;
  }
  return ctx.currentAccount();
}

function boolSetting(accountId, key, fallback = false) {
  const v = repos.getAccountSetting(accountId, key, fallback);
  return !(v === false || v === 0 || v === '0' || v === 'false' || v === null || v === undefined || v === '');
}

const TOOL_DEFINITIONS = [
  {
    name: 'list_accounts',
    description: '列出所有抖音账号及其启用状态、好友数量和纯 API 会话概要（不包含 Cookie 或原始模板）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_account_diagnostics',
    description: '获取指定账号（默认当前活跃账号）的一站式排查快照：纯 API 会话元数据（含 hasCreateTemplate、templateConversation、refreshJob）、好友能力、自动已读配置与状态、今日排班进度、慢递状态和调度器状态。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '账号 label（可选，默认当前活跃账号）' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_events',
    description: '查询最近的系统事件日志（如 auto-read-fail、docker-session-refresh、send-failed 等），支持按账号和事件名过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '按账号 label 过滤（可选）' },
        event: { type: 'string', description: '按事件名精确或前缀过滤（可选，如 auto-read-fail）' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回条数，默认 40，最多 200' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_send_records',
    description: '查询指定账号的视频发送记录及统计信息。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '账号 label（可选，默认当前活跃账号）' },
        result: { type: 'string', enum: ['all', 'ok', 'failed'], description: '按结果过滤（可选）' },
        bucket: { type: 'string', description: '按分类/视频池过滤（可选）' },
        search: { type: 'string', description: '按标题/作者/好友搜索（可选）' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: '返回条数，默认 20，最多 100' },
        offset: { type: 'integer', minimum: 0, description: '分页偏移量，默认 0' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_read_records',
    description: '查询指定账号的已读记录（定时自动已读 auto、发送后已读 daily、慢递已读 slow）。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '账号 label（可选，默认当前活跃账号）' },
        kind: { type: 'string', enum: ['all', 'auto', 'daily', 'slow'], description: '按已读类型过滤（可选）' },
        result: { type: 'string', enum: ['all', 'ok', 'failed'], description: '按成功/失败过滤（可选）' },
        search: { type: 'string', description: '按好友/会话 ID/错误信息搜索（可选）' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回条数，默认 40，最多 200' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_today_plan',
    description: '只读查看指定账号今天的发送排班配置、各触发点状态与预选视频概况。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '账号 label（可选，默认当前活跃账号）' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'run_doctor',
    description: '执行运行环境自检（Node、SQLite/数据库、DATA_DIR、Playwright、浏览器、端口、账号与调度器状态）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'trigger_auto_read',
    description: '立即为指定账号执行一次自动已读检测，并返回每个好友的已读结果和最新状态。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '账号 label（可选，默认当前活跃账号）' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'refresh_api_session',
    description: '异步触发指定账号的纯 API 会话刷新（Docker 使用登录工作区协调刷新，本机启动临时浏览器导出）。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '账号 label（可选，默认当前活跃账号）' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'set_account_enabled',
    description: '暂停或恢复指定账号的定时发送（不删除数据，也不立即发送视频）。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '账号 label（可选，默认当前活跃账号）' },
        enabled: { type: 'boolean', description: 'true 为恢复运行，false 为暂停' },
      },
      required: ['enabled'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  },
];

async function executeTool(name, rawArgs, ctx) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  switch (name) {
    case 'list_accounts': {
      const active = ctx.activeLabel ? ctx.activeLabel() : null;
      const rows = repos.listAccounts();
      return {
        activeAccount: active,
        count: rows.length,
        accounts: rows.map((acc) => {
          const friends = repos.listFriends(acc.id);
          const session = apiSession.load(acc.label);
          const summary = sessionSummary(acc, session, ctx);
          return {
            label: acc.label,
            displayName: acc.display_name || acc.label,
            enabled: !!acc.enabled,
            active: acc.label === active,
            port: acc.port,
            friendCount: friends.length,
            enabledFriendCount: friends.filter((f) => f.enabled).length,
            apiSession: {
              present: summary.present,
              valid: summary.valid,
              reason: summary.reason,
              ageHours: summary.ageHours,
              douyinUid: summary.douyinUid,
              hasCreateTemplate: summary.hasCreateTemplate,
              hasFeedUrl: summary.hasFeedUrl,
              hasSearchUrl: summary.hasSearchUrl,
              ...(summary.loginState ? { loginState: summary.loginState } : {}),
            },
          };
        }),
      };
    }

    case 'get_account_diagnostics': {
      const acc = resolveAccount(args.account, ctx);
      const session = apiSession.load(acc.label);
      const day = ctx.today();
      const burstState = repos.getBurstState(acc.id);
      const plan = ctx.scheduleFromAccount(acc);
      const friends = repos.listFriends(acc.id);
      const slowState = repos.getSlowMailState(acc.id);
      const counts = burstState && burstState.day === day ? burstPlanner.counts(burstState) : null;
      return {
        now: new Date().toISOString(),
        day,
        version: ctx.appVersion || '',
        docker: process.env.DF_DOCKER === '1',
        account: {
          label: acc.label,
          displayName: acc.display_name || acc.label,
          enabled: !!acc.enabled,
          active: ctx.activeLabel ? acc.label === ctx.activeLabel() : false,
          port: acc.port,
        },
        settings: {
          videoSource: repos.getAccountSetting(acc.id, 'videoSource', 'pool'),
          sendMode: 'api',
          aiMode: repos.getAccountSetting(acc.id, 'aiMode', 'off'),
          naturalShare: boolSetting(acc.id, 'naturalShare', false),
          dailyReadEnabled: boolSetting(acc.id, 'dailyReadEnabled', true),
          maxVideoAgeDays: Number(repos.getAccountSetting(acc.id, 'maxVideoAgeDays', 7)) || 7,
          enabledPools: repos.listAccountPools(acc.id).filter((p) => p.enabled).map((p) => p.name),
        },
        apiSession: sessionSummary(acc, session, ctx),
        friends: friends.map((f) => ({
          name: f.name,
          userid: f.userid || '',
          enabled: !!f.enabled,
          canSendByName: apiSession.canSendTo(session, f.name),
          canSendByUid: f.userid ? apiSession.canSendToUid(session, f.userid) : false,
        })),
        autoRead: {
          config: autoRead.config(acc),
          state: autoRead.state(acc),
        },
        todayPlan: {
          day,
          summary: burstPlanner.summary(plan),
          todayDone: repos.countSendsByDay(day, acc.id),
          status: burstState && burstState.day === day ? burstState.status : 'not-generated',
          counts,
        },
        slowMail: {
          live: slowMail.isLive(slowState),
          status: (slowState && slowState.status) || 'idle',
          friend: (slowState && slowState.friend) || '',
          conversationId: (slowState && slowState.conversationId) || '',
          updatedAt: (slowState && slowState.updatedAt) || null,
        },
        scheduler: service.schedulerStatus(),
      };
    }

    case 'get_events': {
      const limit = clampInt(args.limit, 1, 200, 40);
      const accountFilter = String(args.account || '').trim();
      const eventFilter = String(args.event || '').trim();
      // Pull a wider window when filtering so callers still get up to `limit` matching rows.
      const fetchLimit = accountFilter || eventFilter ? Math.min(500, limit * 5) : limit;
      const items = repos.listEvents(fetchLimit)
        .map((row) => {
          const payload = parseJsonSafe(row.payload || '{}', row.payload || null);
          return {
            id: row.id,
            ts: row.ts,
            local: new Date(row.ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }),
            event: row.event,
            payload,
          };
        })
        .filter((row) => {
          if (eventFilter && row.event !== eventFilter && !row.event.startsWith(eventFilter)) return false;
          if (accountFilter) {
            const p = row.payload && typeof row.payload === 'object' ? row.payload : {};
            const acc = String(p.account || p.label || p.to || p.from || '');
            if (acc !== accountFilter) return false;
          }
          return true;
        })
        .slice(0, limit);
      return { count: items.length, items };
    }

    case 'get_send_records': {
      const acc = resolveAccount(args.account, ctx);
      const limit = clampInt(args.limit, 1, 100, 20);
      const offset = clampInt(args.offset, 0, 10000, 0);
      const result = String(args.result || 'all').trim();
      const ok = result === 'ok' ? true : (result === 'failed' ? false : null);
      const bucket = String(args.bucket || '').trim();
      const search = String(args.search || '').trim();
      const items = repos.querySends({
        accountId: acc.id, bucket, ok, search, limit, offset,
      }).map(ctx.formatSendRow);
      const allTotal = repos.countSends({ accountId: acc.id });
      const okCount = repos.countSends({ accountId: acc.id, ok: true });
      return {
        account: acc.label,
        todayDone: repos.countSendsByDay(ctx.today(), acc.id),
        total: repos.countSends({ accountId: acc.id, bucket, ok, search }),
        allTotal,
        okCount,
        failCount: Math.max(0, allTotal - okCount),
        limit,
        offset,
        items,
      };
    }

    case 'get_read_records': {
      const acc = resolveAccount(args.account, ctx);
      const limit = clampInt(args.limit, 1, 200, 40);
      const kind = String(args.kind || 'all').trim();
      const result = String(args.result || 'all').trim();
      const search = String(args.search || '').trim().toLowerCase();
      const all = repos.listReadEvents(1000)
        .map((row) => {
          const payload = parseJsonSafe(row.payload || '{}', {}) || {};
          const accountLabel = payload.account ? String(payload.account) : '';
          if (accountLabel && accountLabel !== acc.label) return null;
          const k = row.event.startsWith('auto-') ? 'auto' : (row.event.startsWith('daily-') ? 'daily' : 'slow');
          const ok = !row.event.endsWith('-fail');
          const friends = Array.isArray(payload.friends)
            ? payload.friends.filter(Boolean)
            : (payload.friend ? [String(payload.friend)] : []);
          const errors = Array.isArray(payload.errors) ? payload.errors.filter(Boolean) : [];
          return {
            id: row.id,
            ts: row.ts,
            local: new Date(row.ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }),
            kind: k,
            event: row.event,
            ok,
            friends,
            count: Number(payload.count) || friends.length || 1,
            conversationId: String(payload.conversationId || ''),
            error: String(payload.error || errors.join('; ') || ''),
            errors,
            nextAt: payload.nextAt || null,
          };
        })
        .filter(Boolean);
      const filtered = all.filter((item) => {
        if (kind !== 'all' && item.kind !== kind) return false;
        if (result === 'ok' && !item.ok) return false;
        if (result === 'failed' && item.ok) return false;
        if (search) {
          const hay = `${item.friends.join(' ')} ${item.conversationId} ${item.error}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });
      return {
        account: acc.label,
        total: filtered.length,
        okCount: all.filter((x) => x.ok).length,
        failCount: all.filter((x) => !x.ok).length,
        items: filtered.slice(0, limit),
      };
    }

    case 'get_today_plan': {
      const acc = resolveAccount(args.account, ctx);
      const day = ctx.today();
      const plan = ctx.scheduleFromAccount(acc);
      const stored = repos.getBurstState(acc.id);
      const current = stored && stored.day === day ? stored : null;
      const points = Array.isArray(current?.points)
        ? current.points.map((pt) => ({
          id: pt.id,
          mode: pt.mode,
          label: pt.label || '',
          scheduledAt: pt.at ? new Date(pt.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : null,
          count: pt.count,
          sent: pt.sent || 0,
          status: pt.status,
          friend: pt.friend || '',
          friendUid: pt.friendUid || '',
          lastError: pt.lastError || '',
          plannedVideos: Array.isArray(pt.plannedVideos)
            ? pt.plannedVideos.map((v) => ({
              awemeId: v.awemeId || v.id || '',
              title: String(v.title || '').slice(0, 80),
              author: v.author || '',
              bucket: v.bucket || '',
            }))
            : [],
        }))
        : [];
      return {
        account: acc.label,
        day,
        summary: burstPlanner.summary(plan),
        generated: !!current,
        status: current ? current.status : 'not-generated',
        counts: current ? burstPlanner.counts(current) : null,
        points,
      };
    }

    case 'run_doctor': {
      const checks = await doctor.run();
      return {
        ok: checks.every((c) => c.ok),
        version: ctx.appVersion || '',
        docker: process.env.DF_DOCKER === '1',
        dbDriver: dbConfig.load().driver,
        scheduler: service.schedulerStatus(),
        checks,
      };
    }

    case 'trigger_auto_read': {
      const acc = resolveAccount(args.account, ctx);
      const result = await autoRead.tick(acc, { force: true });
      repos.logEvent('mcp-action', { tool: 'trigger_auto_read', account: acc.label, ok: !!result.ok });
      return {
        ok: !!result.ok,
        account: acc.label,
        error: result.error || null,
        checked: result.checked || [],
        state: result.state || autoRead.state(acc),
      };
    }

    case 'refresh_api_session': {
      const acc = resolveAccount(args.account, ctx);
      if (typeof ctx.startApiSessionRefresh !== 'function') {
        throw Object.assign(new Error('会话刷新接口不可用'), { statusCode: 500 });
      }
      const out = ctx.startApiSessionRefresh(acc);
      repos.logEvent('mcp-action', { tool: 'refresh_api_session', account: acc.label, ok: !!out.ok });
      return out;
    }

    case 'set_account_enabled': {
      if (typeof args.enabled !== 'boolean') {
        throw Object.assign(new Error('enabled 参数必须为布尔值'), { statusCode: 400 });
      }
      const acc = resolveAccount(args.account, ctx);
      repos.setAccountEnabled(acc.id, args.enabled);
      repos.logEvent(args.enabled ? 'account-resume' : 'account-pause', { label: acc.label, via: 'mcp' });
      repos.logEvent('mcp-action', { tool: 'set_account_enabled', account: acc.label, enabled: args.enabled });
      return { ok: true, account: acc.label, enabled: args.enabled };
    }

    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { jsonRpcCode: -32602 });
  }
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: err };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

async function handleJsonRpcMessage(message, ctx) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return jsonRpcError(null, -32600, 'Invalid Request');
  }
  const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
  const id = hasId ? message.id : undefined;
  const method = message.method;
  if (message.jsonrpc !== '2.0' || typeof method !== 'string') {
    return hasId ? jsonRpcError(id, -32600, 'Invalid Request') : null;
  }
  // JSON-RPC notifications (no id) must not receive a response object.
  if (!hasId) return null;

  if (method === 'initialize') {
    const requested = String(message.params?.protocolVersion || '');
    const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : DEFAULT_PROTOCOL;
    return jsonRpcResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: {
        name: 'douyin-forwarder',
        version: ctx.appVersion || '0.0.0',
      },
    });
  }
  if (method === 'ping') {
    return jsonRpcResult(id, {});
  }
  if (method === 'tools/list') {
    return jsonRpcResult(id, { tools: TOOL_DEFINITIONS });
  }
  if (method === 'tools/call') {
    const toolName = String(message.params?.name || '').trim();
    if (!toolName || !TOOL_DEFINITIONS.some((t) => t.name === toolName)) {
      return jsonRpcError(id, -32602, `Unknown tool: ${toolName || '(empty)'}`);
    }
    try {
      const result = await executeTool(toolName, message.params?.arguments, ctx);
      return jsonRpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
        isError: false,
      });
    } catch (e) {
      if (e && e.jsonRpcCode) return jsonRpcError(id, e.jsonRpcCode, e.message);
      const msg = (e && e.message ? e.message : String(e)).split('\n')[0];
      return jsonRpcResult(id, {
        content: [{ type: 'text', text: msg }],
        isError: true,
      });
    }
  }
  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}

async function handleHttpRequest(req, res, ctx) {
  if (!authorize(req, res, { activeAuth: ctx.activeAuth, envObj: ctx.envObj || process.env })) return;
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST' })
      .end(JSON.stringify({ ok: false, error: 'Method Not Allowed; use POST /mcp' }));
    return;
  }
  let raw;
  try {
    raw = await readRawBody(req);
  } catch (e) {
    const status = e && e.statusCode ? e.statusCode : 400;
    if (status === 413) res.setHeader('Connection', 'close');
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify(jsonRpcError(null, -32600, e.message)));
    return;
  }
  let payload;
  try {
    payload = JSON.parse(raw || '');
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify(jsonRpcError(null, -32700, 'Parse error')));
    return;
  }
  if (Array.isArray(payload)) {
    if (!payload.length) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
        .end(JSON.stringify(jsonRpcError(null, -32600, 'Invalid Request')));
      return;
    }
    const responses = [];
    for (const item of payload) {
      const reply = await handleJsonRpcMessage(item, ctx);
      if (reply) responses.push(reply);
    }
    if (!responses.length) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify(responses));
    return;
  }
  const reply = await handleJsonRpcMessage(payload, ctx);
  if (!reply) {
    res.writeHead(202).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    .end(JSON.stringify(reply));
}

module.exports = {
  TOOL_DEFINITIONS,
  isEnabled,
  authorize,
  executeTool,
  handleJsonRpcMessage,
  handleHttpRequest,
};
