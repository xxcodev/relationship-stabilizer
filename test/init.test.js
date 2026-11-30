// `npm run init` seeds a fresh database with the default account, but it must not resurrect an
// account after the user deliberately deleted every account: a restart keeps the empty panel.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dyf-init-'));
const ROOT = path.join(__dirname, '..');
process.env.DATA_DIR = dir;
process.env.DB_FILE = path.join(dir, 'app.db');

const runInit = () => execFileSync(process.execPath, [path.join(ROOT, 'src', 'index.js'), 'init'], {
  env: { ...process.env, DATA_DIR: dir, DB_FILE: process.env.DB_FILE },
  encoding: 'utf8',
});

test.after(() => {
  try { require('../src/db').close(); } catch (e) {}
  fs.rmSync(dir, { recursive: true, force: true });
});

test('init seeds a fresh database with the default account', () => {
  const out = runInit();
  assert.match(out, /account: A/);
  const repos = require('../src/repos');
  assert.equal(repos.listAccounts().map((a) => a.label).join(','), 'A');
});

test('init does not recreate an account after every account was deleted', () => {
  const repos = require('../src/repos');
  const db = require('../src/db');
  for (const acc of repos.listAccounts()) {
    assert.equal(repos.deleteAccount(acc.label).deleted, true);
  }
  assert.equal(repos.listAccounts().length, 0);
  db.close();

  const out = runInit();
  assert.match(out, /no accounts yet/);
  assert.equal(repos.listAccounts().length, 0);
  assert.ok(repos.listPools().length > 0, 'pools stay seeded');
});
