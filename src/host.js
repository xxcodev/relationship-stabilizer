/**
 * @file Child-process host: keeps `dashboard` and `schedule` alive for the Electron shell or CLI.
 */
// The host owns the two long-lived processes. All business logic stays in the
// `node src/index.js <cmd>` subcommands, so the packaged app, the dev app and a plain
// CLI supervisor behave identically. Electron runs its own Node build, so children are
// spawned with ELECTRON_RUN_AS_NODE=1 (ignored when the parent is plain Node).
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('node:http');
const https = require('node:https');
const path = require('path');
const sessionRefresh = require('./session-refresh');
const maintenance = require('./maintenance');

const ROOT = path.resolve(__dirname, '..');
const MAINTENANCE_INITIAL_DELAY_MS = 60 * 1000;
const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readAccounts(dataDir, onError = null) {
  const db = require('./db');
  try {
    const conn = db.open();
    const rows = conn.prepare('SELECT label, port FROM accounts ORDER BY id').all();
    return rows.map((r) => ({ label: String(r.label), port: Number(r.port) })).filter((r) => r.label);
  } catch (e) {
    if (typeof onError === 'function') onError(e);
    return [];
  } finally {
    try { db.close(); } catch (e) {}
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function ping(url, timeout = 1500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return resolve(false);
    }
    const useHttps = parsed.protocol === 'https:';
    const mod = useHttps ? https : http;
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname);
    const req = mod.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (useHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        // Local loopback readiness check must work with domain-issued or self-signed certs.
        ...(useHttps && isLoopback ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 300);
      }
    );
    req.setTimeout(timeout, () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    req.end();
  });
}

class Host {
  /**
   * @param {{dataDir?: string, port?: number, runDir?: string, readyPath?: string, shutdownGraceMs?: number, env?: object, onLog?: Function}} opts
   */
  constructor({ dataDir, port = 9400, runDir, readyPath = '/api/status', shutdownGraceMs = 1500, env = {}, onLog } = {}) {
    this.dataDir = path.resolve(dataDir || path.join(ROOT, 'data'));
    // The DB helpers read DATA_DIR / DB_FILE from the environment; set them before any open().
    process.env.DATA_DIR = this.dataDir;
    process.env.DB_FILE = path.join(this.dataDir, 'app.db');
    this.port = Number(port);
    this.logDir = path.join(this.dataDir, 'logs');
    this.runDir = runDir || path.join(this.dataDir, 'run');
    this.readyPath = readyPath;
    this.shutdownGraceMs = shutdownGraceMs;
    this.children = {};
    this.timers = [];
    this.timeouts = [];
    this.maintenanceRunning = false;
    this.stopping = false;
    this.owned = false;
    this.intentional = new Set();
    this.restartTimers = {};
    this.onLog = onLog || (() => {});
    this.env = {
      ...process.env,
      ...env,
      DATA_DIR: this.dataDir,
      DF_RUN_DIR: this.runDir,
      // absolute paths keep a packaged app out of its read-only .app bundle
      DB_FILE: path.join(this.dataDir, 'app.db'),
      SHOTS_DIR: path.join(this.dataDir, 'shots'),
    };
  }

  log(message) {
    try {
      this.onLog(`host: ${message}`);
    } catch (e) {}
  }

