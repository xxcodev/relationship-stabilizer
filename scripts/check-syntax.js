/**
 * @file Fast syntax check across all JS source, app, script, and test files using `node --check`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['src', 'app', 'scripts', 'test'];

function collectJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name === 'public' && path.basename(dir) === 'src') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const files = DIRS.flatMap((d) => collectJsFiles(path.join(ROOT, d))).sort();
const failures = [];

for (const file of files) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    failures.push({ file: path.relative(ROOT, file), detail: (res.stderr || res.stdout || '').trim() });
  }
}

if (failures.length) {
  for (const f of failures) {
    console.error(`✖ ${f.file}\n${f.detail}`);
  }
  process.exit(1);
}

console.log(`✔ syntax ok (${files.length} files)`);
