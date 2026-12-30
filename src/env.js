/**
 * @file Environment and path resolution: reads .env, exposes DATA_DIR / DB_FILE / dashboard / browser settings.
 */
// Environment + path resolution. No external deps: reads .env if present.
const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const key = m[1];
    let val = m[2].replace(/^["']|["']$/g, '');
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

// Test workers configure isolated credentials and databases instead of inheriting local .env values.
if (!process.env.NODE_TEST_CONTEXT) loadDotEnv();

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const bool = (v, d) => (v === undefined ? d : /^(1|true|yes|on)$/i.test(String(v)));

const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const RUN_DIR = path.resolve(process.env.DF_RUN_DIR || path.join(DATA_DIR, 'run'));

function schedulerLockFile(label) {
  const account = String(label || 'default');
  const safe = process.env.DF_DOCKER === '1'
    ? crypto.createHash('sha256').update(account).digest('hex').slice(0, 24)
    : account.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'default';
  return path.join(RUN_DIR, `schedule-${safe}.lock`);
}

// A bundled Chromium build must not open the system Chrome profile (cookies are bound to the
// "Chrome Safe Storage" keychain item), so it gets its own persistent directory.
function browserProfileDir(base) {
  return module.exports.browser.channel === 'chromium' ? `${base}-chromium` : base;
}

function resolveDashboardTls(envObj = process.env, rootDir = ROOT) {
  const certPath = String(envObj.DASH_TLS_CERT || '').trim();
  const keyPath = String(envObj.DASH_TLS_KEY || '').trim();
  if (!certPath && !keyPath) return null;
  if (!certPath || !keyPath) {
    throw new Error('HTTPS requires both DASH_TLS_CERT and DASH_TLS_KEY');
  }
  const readPem = (label, rawPath) => {
    const resolved = path.resolve(rootDir, rawPath);
    try {
      return fs.readFileSync(resolved);
    } catch (e) {
      throw new Error(`Failed to read ${label} (${resolved}): ${e.message}`);
    }
  };
  const tls = {
    cert: readPem('DASH_TLS_CERT', certPath),
    key: readPem('DASH_TLS_KEY', keyPath),
  };
  const caPath = String(envObj.DASH_TLS_CA || '').trim();
  if (caPath) tls.ca = readPem('DASH_TLS_CA', caPath);
  const passphrase = envObj.DASH_TLS_PASSPHRASE;
  if (passphrase !== undefined && String(passphrase) !== '') tls.passphrase = String(passphrase);
  return tls;
}

module.exports = {
  ROOT,
  DATA_DIR,
  RUN_DIR,
  schedulerLockFile,
  browserProfileDir,
  resolveDashboardTls,
  DB_FILE: path.resolve(ROOT, process.env.DB_FILE || path.join(DATA_DIR, 'app.db')),

  dashboard: {
    host: process.env.DASH_HOST || '127.0.0.1',
    port: num(process.env.DASH_PORT, 9400),
    tlsCert: process.env.DASH_TLS_CERT || '',
    tlsKey: process.env.DASH_TLS_KEY || '',
    tlsCa: process.env.DASH_TLS_CA || '',
    tlsPassphrase: process.env.DASH_TLS_PASSPHRASE || '',
  },

  browser: {
    // 'chrome' = the installed Google Chrome, 'chromium' = Playwright's bundled build
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    executablePath: process.env.BROWSER_EXECUTABLE || null,
    headless: bool(process.env.BROWSER_HEADLESS, false),
    locale: process.env.BROWSER_LOCALE || 'zh-CN',
    viewportWidth: num(process.env.BROWSER_WIDTH, 1280),
    viewportHeight: num(process.env.BROWSER_HEIGHT, 900),
    // keep the automation window off-screen by default (see docs: "隐藏窗口模式")
    windowPosition: process.env.BROWSER_POS || '-20000,-20000',
    visiblePosition: process.env.BROWSER_VISIBLE_POS || '80,80',
  },

  // daemon control is platform specific; core code only shells out when configured
  platform: process.platform,
};