  spawnChild(name, args, extraEnv = null) {
    const existing = this.children[name];
    if (existing && existing.exitCode === null && alive(existing.pid)) {
      this.log(`${name} already running pid=${existing.pid}; not spawning another`);
      return existing;
    }
    fs.mkdirSync(this.logDir, { recursive: true });
    const logPath = path.join(this.logDir, `${name}.log`);
    try { maintenance.rotateLogFile(logPath, { copyTruncate: false }); } catch (e) {}
    const out = fs.openSync(logPath, 'a');
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: extraEnv ? { ...this.env, ...extraEnv } : this.env,
      windowsHide: true,
      stdio: ['ignore', out, out],
    });
    child.on('error', (e) => this.log(`${name} spawn failed: ${e.message}`));
    child.on('exit', (code, signal) => {
      try {
        fs.closeSync(out);
      } catch (e) {}
      if (this.children[name] === child) delete this.children[name];
      if (this.stopping) return;
      if (this.intentional.delete(name)) {
        this.log(`${name} exited for a requested restart (code=${code})`);
        return;
      }
      this.log(`${name} exited code=${code} signal=${signal || '-'}; restarting in 2s`);
      const t = setTimeout(() => {
        delete this.restartTimers[name];
        if (!this.stopping) this.spawnChild(name, args, extraEnv);
      }, 2000);
      if (t.unref) t.unref();
      this.restartTimers[name] = t;
    });
    this.children[name] = child;
    this.log(`${name} started pid=${child.pid}`);
    return child;
  }

  runOnce(args, logName = 'init.log') {
    fs.mkdirSync(this.logDir, { recursive: true });
    const logPath = path.join(this.logDir, logName);
    try { maintenance.rotateLogFile(logPath, { copyTruncate: false }); } catch (e) {}
    const out = fs.openSync(logPath, 'a');
    let closed = false;
    const closeOut = () => {
      if (closed) return;
      closed = true;
      try { fs.closeSync(out); } catch (e) {}
    };
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        cwd: ROOT,
        env: this.env,
        windowsHide: true,
        stdio: ['ignore', out, out],
      });
      child.on('error', (err) => {
        closeOut();
        reject(err);
      });
      child.on('close', (code) => {
        closeOut();
        if (code === 0) resolve();
        else reject(new Error(`${args.join(' ')} exited ${code}; see ${logPath}`));
      });
    });
  }

  async runMaintenanceTick() {
    if (this.stopping || this.maintenanceRunning) return;
    this.maintenanceRunning = true;
    try {
      const report = await maintenance.runMaintenance({
        dataDir: this.dataDir,
        logDir: this.logDir,
        shotsDir: this.env.SHOTS_DIR,
        backupDir: path.join(this.dataDir, 'backups'),
        runBackupFn: () => this.runOnce(['src/backup.js'], 'maintenance.log'),
        pruneEventsFn: (days) => this.runOnce(['src/maintenance.js', 'prune-events', String(days)], 'maintenance.log'),
        onLog: (msg) => this.log(msg),
      });
      if (report.errors.length) this.log(`maintenance warnings: ${report.errors.join('; ')}`);
    } catch (e) {
      this.log(`maintenance failed: ${e.message}`);
    } finally {
      this.maintenanceRunning = false;
    }
  }

  async start() {
    fs.mkdirSync(this.runDir, { recursive: true });
    fs.mkdirSync(this.logDir, { recursive: true });

    const pidFile = path.join(this.runDir, 'host.pid');
    if (fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      if (alive(pid) && pid !== process.pid) {
        throw new Error(`another host is already running (pid ${pid}) on ${this.dataDir}`);
      }
    }
    fs.writeFileSync(pidFile, String(process.pid));
    this.owned = true;
    fs.writeFileSync(
      path.join(this.runDir, 'host.json'),
      JSON.stringify({ pid: process.pid, port: this.port, dataDir: this.dataDir, startedAt: new Date().toISOString() }, null, 2)
    );
    for (const marker of ['stop', 'restart-scheduler']) fs.rmSync(path.join(this.runDir, marker), { force: true });

    // first run: create + seed the database (init is idempotent). With an external backend
    // there may be no local app.db, so check for accounts instead of the SQLite file.
    if (!readAccounts(this.dataDir, (e) => this.log(`db readAccounts failed: ${e.message}`)).length) {
      this.log('no accounts configured; running init');
      await this.runOnce(['src/index.js', 'init']);
      this.log('init ok');
    }
    if (this.stopping) return;

    // A detached browser-server can outlive the previous app instance and hold the Chrome
    // profile. Close it before starting new children so session exports and sends can proceed.
    for (const acc of readAccounts(this.dataDir)) {
      if (!acc.port) continue;
      const closed = await sessionRefresh.closeBrowser(acc.port);
      if (!closed) this.log(`stale browser on :${acc.port} did not close`);
      if (this.stopping) return;
    }

    this.spawnChild('dashboard', ['src/index.js', 'dashboard', '--port', String(this.port)]);
    this.spawnSchedules();
    this.timers.push(setInterval(() => this.control(), 2000));
    const initialMaint = setTimeout(() => { void this.runMaintenanceTick(); }, MAINTENANCE_INITIAL_DELAY_MS);
    if (initialMaint.unref) initialMaint.unref();
    this.timeouts.push(initialMaint);
    const periodicMaint = setInterval(() => { void this.runMaintenanceTick(); }, MAINTENANCE_INTERVAL_MS);
    if (periodicMaint.unref) periodicMaint.unref();
    this.timers.push(periodicMaint);
    await this.waitReady(30000);
    const proto = this.usesHttps() ? 'https' : 'http';
    this.log(`ready at ${proto}://127.0.0.1:${this.port}`);
  }

  scheduleNames() {
    return [...new Set([...Object.keys(this.children), ...Object.keys(this.restartTimers)])]
      .filter((n) => n === 'schedule' || n.startsWith('schedule:'));
  }

  // one scheduler child per account: each child has its own profile, port, plan and API session
  spawnSchedules() {
    const labels = readAccounts(this.dataDir);
    const targets = labels.length ? labels.map((r) => r.label) : [''];
    for (const label of targets) {
      const name = label ? `schedule:${label}` : 'schedule';
      const args = ['src/index.js', 'schedule'];
      const extraEnv = label ? { ACCOUNT: label } : null;
      this.spawnChild(name, args, extraEnv);
    }
  }

  stopSchedules() {
    for (const name of this.scheduleNames()) {
      clearTimeout(this.restartTimers[name]);
      delete this.restartTimers[name];
      const child = this.children[name];
      if (child && child.exitCode === null) {
        this.intentional.add(name);
        try { child.kill('SIGTERM'); } catch (e) { this.intentional.delete(name); }
      }
      delete this.children[name];
    }
  }

  usesHttps() {
    return Boolean(String(this.env.DASH_TLS_CERT || '').trim() || String(this.env.DASH_TLS_KEY || '').trim());
  }

  async waitReady(ms) {
    const deadline = Date.now() + ms;
    const proto = this.usesHttps() ? 'https' : 'http';
    while (!this.stopping && Date.now() < deadline) {
      if (await ping(`${proto}://127.0.0.1:${this.port}${this.readyPath}`)) return;
      await sleep(500);
    }
    if (this.stopping) return;
    throw new Error(`dashboard did not answer on :${this.port} within ${ms}ms; see ${this.logDir}`);
  }

  control() {
    try {
      if (fs.existsSync(path.join(this.runDir, 'stop'))) {
        this.log('stop marker seen');
        this.stop();
        return;
      }
      if (fs.existsSync(path.join(this.runDir, 'restart-scheduler'))) {
        fs.rmSync(path.join(this.runDir, 'restart-scheduler'), { force: true });
        this.log('restart-scheduler marker seen; restarting scheduler children');
        this.stopSchedules();
        const t = setTimeout(() => {
          if (!this.stopping) this.spawnSchedules();
        }, 800);
        if (t.unref) t.unref();
      }
    } catch (e) {
      this.log(`control failed: ${e.message}`);
    }
  }

  releaseFiles() {
    if (!this.owned) return;
    try {
      const pidFile = path.join(this.runDir, 'host.pid');
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      if (pid !== process.pid) return;
    } catch (e) {
      return;
    }
    for (const file of ['host.pid', 'host.json']) fs.rmSync(path.join(this.runDir, file), { force: true });
    this.owned = false;
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.intentional.clear();
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.timeouts.forEach(clearTimeout);
    this.timeouts = [];
    Object.values(this.restartTimers).forEach(clearTimeout);
    this.restartTimers = {};
    this.releaseFiles();
    const kids = Object.values(this.children);
    for (const child of kids) {
      try {
        child.kill('SIGTERM');
      } catch (e) {}
    }
    await sleep(this.shutdownGraceMs);
    for (const child of kids) {
      try {
        child.kill('SIGKILL');
      } catch (e) {}
    }
    // browsers started on demand by the dashboard are detached; ask them to close too
    for (const acc of readAccounts(this.dataDir)) {
      try {
        await fetch(`http://127.0.0.1:${acc.port}/quit`, { method: 'POST', signal: AbortSignal.timeout(1500) });
      } catch (e) {}
    }
    this.children = {};
    this.log('stopped');
  }
}

module.exports = { Host, alive, ping, ROOT };
