/**
 * @file Periodic maintenance helpers: log rotation, screenshot cleanup, event pruning, and daily backups.
 */
const fs = require('node:fs');
const path = require('node:path');
const env = require('./env');

const DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB
const DEFAULT_LOG_MAX_FILES = 5;
const DEFAULT_SHOTS_RETENTION_DAYS = 30;
const DEFAULT_EVENTS_RETENTION_DAYS = 90;
const DEFAULT_BACKUP_KEEP_COUNT = 7;

const SHOT_EXT_RE = /\.(png|jpe?g|webp)$/i;

function numEnv(name, fallback, min = 0) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function boolEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw));
}

/**
 * Rotate a single log file when it reaches `maxBytes`.
 * When `copyTruncate` is true, copies to `.1` and truncates in-place so child processes
 * holding an open append fd continue writing cleanly from byte 0.
 */
function rotateLogFile(
  filePath,
  {
    maxBytes = numEnv('LOG_MAX_BYTES', DEFAULT_LOG_MAX_BYTES, 1024),
    maxFiles = numEnv('LOG_MAX_FILES', DEFAULT_LOG_MAX_FILES, 1),
    copyTruncate = false,
  } = {}
) {
  if (!filePath || !fs.existsSync(filePath)) return { rotated: false };
  let st;
  try {
    st = fs.statSync(filePath);
  } catch (e) {
    return { rotated: false };
  }
  if (!st.isFile() || st.size < maxBytes) return { rotated: false, bytes: st.size };

  const keep = Math.max(1, Math.round(maxFiles));
  try {
    fs.rmSync(`${filePath}.${keep}`, { force: true });
  } catch (e) {}
  for (let i = keep - 1; i >= 1; i -= 1) {
    const src = `${filePath}.${i}`;
    const dst = `${filePath}.${i + 1}`;
    if (fs.existsSync(src)) {
      try { fs.renameSync(src, dst); } catch (e) {}
    }
  }
  if (copyTruncate) {
    fs.copyFileSync(filePath, `${filePath}.1`);
    fs.truncateSync(filePath, 0);
  } else {
    fs.renameSync(filePath, `${filePath}.1`);
  }
  return { rotated: true, prevBytes: st.size };
}

function rotateLogsInDir(logDir, opts = {}) {
  if (!logDir || !fs.existsSync(logDir)) return { rotated: [] };
  const rotated = [];
  for (const name of fs.readdirSync(logDir)) {
    if (!name.endsWith('.log')) continue;
    const full = path.join(logDir, name);
    try {
      const r = rotateLogFile(full, { copyTruncate: true, ...opts });
      if (r.rotated) rotated.push({ file: name, prevBytes: r.prevBytes });
    } catch (e) {}
  }
  return { rotated };
}

function pruneOldShots(
  shotsDir,
  {
    retentionDays = numEnv('SHOTS_RETENTION_DAYS', DEFAULT_SHOTS_RETENTION_DAYS, 1),
    nowMs = Date.now(),
  } = {}
) {
  if (!shotsDir || !fs.existsSync(shotsDir)) return { removed: 0, kept: 0 };
  const days = Math.max(1, Math.round(Number(retentionDays) || DEFAULT_SHOTS_RETENTION_DAYS));
  const cutoffMs = nowMs - days * 86400000;
  let removed = 0;
  let kept = 0;
  for (const name of fs.readdirSync(shotsDir)) {
    if (!SHOT_EXT_RE.test(name)) continue;
    const full = path.join(shotsDir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      if (st.mtimeMs < cutoffMs) {
        fs.rmSync(full, { force: true });
        removed += 1;
      } else {
        kept += 1;
      }
    } catch (e) {}
  }
  return { removed, kept };
}

function todayStamp(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function hasTodayBackup(backupDir, { now = new Date() } = {}) {
  if (!backupDir || !fs.existsSync(backupDir)) return false;
  const prefix = `app-${todayStamp(now)}`;
  return fs.readdirSync(backupDir).some((name) => name.startsWith(prefix) && /\.(db|json)$/i.test(name));
}

async function runMaintenance({
  dataDir = env.DATA_DIR,
  logDir = path.join(dataDir, 'logs'),
  shotsDir = path.join(dataDir, 'shots'),
  backupDir = path.join(dataDir, 'backups'),
  logMaxBytes = numEnv('LOG_MAX_BYTES', DEFAULT_LOG_MAX_BYTES, 1024),
  logMaxFiles = numEnv('LOG_MAX_FILES', DEFAULT_LOG_MAX_FILES, 1),
  shotsRetentionDays = numEnv('SHOTS_RETENTION_DAYS', DEFAULT_SHOTS_RETENTION_DAYS, 1),
  eventsRetentionDays = numEnv('EVENTS_RETENTION_DAYS', DEFAULT_EVENTS_RETENTION_DAYS, 1),
  autoBackup = boolEnv('AUTO_BACKUP', true),
  now = new Date(),
  runBackupFn = null,
  pruneEventsFn = null,
  onLog = () => {},
} = {}) {
  const report = {
    logsRotated: 0,
    shotsRemoved: 0,
    eventsRemoved: 0,
    backupRan: false,
    errors: [],
  };

  try {
    const r = rotateLogsInDir(logDir, { maxBytes: logMaxBytes, maxFiles: logMaxFiles, copyTruncate: true });
    report.logsRotated = r.rotated.length;
    if (r.rotated.length) onLog(`maintenance: rotated ${r.rotated.length} log file(s)`);
  } catch (e) {
    report.errors.push(`logs: ${e.message}`);
  }

  try {
    const r = pruneOldShots(shotsDir, { retentionDays: shotsRetentionDays, nowMs: now.getTime() });
    report.shotsRemoved = r.removed;
    if (r.removed) onLog(`maintenance: pruned ${r.removed} old screenshot(s)`);
  } catch (e) {
    report.errors.push(`shots: ${e.message}`);
  }

  if (typeof pruneEventsFn === 'function') {
    try {
      const r = await pruneEventsFn(eventsRetentionDays);
      report.eventsRemoved = Number(r && r.removed) || 0;
      if (report.eventsRemoved) onLog(`maintenance: pruned ${report.eventsRemoved} old event(s)`);
    } catch (e) {
      report.errors.push(`events: ${e.message}`);
    }
  }

  if (autoBackup && typeof runBackupFn === 'function' && !hasTodayBackup(backupDir, { now })) {
    try {
      await runBackupFn();
      report.backupRan = true;
      onLog('maintenance: daily backup completed');
    } catch (e) {
      report.errors.push(`backup: ${e.message}`);
    }
  }

  return report;
}

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'prune-events') {
    const days = Number(process.argv[3] || process.env.EVENTS_RETENTION_DAYS || DEFAULT_EVENTS_RETENTION_DAYS);
    const db = require('./db');
    const repos = require('./repos');
    try {
      const res = repos.pruneOldEvents(days);
      console.log(JSON.stringify(res));
    } finally {
      db.close();
    }
  }
}

module.exports = {
  DEFAULT_LOG_MAX_BYTES,
  DEFAULT_LOG_MAX_FILES,
  DEFAULT_SHOTS_RETENTION_DAYS,
  DEFAULT_EVENTS_RETENTION_DAYS,
  DEFAULT_BACKUP_KEEP_COUNT,
  rotateLogFile,
  rotateLogsInDir,
  pruneOldShots,
  hasTodayBackup,
  runMaintenance,
};
