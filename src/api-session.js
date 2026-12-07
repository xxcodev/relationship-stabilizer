/**
 * @file Persistent session bundle for the pure-HTTP send path: cookies + captured templates.
 *
 * Sessions are stored in the configured database (`api_sessions`, keyed by Douyin UID when known,
 * falling back to account label) so Docker/NAS updates and multi-host migrations keep login state
 * without relying on container-local files. A 0600 local cache under DATA_DIR/api-sessions/ is
 * also maintained for offline fallback and legacy compatibility.
 *
 * Set SESSION_ENCRYPTION_KEY to encrypt database payloads with AES-256-GCM.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const env = require('./env');

// legacy single-account file (still accepted as a fallback)
const FILE = path.join(env.DATA_DIR, 'api-session.json');
const SESSION_DIR = path.join(env.DATA_DIR, 'api-sessions');
const DEFAULT_MAX_AGE_HOURS = Number(process.env.API_SESSION_MAX_HOURS || 12);
const BOUND_UID_KEY = 'dockerLoginUid';
const ENC_ALGO = 'aes-256-gcm';

const looksLikePath = (value) => typeof value === 'string' && (value.includes('/') || value.includes('\\') || value.endsWith('.json'));

function getRepos() {
  return require('./repos');
}

function normalizeUid(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  const uid = String(value ?? '').trim();
  return /^\d{1,32}$/.test(uid) ? uid : '';
}

function extractUid(session) {
  if (!session || typeof session !== 'object') return '';
  return normalizeUid(session.douyinUid) || normalizeUid(session.dockerLoginUid) || normalizeUid(session.uid);
}

function boundUidForLabel(label) {
  const clean = String(label || '').trim();
  if (!clean) return '';
  try {
    const repos = getRepos();
    const acc = repos.getAccount(clean);
    if (!acc || !repos.hasAccountSetting(acc.id, BOUND_UID_KEY)) return '';
    return normalizeUid(repos.getAccountSetting(acc.id, BOUND_UID_KEY, ''));
  } catch (e) {
    return '';
  }
}

function encryptionKey() {
  const raw = String(process.env.SESSION_ENCRYPTION_KEY || '').trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

function encryptPayload(plainJson) {
  const key = encryptionKey();
  if (!key) return plainJson;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ENC_ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    __enc: ENC_ALGO,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  });
}

function decryptPayload(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.__enc !== ENC_ALGO) return parsed;
  const key = encryptionKey();
  if (!key) return null;
  try {
    const iv = Buffer.from(String(parsed.iv || ''), 'base64');
    const tag = Buffer.from(String(parsed.tag || ''), 'base64');
    const data = Buffer.from(String(parsed.data || ''), 'base64');
    const decipher = crypto.createDecipheriv(ENC_ALGO, key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch (e) {
    return null;
  }
}

function stripInternal(session) {
  const data = { ...session };
  delete data._file;
  delete data._source;
  delete data._sessionKey;
  return data;
}

function sessionTimeMs(session) {
  const ts = session && session.createdAt ? Date.parse(session.createdAt) : NaN;
  return Number.isFinite(ts) ? ts : 0;
}

function sessionKeyFor({ uid = '', label = '' } = {}) {
  const cleanUid = normalizeUid(uid);
  if (cleanUid) return `uid:${cleanUid}`;
  const cleanLabel = String(label || '').trim();
  return cleanLabel ? `label:${cleanLabel}` : '';
}

function readFromDb({ uid = '', label = '' } = {}) {
  try {
    const cleanLabel = String(label || '').trim();
    const resolvedUid = normalizeUid(uid) || (cleanLabel ? boundUidForLabel(cleanLabel) : '');
    if (!resolvedUid && !cleanLabel) return null;
    const row = getRepos().getApiSession({ douyinUid: resolvedUid, accountLabel: cleanLabel });
    if (!row || !row.payload_json) return null;
    const session = decryptPayload(row.payload_json);
    if (!session) return null;
    if (row.douyin_uid && !extractUid(session)) session.douyinUid = row.douyin_uid;
    session._source = 'db';
    session._sessionKey = row.session_key;
    if (cleanLabel) session._file = pathFor(cleanLabel);
    return session;
  } catch (e) {
    return null;
  }
}

function writeToDb(session, { uid = '', label = '' } = {}) {
  const cleanLabel = String(label || (session && session.account) || '').trim();
  const resolvedUid = normalizeUid(uid) || extractUid(session) || (cleanLabel ? boundUidForLabel(cleanLabel) : '');
  const sessionKey = sessionKeyFor({ uid: resolvedUid, label: cleanLabel });
  if (!sessionKey) return false;
  const clean = stripInternal(session);
  if (resolvedUid) clean.douyinUid = resolvedUid;
  const payloadJson = encryptPayload(JSON.stringify(clean));
  getRepos().upsertApiSession({
    sessionKey,
    douyinUid: resolvedUid,
    accountLabel: cleanLabel,
    accountName: String(clean.accountName || ''),
    payloadJson,
    createdAt: String(clean.createdAt || ''),
  });
  return true;
}

function safeName(label) {
  const raw = String(label || 'account');
  const slug = raw.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'account';
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8);
  return `${slug}-${hash}.json`;
}

function pathFor(label) {
  return path.join(SESSION_DIR, safeName(label));
}

function resolveFile(target) {
  if (!target) return FILE;
  return looksLikePath(target) ? path.resolve(target) : pathFor(target);
}

function read(file) {
  try {
    const session = JSON.parse(fs.readFileSync(file, 'utf8'));
    session._file = file;
    session._source = 'file';
    return session;
  } catch (e) {
    return null;
  }
}

function readFileForLabel(label) {
  const file = pathFor(label);
  const session = read(file);
  if (session) return session;
  // migrate the old single session file for this account
  const legacy = read(FILE);
  if (legacy && (!legacy.account || legacy.account === String(label))) {
    try {
      writeSession(file, legacy, false);
      return { ...legacy, _file: file, _source: 'file' };
    } catch (e) {
      if (e.code === 'EEXIST') return read(file);
    }
  }
  return null;
}

/** Load a session by account label (DB-first with local fallback) or explicit file path (legacy). */
function load(target) {
  if (!target) return read(FILE);
  if (looksLikePath(target)) return read(path.resolve(target));
  const label = String(target).trim();
  const dbSession = readFromDb({ label });
  const fileSession = readFileForLabel(label);
  if (dbSession && fileSession) {
    if (sessionTimeMs(fileSession) > sessionTimeMs(dbSession)) {
      try { writeToDb(fileSession, { label }); } catch (e) {}
      return fileSession;
    }
    return dbSession;
  }
  if (dbSession) return dbSession;
  if (fileSession) {
    // One-time migration: push existing local session into DB so future updates/hosts see it.
    try { writeToDb(fileSession, { label }); } catch (e) {}
    return fileSession;
  }
  return null;
}

