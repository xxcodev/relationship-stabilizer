/** HTTP authentication and an on-demand, workspace-scoped noVNC proxy. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const VNC_PORT = 5901;
const NOVNC_PORT = 6080;
const PROXY_PATH = /^\/login-desktop\/([a-zA-Z0-9_-]{16,100})\/([a-zA-Z0-9_./-]+)$/;
const HTTP_METHODS = new Set(['GET', 'HEAD']);
const secret = crypto.randomBytes(32);
let credentials;
let desktop;

function loadCredentials() {
  if (credentials) return credentials;
  const username = process.env.DASH_USERNAME || 'admin';
  const file = process.env.DASH_PASSWORD_FILE;
  if (file && process.env.DASH_PASSWORD) {
    throw new Error('Set only one of DASH_PASSWORD and DASH_PASSWORD_FILE');
  }
  const password = file ? fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '') : process.env.DASH_PASSWORD;
  if (!password || username.includes(':')) {
    throw new Error('Docker dashboard requires DASH_PASSWORD or DASH_PASSWORD_FILE and a valid DASH_USERNAME');
  }
  credentials = digest(`${username}:${password}`);
  return credentials;
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function authenticated(req) {
  const match = /^Basic ([\w+/]+=*)$/i.exec(req.headers.authorization || '');
  if (!match) return false;
  return crypto.timingSafeEqual(loadCredentials(), digest(Buffer.from(match[1], 'base64')));
}

function sameOrigin(req) {
  if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return false;
  if (!req.headers.origin) return true;
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch (e) {
    return false;
  }
}

function authorize(req, res) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (HTTP_METHODS.has(req.method) && req.url === '/healthz') {
    res.writeHead(200, { 'Cache-Control': 'no-store' }).end('ok');
    return false;
  }
  if (!sameOrigin(req)) {
    res.writeHead(403, { 'Cache-Control': 'no-store' }).end('Origin denied');
    return false;
  }
  if (!authenticated(req)) {
    res.writeHead(401, {
      'Cache-Control': 'no-store',
      'WWW-Authenticate': 'Basic realm="Heartbeat Delivery", charset="UTF-8"',
    }).end('Authentication required');
    return false;
  }
  return true;
}

function proxyPath(req) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const match = PROXY_PATH.exec(url.pathname);
  if (!match || match[2].split('/').some((part) => part === '.' || part === '..')) return null;
  return { id: match[1], path: `/${match[2]}`, search: url.search };
}

function grant(id) {
  return crypto.createHmac('sha256', secret).update(id).digest('hex');
}

function hasGrant(req, id) {
  const token = /(?:^|;\s*)df_vnc=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  return !!token && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(grant(id)));
}

function localPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(400).once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => finish(true));
  });
}

function desktopProcess(name, args, record) {
  const child = spawn(name, args, { stdio: ['ignore', 'ignore', 'inherit'] });
  child.on('error', (error) => { record.error = error; });
  child.on('exit', (code, signal) => { record.error ||= new Error(`${name} stopped (${code ?? signal})`); });
  record.children.push(child);
}

function waitClosed(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill('SIGTERM');
  });
}

function stopDesktop(record) {
  if (!record.stopped) {
    record.stopped = Promise.all(record.children.map(waitClosed)).finally(() => {
      if (desktop === record) desktop = null;
    });
  }
  return record.stopped;
}

async function ensureDesktop(id) {
  if (desktop && (desktop.id !== id || desktop.error || desktop.stopped)) await stopDesktop(desktop);
  if (!desktop) {
    const record = { id, children: [], error: null };
    desktop = record;
    desktopProcess('x11vnc', ['-display', process.env.DISPLAY || ':99', '-localhost', '-nopw', '-forever', '-shared', '-rfbport', String(VNC_PORT)], record);
    desktopProcess('websockify', ['--web=/usr/share/novnc', `127.0.0.1:${NOVNC_PORT}`, `127.0.0.1:${VNC_PORT}`], record);
    record.ready = (async () => {
      for (let i = 0; i < 24 && !record.error && !record.stopped; i++) {
        if (await localPortOpen(NOVNC_PORT) && await localPortOpen(VNC_PORT)) return;
        await sleep(250);
      }
      throw record.error || new Error('Remote desktop failed to start');
    })().catch(async (error) => {
      await stopDesktop(record);
      throw error;
    });
  }
  return desktop.ready;
}

function proxyAsset(req, res, path) {
  const upstream = http.request({ hostname: '127.0.0.1', port: NOVNC_PORT, path, method: req.method }, (response) => {
    res.writeHead(response.statusCode, { 'Content-Type': response.headers['content-type'] || 'application/octet-stream' });
    response.on('error', () => res.destroy());
    response.pipe(res);
  });
  upstream.setTimeout(8000, () => upstream.destroy());
  upstream.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end('Remote desktop unavailable');
  });
  res.on('close', () => upstream.destroy());
  upstream.end();
}

function handle(req, res, { canView }) {
  if (!req.url.startsWith('/login-desktop/')) return false;
  const target = proxyPath(req);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (!target || !HTTP_METHODS.has(req.method) || !canView(target.id)) {
    res.writeHead(404).end('Login workspace unavailable');
    return true;
  }
  ensureDesktop(target.id).then(() => {
    if (res.destroyed) return;
    if (!canView(target.id)) return res.writeHead(404).end('Login workspace unavailable');
    if (target.path === '/vnc.html') {
      const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `df_vnc=${grant(target.id)}; Path=/login-desktop/${target.id}/; HttpOnly; SameSite=Strict${secure}`);
    }
    proxyAsset(req, res, target.path + target.search);
  }).catch((error) => {
    console.error(`Remote desktop: ${error.message}`);
    if (!res.destroyed) res.writeHead(502).end('Remote desktop unavailable');
  });
  return true;
}

function proxySocket(req, socket, head, id, canView) {
  const headers = { connection: 'Upgrade', upgrade: 'websocket' };
  for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  const upstream = http.request({ hostname: '127.0.0.1', port: NOVNC_PORT, path: '/websockify', headers });
  upstream.once('upgrade', (response, target, upstreamHead) => {
    const close = () => { socket.destroy(); target.destroy(); };
    if (socket.destroyed || !canView(id)) return close();
    const reply = [`HTTP/1.1 ${response.statusCode} ${response.statusMessage}`];
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      reply.push(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}`);
    }
    socket.write(reply.join('\r\n') + '\r\n\r\n');
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) target.write(head);
    const check = setInterval(() => { if (!canView(id)) close(); }, 500);
    check.unref();
    socket.on('close', () => { clearInterval(check); target.destroy(); });
    target.on('close', close).on('error', close);
    target.pipe(socket).pipe(target);
  });
  upstream.on('response', (response) => { response.resume(); socket.destroy(); });
  upstream.on('error', () => socket.destroy());
  upstream.setTimeout(5000, () => upstream.destroy());
  socket.on('close', () => upstream.destroy()).on('error', () => upstream.destroy());
  upstream.end();
}

function attach(server, { canView }) {
  loadCredentials();
  server.on('upgrade', (req, socket, head) => {
    const target = proxyPath(req);
    if (!target || target.path !== '/websockify' || !sameOrigin(req) || !canView(target.id) ||
        !(authenticated(req) || hasGrant(req, target.id)) || desktop?.id !== target.id || desktop.error) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    proxySocket(req, socket, head, target.id, canView);
  });
  const idle = setInterval(() => {
    if (desktop && !canView(desktop.id)) void stopDesktop(desktop);
  }, 1000);
  idle.unref();
  server.once('close', () => {
    clearInterval(idle);
    if (desktop) void stopDesktop(desktop);
  });
}

module.exports = { loadCredentials, authorize, handle, attach };
