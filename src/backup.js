/**
 * @file Database snapshot: SQLite uses VACUUM INTO; external backends export a logical JSON file.
 * Supports both CLI execution (`node src/backup.js [target]`) and programmatic calls (`runBackup`).
 */
const fs = require('fs');
const path = require('path');
const env = require('./env');
const db = require('./db');

const BACKUP_TABLES = [
  'accounts',
  'settings',
  'pools',
  'pool_hierarchy',
  'bands',
  'plans',
  'sends',
  'events',
  'friends',
  'account_settings',
  'account_pools',
];

const BACKUP_FILE_RE = /^app-\d{4}-\d{2}-\d{2}.*\.(db|json)$/i;

function pruneBackups(backupDir, { keepCount = 7 } = {}) {
  const keep = Math.max(1, Math.round(Number(keepCount) || 7));
  if (!backupDir || !fs.existsSync(backupDir)) return { removed: 0, kept: 0 };
  const entries = fs.readdirSync(backupDir)
    .filter((name) => BACKUP_FILE_RE.test(name))
    .map((name) => {
      const full = path.join(backupDir, name);
      try {
        const st = fs.statSync(full);
        return st.isFile() ? { name, full, mtimeMs: st.mtimeMs } : null;
      } catch (e) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));

  let removed = 0;
  for (const item of entries.slice(keep)) {
    try {
      fs.rmSync(item.full, { force: true });
      removed += 1;
    } catch (e) {}
  }
  return { removed, kept: Math.min(entries.length, keep) };
}

function runBackup({
  targetPath = null,
  backupDir = path.join(env.DATA_DIR, 'backups'),
  keepCount = Number(process.env.BACKUP_KEEP_COUNT || 7),
  closeDb = true,
  now = new Date(),
} = {}) {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const customTarget = Boolean(targetPath);
  const requested = customTarget
    ? path.resolve(targetPath)
    : path.join(backupDir, `app-${stamp}.db`);

  fs.mkdirSync(path.dirname(requested), { recursive: true });
  const conn = db.open();
  let summary;

  try {
    if (conn.isExternal) {
      const target = /\.json$/i.test(requested) ? requested : requested.replace(/\.[^.]+$/, '') + '.json';
      const data = { exportedAt: now.toISOString(), driver: conn.dialect, tables: {} };
      for (const table of BACKUP_TABLES) data.tables[table] = conn.prepare(`SELECT * FROM ${table}`).all();
      fs.writeFileSync(target, JSON.stringify(data, null, 2), { mode: 0o600 });
      summary = {
        backup: target,
        driver: conn.dialect,
        tables: BACKUP_TABLES.length,
        sends: data.tables.sends.length,
      };
    } else {
      const target = requested;
      conn.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      const { DatabaseSync } = require('node:sqlite');
      const check = new DatabaseSync(target);
      try {
        const tables = check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length;
        const sends = check.prepare('SELECT COUNT(*) c FROM sends').get().c;
        const size = fs.statSync(target).size;
        summary = { backup: target, driver: 'sqlite', bytes: size, tables, sends };
      } finally {
        check.close();
      }
    }
  } finally {
    if (closeDb) db.close();
  }

  if (!customTarget && keepCount > 0) {
    summary.pruned = pruneBackups(backupDir, { keepCount }).removed;
  }
  return summary;
}

if (require.main === module) {
  const out = runBackup({ targetPath: process.argv[2] || null });
  console.log(JSON.stringify(out, null, 2));
}

module.exports = { BACKUP_TABLES, BACKUP_FILE_RE, pruneBackups, runBackup };