/** Load a session directly by Douyin UID from the database. */
function loadByUid(uid) {
  const cleanUid = normalizeUid(uid);
  if (!cleanUid) return null;
  return readFromDb({ uid: cleanUid });
}

function writeSession(file, session, replace = true) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const data = stripInternal(session);
  const temp = path.join(dir, `.session-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx', flush: true });
    if (replace) fs.renameSync(temp, file);
    else fs.linkSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return file;
}

function save(session, target, opts = {}) {
  if (target && looksLikePath(target)) {
    return writeSession(path.resolve(target), session);
  }
  const label = String(target || (session && session.account) || '').trim();
  const uid = normalizeUid(opts.uid) || extractUid(session) || (label ? boundUidForLabel(label) : '');
  const payload = stripInternal(session);
  if (uid) payload.douyinUid = uid;
  if (label || uid) {
    writeToDb(payload, { uid, label });
  }
  const file = resolveFile(label);
  try {
    return writeSession(file, payload);
  } catch (e) {
    // If local storage is read-only/unavailable while DB succeeded, keep going.
    if (label || uid) return file;
    throw e;
  }
}

function saveByUid(session, uid) {
  const cleanUid = normalizeUid(uid) || extractUid(session);
  if (!cleanUid) throw new Error('valid Douyin UID required');
  return save(session, session && session.account, { uid: cleanUid });
}

function clear(target) {
  const resolved = target || FILE || (arguments[1] && arguments[1]);
  if (resolved && !looksLikePath(resolved)) {
    clearAccount(resolved);
    return;
  }
  try { fs.rmSync(resolveFile(resolved), { force: true }); } catch (e) {}
}

function clearAccount(label, opts = {}) {
  const cleanLabel = String(label || '').trim();
  try { fs.rmSync(pathFor(cleanLabel), { force: true }); } catch (e) {}
  try {
    const uid = normalizeUid(opts.uid) || boundUidForLabel(cleanLabel);
    if (uid || cleanLabel) {
      getRepos().deleteApiSession({ douyinUid: uid, accountLabel: cleanLabel });
    }
  } catch (e) {}
}

function clearByUid(uid) {
  const cleanUid = normalizeUid(uid);
  if (!cleanUid) return;
  try { getRepos().deleteApiSession({ douyinUid: cleanUid }); } catch (e) {}
}

function clearLegacy() {
  try { fs.rmSync(FILE, { force: true }); } catch (e) {}
}

function ageHours(session) {
  const created = session && session.createdAt ? Date.parse(session.createdAt) : NaN;
  if (!Number.isFinite(created)) return null;
  return Math.round(((Date.now() - created) / 3600000) * 10) / 10;
}

/** Whether the session can send to a friend: its default friend, or one captured at export. */
function canSendTo(session, friend) {
  if (!session) return false;
  if (!friend) return false;
  if (session.friend && friend === session.friend) return true;
  const hasCreate = !!(session.createTemplate && session.createTemplate.bodyB64)
    || !!(extractUid(session) && session.template && session.template.bodyB64 && Array.isArray(session.cookies) && session.cookies.length);
  if (!hasCreate) return false;
  return Array.isArray(session.friends) && session.friends.some((f) => f.name === friend);
}

/** UID-first capability check; the captured friend name may be stale after a rename. */
function canSendToUid(session, userid) {
  if (!session) return false;
  const uid = String(userid || '').trim();
  if (!uid) return false;
  const list = Array.isArray(session.friends) ? session.friends : [];
  return list.some((f) => String((f && (f.userid || f.uid)) || '').trim() === uid);
}

/**
 * @returns {{valid:boolean, reason?:string, ageHours:number|null}}
 * Pass friend only to require that specific recipient; omit it for a general session check.
 */
function status(session, friend, { maxAgeHours = DEFAULT_MAX_AGE_HOURS } = {}) {
  if (!session) return { valid: false, reason: 'no session', ageHours: null };
  const age = ageHours(session);
  if (!session.template || !session.template.bodyB64) return { valid: false, reason: 'template missing', ageHours: age };
  if (!Array.isArray(session.cookies) || !session.cookies.length) return { valid: false, reason: 'cookies missing', ageHours: age };
  if (friend && !canSendTo(session, friend)) {
    return { valid: false, reason: `好友「${friend}」不在会话好友列表里`, ageHours: age };
  }
  if (age !== null && age > maxAgeHours) return { valid: false, reason: `session is ${age}h old (max ${maxAgeHours}h)`, ageHours: age };
  return { valid: true, ageHours: age };
}

module.exports = {
  FILE,
  SESSION_DIR,
  pathFor,
  normalizeUid,
  extractUid,
  encryptPayload,
  decryptPayload,
  load,
  loadByUid,
  save,
  saveByUid,
  clear,
  clearAccount,
  clearByUid,
  clearLegacy,
  status,
  canSendTo,
  canSendToUid,
  ageHours,
  DEFAULT_MAX_AGE_HOURS,
};
