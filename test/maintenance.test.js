// Unit tests for log rotation, screenshot cleanup, event pruning, and backup retention.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-maint-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'app.db');

const db = require('../src/db');
const repos = require('../src/repos');
const backup = require('../src/backup');
const maintenance = require('../src/maintenance');

test.after(() => {
  try { db.close(); } catch (e) {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('rotateLogFile supports rename and copyTruncate modes and enforces maxFiles', () => {
  const dir = path.join(tmp, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, 'dashboard.log');

  fs.writeFileSync(logFile, 'short\n');
  assert.equal(maintenance.rotateLogFile(logFile, { maxBytes: 100, maxFiles: 2 }).rotated, false);

  fs.writeFileSync(logFile, 'A'.repeat(200));
  const r1 = maintenance.rotateLogFile(logFile, { maxBytes: 100, maxFiles: 2, copyTruncate: true });
  assert.equal(r1.rotated, true);
  assert.equal(fs.statSync(logFile).size, 0);
  assert.equal(fs.readFileSync(logFile + '.1', 'utf8'), 'A'.repeat(200));

  fs.writeFileSync(logFile, 'B'.repeat(200));
  maintenance.rotateLogFile(logFile, { maxBytes: 100, maxFiles: 2, copyTruncate: false });
  assert.equal(fs.existsSync(logFile), false);
  assert.equal(fs.readFileSync(logFile + '.1', 'utf8'), 'B'.repeat(200));
  assert.equal(fs.readFileSync(logFile + '.2', 'utf8'), 'A'.repeat(200));

  fs.writeFileSync(logFile, 'C'.repeat(200));
  maintenance.rotateLogFile(logFile, { maxBytes: 100, maxFiles: 2, copyTruncate: false });
  assert.equal(fs.readFileSync(logFile + '.1', 'utf8'), 'C'.repeat(200));
  assert.equal(fs.readFileSync(logFile + '.2', 'utf8'), 'B'.repeat(200));
  assert.equal(fs.existsSync(logFile + '.3'), false);
});

test('pruneOldShots deletes expired screenshots and keeps recent/non-image files', () => {
  const shotsDir = path.join(tmp, 'shots');
  fs.mkdirSync(shotsDir, { recursive: true });
  const nowMs = Date.parse('2026-12-01T00:00:00Z');
  const oldPng = path.join(shotsDir, 'old.png');
  const recentPng = path.join(shotsDir, 'recent.png');
  const noteTxt = path.join(shotsDir, 'keep.txt');
  fs.writeFileSync(oldPng, 'old');
  fs.writeFileSync(recentPng, 'new');
  fs.writeFileSync(noteTxt, 'note');

  const oldDate = new Date(nowMs - 45 * 86400000);
  const recentDate = new Date(nowMs - 5 * 86400000);
  fs.utimesSync(oldPng, oldDate, oldDate);
  fs.utimesSync(recentPng, recentDate, recentDate);
  fs.utimesSync(noteTxt, oldDate, oldDate);

  const res = maintenance.pruneOldShots(shotsDir, { retentionDays: 30, nowMs });
  assert.deepEqual(res, { removed: 1, kept: 1 });
  assert.equal(fs.existsSync(oldPng), false);
  assert.equal(fs.existsSync(recentPng), true);
  assert.equal(fs.existsSync(noteTxt), true);
});

test('repos.pruneOldEvents removes only events older than retention window', () => {
  db.open();
  const nowMs = Date.parse('2026-12-01T00:00:00Z');
  repos.logEvent('old-ev', { n: 1 }, new Date(nowMs - 120 * 86400000).toISOString());
  repos.logEvent('new-ev', { n: 2 }, new Date(nowMs - 10 * 86400000).toISOString());

  const pruned = repos.pruneOldEvents(90, nowMs);
  assert.equal(pruned.removed, 1);
  const remaining = repos.listEvents(10).map((e) => e.event);
  assert.deepEqual(remaining, ['new-ev']);
});

test('backup.runBackup includes pool_hierarchy and prunes snapshots beyond keepCount', () => {
  assert.ok(backup.BACKUP_TABLES.includes('pool_hierarchy'));
  const backupDir = path.join(tmp, 'backups');
  const s1 = backup.runBackup({ backupDir, keepCount: 2, closeDb: false, now: new Date('2026-11-28T01:00:00Z') });
  const s2 = backup.runBackup({ backupDir, keepCount: 2, closeDb: false, now: new Date('2026-11-29T01:00:00Z') });
  const s3 = backup.runBackup({ backupDir, keepCount: 2, closeDb: false, now: new Date('2026-11-30T01:00:00Z') });
  assert.ok(fs.existsSync(s3.backup));
  assert.equal(s3.pruned, 1);
  const files = fs.readdirSync(backupDir).filter((f) => f.endsWith('.db')).sort();
  assert.equal(files.length, 2);
  assert.equal(fs.existsSync(s1.backup), false);
  assert.equal(fs.existsSync(s2.backup), true);
});

test('runMaintenance orchestrates rotation, cleanup, and once-per-day backup', async () => {
  const dir = path.join(tmp, 'maint-run');
  const logDir = path.join(dir, 'logs');
  const shotsDir = path.join(dir, 'shots');
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  fs.writeFileSync(path.join(logDir, 'schedule.log'), 'X'.repeat(2048));
  let backupCalls = 0;
  let pruneCalls = 0;
  const now = new Date('2026-12-01T10:00:00Z');

  const r1 = await maintenance.runMaintenance({
    dataDir: dir,
    logDir,
    shotsDir,
    backupDir,
    logMaxBytes: 1024,
    now,
    pruneEventsFn: async () => { pruneCalls += 1; return { removed: 3 }; },
    runBackupFn: async () => {
      backupCalls += 1;
      fs.writeFileSync(path.join(backupDir, 'app-2026-12-01T10-00-00.db'), 'ok');
    },
  });
  assert.equal(r1.logsRotated, 1);
  assert.equal(r1.eventsRemoved, 3);
  assert.equal(r1.backupRan, true);
  assert.equal(backupCalls, 1);
  assert.equal(pruneCalls, 1);

  // Second run on the same day must skip the backup.
  const r2 = await maintenance.runMaintenance({
    dataDir: dir,
    logDir,
    shotsDir,
    backupDir,
    logMaxBytes: 1024,
    now,
    pruneEventsFn: async () => ({ removed: 0 }),
    runBackupFn: async () => { backupCalls += 1; },
  });
  assert.equal(r2.backupRan, false);
  assert.equal(backupCalls, 1);
});
