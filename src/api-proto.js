/**
 * @file Protobuf helpers for the pure-HTTP send path (imapi /v1/message/send).
 *
 * The envelope is taken from one real captured request and reused as a template. Editing is
 * byte-preserving for untouched fields: conversation_short_id is an int64 that exceeds JS number
 * precision, and decoding it into a Number (then re-encoding) corrupts the last digits.
 */
const POC_ERR = 'template';

function encodeVarint(value) {
  const out = [];
  let n = Number(value);
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n & 0x7f);
  return Buffer.from(out);
}
function encodeVarintBig(value) {
  let n = typeof value === 'bigint' ? value : BigInt(value);
  const out = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return Buffer.from(out);
}
const tag = (field) => encodeVarint(field * 8 + 2);
function varintField(field, value) {
  return Buffer.concat([encodeVarint(field * 8), encodeVarintBig(value)]);
}
function lenField(field, buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return Buffer.concat([tag(field), encodeVarint(bytes.length), bytes]);
}
function readVarintIndex(buf, i) {
  let result = 0;
  let shift = 0;
  for (;;) {
    const byte = buf[i++];
    result += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(byte & 0x80)) return [result, i];
  }
}

/**
 * Skip a (possibly nested) protobuf group: wire type 3 opens the group, type 4 closes it.
 * Returns the index right after the matching end-group tag (or buf.length when unterminated).
 */
function skipGroup(buf, startIndex) {
  let i = startIndex;
  let depth = 1;
  while (i < buf.length) {
    let key;
    [key, i] = readVarintIndex(buf, i);
    const wire = key & 7;
    if (wire === 0) {
      [, i] = readVarintIndex(buf, i);
    } else if (wire === 1) {
      i += 8;
    } else if (wire === 2) {
      let len;
      [len, i] = readVarintIndex(buf, i);
      i += len;
    } else if (wire === 3) {
      depth += 1;
    } else if (wire === 4) {
      depth -= 1;
      if (depth <= 0) return i;
    } else if (wire === 5) {
      i += 4;
    } else {
      return buf.length;
    }
    if (i > buf.length) return buf.length;
  }
  return buf.length;
}

/**
 * Parse a protobuf buffer into raw fields.
 *
 * `lenient` is meant for *reading responses*: unknown wire types must not abort the whole
 * parse, because the platform occasionally adds/returns fields the sender does not model
 * (notably fixed64/fixed32/group encodings). Template editing stays strict by default so a
 * corrupt captured template is still reported instead of being silently rewritten.
 */
function parseRaw(buf, options = {}) {
  const lenient = !!options.lenient;
  const fields = [];
  let i = 0;
  while (i < buf.length) {
    const keyStart = i;
    let key;
    [key, i] = readVarintIndex(buf, i);
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) {
      const valueStart = i;
      let value;
      [value, i] = readVarintIndex(buf, i);
      fields.push({ f: field, w: 0, keyRaw: buf.subarray(keyStart, valueStart), rawVarint: buf.subarray(valueStart, i) });
    } else if (wire === 2) {
      let len;
      [len, i] = readVarintIndex(buf, i);
      const valueStart = i;
      fields.push({ f: field, w: 2, v: buf.subarray(valueStart, valueStart + len) });
      i += len;
    } else if (wire === 1) {
      if (!lenient) throw new Error(`${POC_ERR}: unsupported wire type ${wire}`);
      i += 8;
    } else if (wire === 5) {
      if (!lenient) throw new Error(`${POC_ERR}: unsupported wire type ${wire}`);
      i += 4;
    } else if (wire === 3) {
      if (!lenient) throw new Error(`${POC_ERR}: unsupported wire type ${wire}`);
      i = skipGroup(buf, i);
    } else if (wire === 4) {
      if (!lenient) throw new Error(`${POC_ERR}: unsupported wire type ${wire}`);
      break;
    } else {
      if (!lenient) throw new Error(`${POC_ERR}: unsupported wire type ${wire}`);
      break;
    }
    if (i > buf.length) break;
  }
  return fields;
}

function encodeRaw(fields) {
  const parts = [];
  for (const item of fields) {
    if (item.replace !== undefined) parts.push(tag(item.f), encodeVarint(item.replace.length), item.replace);
    else if (item.w === 0) parts.push(item.keyRaw, item.rawVarintReplace !== undefined ? item.rawVarintReplace : item.rawVarint);
    else parts.push(tag(item.f), encodeVarint(item.v.length), item.v);
  }
  return Buffer.concat(parts);
}

const findRaw = (fields, f) => fields.find((x) => x.f === f && x.w === 2);
function varintBig(parts) {
  let result = 0n;
  let shift = 0n;
  for (const byte of parts) {
    result += BigInt(byte & 0x7f) << shift;
    shift += 7n;
  }
  return result.toString();
}

function contentJson(template) {
  const top = parseRaw(Buffer.from(template, 'base64'));
  const body = findRaw(top, 8);
  if (!body) throw new Error(`${POC_ERR}: missing send_message_body`);
  const content = findRaw(parseRaw(body.v), 100);
  if (!content) throw new Error(`${POC_ERR}: missing send_message_content`);
  const field = findRaw(parseRaw(content.v), 4);
  if (!field) throw new Error(`${POC_ERR}: missing content json`);
  return field.v.toString('utf8');
}

function buildSendBody(templateB64, { content, clientMessageId, stime, conversationId, conversationShortId, messageType } = {}) {
  const top = parseRaw(Buffer.from(templateB64, 'base64'));
  const bodyField = findRaw(top, 8);
  if (!bodyField) throw new Error(`${POC_ERR}: missing send_message_body`);
  const body = parseRaw(bodyField.v);
  const contentField = findRaw(body, 100);
  if (!contentField) throw new Error(`${POC_ERR}: missing send_message_content`);
  const message = parseRaw(contentField.v);
  for (const item of message) {
    if (item.f === 1 && item.w === 2 && conversationId) item.replace = Buffer.from(String(conversationId));
    if (item.f === 3 && item.w === 0 && conversationShortId !== undefined && conversationShortId !== null) {
      item.rawVarintReplace = encodeVarintBig(conversationShortId);
    }
    if (item.f === 4 && item.w === 2) item.replace = Buffer.from(content);
    // The captured template is a video message (type 8). Text must change the OUTER
    // protobuf message type too, otherwise the client renders the text JSON as a
    // coverless video. Legacy text bubbles use type 7 + content.aweType=700.
    if (item.f === 6 && item.w === 0 && messageType !== undefined && messageType !== null) {
      item.rawVarintReplace = encodeVarint(messageType);
    }
    if (item.f === 8 && item.w === 2) item.replace = Buffer.from(clientMessageId);
    if (item.f === 5 && item.w === 2) {
      const kv = parseRaw(item.v);
      const keyField = findRaw(kv, 1);
      const key = keyField ? keyField.v.toString('utf8') : '';
      if (key === 's:client_message_id') findRaw(kv, 2).replace = Buffer.from(clientMessageId);
      if (key === 's:stime') findRaw(kv, 2).replace = Buffer.from(stime);
      item.replace = encodeRaw(kv);
    }
  }
  if (messageType !== undefined && messageType !== null && !message.some((f) => f.f === 6 && f.w === 0)) {
    // Some captured templates omit the optional type field; add it as a varint.
    message.push({ f: 6, w: 0, keyRaw: encodeVarint(6 * 8), rawVarintReplace: encodeVarint(messageType) });
  }
  contentField.replace = encodeRaw(message);
  bodyField.replace = encodeRaw(body);
  return encodeRaw(top);
}

/** Parse the protobuf response: envelope status + nested message status JSON. */
function parseSendResponse(buf) {
  const out = { envelopeStatus: '', statusCode: null, statusMessage: '', serverMessageId: null, clientMessageId: null };
  const lenient = { lenient: true };
  const top = parseRaw(buf, lenient);
  const envelope = findRaw(top, 4);
  if (envelope) out.envelopeStatus = envelope.v.toString('utf8');
  const messageData = findRaw(top, 6);
  if (!messageData) return out;
  const inner = findRaw(parseRaw(messageData.v, lenient), 100);
  if (!inner) return out;
  const message = parseRaw(inner.v, lenient);
  const idField = message.find((x) => x.f === 1 && x.w === 0);
  if (idField) out.serverMessageId = varintBig(idField.rawVarint);
  const clientField = findRaw(message, 4);
  if (clientField) out.clientMessageId = clientField.v.toString('utf8');
  const statusJson = findRaw(message, 6);
  if (statusJson) {
    try {
      const parsed = JSON.parse(statusJson.v.toString('utf8'));
      out.statusCode = parsed.status_code;
      const msg = parsed.status_msg;
      out.statusMessage =
        (msg && msg.msg_content && msg.msg_content.tips) || parsed.tips || (typeof msg === 'string' ? msg : '') || '';
    } catch (e) {}
  }
  return out;
}

/** Pull the most useful human-readable message out of an unexpected JSON response. */
function pickJsonTip(source, depth = 0) {
  if (!source || typeof source !== 'object' || depth > 3) return '';
  for (const name of ['status_msg', 'statusMessage', 'message', 'msg', 'tips', 'error', 'errmsg', 'err_msg']) {
    const value = source[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value && typeof value === 'object') {
      const nested =
        (value.msg_content && value.msg_content.tips) ||
        value.tips ||
        value.msg ||
        value.message ||
        '';
      if (typeof nested === 'string' && nested.trim()) return nested.trim();
    }
  }
  for (const name of ['data', 'extra', 'error', 'result']) {
    const tip = pickJsonTip(source[name], depth + 1);
    if (tip) return tip;
  }
  return '';
}

/**
 * Describe a response body that could not be parsed as the expected protobuf envelope.
 * The platform answers plain-HTTP replays with non-protobuf bodies (JSON risk/verify payloads,
 * HTML verification pages, empty bodies) far more often than the protobuf success/rejection
 * shape; turning those into an actionable message beats surfacing a wire-type decode error.
 */
function describeSendResponse(buf, { status, contentType } = {}) {
  const http = status === undefined || status === null ? 'HTTP ?' : `HTTP ${status}`;
  const ct = String(contentType || '').toLowerCase();
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || '');
  if (!bytes.length) return { kind: 'empty', statusCode: null, message: `抖音接口返回空响应（${http}）` };
  const head = bytes.subarray(0, 2048).toString('utf8');
  if (ct.includes('json') || /^\s*[{[]/.test(head)) {
    let parsed = null;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch (e) {}
    if (parsed && typeof parsed === 'object') {
      const tip = pickJsonTip(parsed).slice(0, 200);
      const rawCode = parsed.status_code !== undefined ? parsed.status_code : parsed.code;
      const statusCode = rawCode === undefined ? null : rawCode;
      return {
        kind: 'json',
        statusCode,
        message: tip
          ? `抖音接口返回 JSON 响应（${http}）：${tip}`
          : `抖音接口返回 JSON 响应（${http}），不是预期的 protobuf 协议`,
      };
    }
    return { kind: 'json', statusCode: null, message: `抖音接口返回无法解析的 JSON 内容（${http}）` };
  }
  if (ct.includes('html') || /^\s*</.test(head)) {
    return { kind: 'html', statusCode: null, message: `抖音接口返回网页/验证页面（${http}），可能触发风控或需要人工验证` };
  }
  return { kind: 'binary', statusCode: null, message: `抖音接口返回无法识别的响应内容（${http}，${bytes.length} 字节）` };
}

/** Users embedded in a captured conversation/create request: [toUserId, fromUserId]. */
function createTemplateUsers(templateB64) {
  const top = parseRaw(Buffer.from(templateB64, 'base64'));
  const body = findRaw(top, 8);
  if (!body) throw new Error(`${POC_ERR}: create template missing body`);
  const create = findRaw(parseRaw(body.v), 609);
  if (!create) throw new Error(`${POC_ERR}: create template missing create_session_request`);
  const users = parseRaw(create.v).filter((x) => x.f === 2 && x.w === 0);
  if (users.length < 2) throw new Error(`${POC_ERR}: create template users missing`);
  return users.map((x) => varintBig(x.rawVarint));
}

/** Rebuild a conversation/create request for another user pair. */
function buildCreateBody(templateB64, { toUserId, fromUserId } = {}) {
  const top = parseRaw(Buffer.from(templateB64, 'base64'));
  const body = findRaw(top, 8);
  if (!body) throw new Error(`${POC_ERR}: create template missing body`);
  const bodyFields = parseRaw(body.v);
  const create = findRaw(bodyFields, 609);
  if (!create) throw new Error(`${POC_ERR}: create template missing create_session_request`);
  const createFields = parseRaw(create.v);
  const users = createFields.filter((x) => x.f === 2 && x.w === 0);
  if (!users.length) throw new Error(`${POC_ERR}: create template users missing`);
  users[0].rawVarintReplace = encodeVarintBig(toUserId);
  if (users[1] && fromUserId !== undefined) users[1].rawVarintReplace = encodeVarintBig(fromUserId);
  create.replace = encodeRaw(createFields);
  body.replace = encodeRaw(bodyFields);
  return encodeRaw(top);
}

/**
 * Synthesize a 1:1 conversation/create request from any captured imapi.douyin.com envelope
 * (such as the send_message or mark_read template) by setting cmd=609 and body.field609.
 */
function synthesizeCreateBody(envelopeTemplateB64, { toUserId, fromUserId } = {}) {
  const toUid = String(toUserId ?? '').trim();
  const fromUid = String(fromUserId ?? '').trim();
  if (!/^\d{1,32}$/.test(toUid) || !/^\d{1,32}$/.test(fromUid)) {
    throw new Error(`${POC_ERR}: create synthesis requires numeric toUserId and fromUserId`);
  }
  const top = parseRaw(Buffer.from(String(envelopeTemplateB64 || ''), 'base64'));
  const body = findRaw(top, 8);
  if (!body) throw new Error(`${POC_ERR}: envelope template missing body`);
  const create = Buffer.concat([
    varintField(1, 1),
    varintField(2, toUid),
    varintField(2, fromUid),
  ]);
  const cmd = top.find((x) => x.f === 1 && x.w === 0);
  if (cmd) cmd.rawVarintReplace = encodeVarint(609);
  else top.unshift({ f: 1, w: 0, keyRaw: encodeVarint(8), rawVarintReplace: encodeVarint(609) });
  if (!top.some((x) => x.f === 2 && x.w === 0)) {
    const cmdIdx = top.findIndex((x) => x.f === 1 && x.w === 0);
    top.splice(cmdIdx + 1, 0, { f: 2, w: 0, keyRaw: encodeVarint(16), rawVarintReplace: encodeVarint(1) });
  }
  body.replace = lenField(609, create);
  return encodeRaw(top);
}

/** Walk every length-delimited message looking for {field1: "0:1:x:y", field2: <id>}. */
function parseCreateResponse(buf) {
  const out = { ok: false, conversationId: null, conversationShortId: null, statusCode: null, error: null };
  const lenient = { lenient: true };
  const top = parseRaw(buf, lenient);
  const envelope = findRaw(top, 4);
  if (envelope && envelope.v.toString('utf8') === 'OK') out.ok = true;
  const visit = (fields) => {
    const idField = fields.find((x) => (x.f === 1 || x.f === 2) && x.w === 2 && /^\d+:\d+:\d+:\d+$/.test(x.v.toString('utf8')));
    if (idField) {
      out.conversationId = idField.v.toString('utf8');
      const shortField = fields.find((x) => x.w === 0 && x.f === idField.f + 1);
      if (shortField) out.conversationShortId = varintBig(shortField.rawVarint);
    }
    for (const item of fields) {
      if (item.w === 2) {
        try {
          visit(parseRaw(item.v, lenient));
        } catch (e) {}
      }
    }
  };
  visit(top);
  const latin = buf.toString('latin1');
  const status = latin.match(/\{[^{}]{0,400}"status_code"[^{}]{0,400}\}/);
  if (status) {
    try {
      const parsed = JSON.parse(status[0]);
      out.statusCode = parsed.status_code;
      const msg = parsed.status_msg;
      out.error = (msg && msg.msg_content && msg.msg_content.tips) || parsed.tips || '';
      if (parsed.status_code !== 0) out.ok = false;
    } catch (e) {}
  }
  return out;
}

/** Conversation IDs baked into the captured send template (used when no new conversation was created). */
function templateConversation(templateB64) {
  const top = parseRaw(Buffer.from(templateB64, 'base64'));
  const body = findRaw(top, 8);
  if (!body) return null;
  const content = findRaw(parseRaw(body.v), 100);
  if (!content) return null;
  const message = parseRaw(content.v);
  const idField = message.find((x) => x.f === 1 && x.w === 2);
  if (!idField) return null;
  const shortField = message.find((x) => x.f === 3 && x.w === 0);
  return {
    conversationId: idField.v.toString('utf8'),
    conversationShortId: shortField ? varintBig(shortField.rawVarint) : null,
  };
}

/** Rebuild a v3/conversation/mark_read request for one conversation. */
function buildMarkReadBody(templateB64, {
  conversationId,
  conversationShortId,
  conversationType = 1,
  readIndex = 999999999,
  unreadCount = 1,
} = {}) {
  const top = parseRaw(Buffer.from(templateB64, 'base64'));
  const body = findRaw(top, 8);
  if (!body) throw new Error(`${POC_ERR}: mark_read template missing body`);
  const bodyFields = parseRaw(body.v);
  const mark = findRaw(bodyFields, 604);
  if (!mark) throw new Error(`${POC_ERR}: mark_read template missing conversation info`);
  const info = parseRaw(mark.v);
  const setString = (field, value) => {
    const item = findRaw(info, field);
    if (item) item.replace = Buffer.from(String(value));
  };
  const setVarint = (field, value) => {
    const item = info.find((x) => x.f === field && x.w === 0);
    if (item) item.rawVarintReplace = encodeVarintBig(value);
  };
  setString(1, conversationId);
  setVarint(2, conversationShortId);
  setVarint(3, conversationType === 2 ? 2 : 1);
  // The private endpoint marks up to this index. The web client sends its latest local index;
  // a large value is the equivalent of "everything currently in this conversation".
  setVarint(7, readIndex);
  setVarint(8, unreadCount);
  mark.replace = encodeRaw(info);
  body.replace = encodeRaw(bodyFields);
  // The 1:1 and group variants use different command ids on the envelope.
  const cmd = top.find((x) => x.f === 2 && x.w === 0);
  if (cmd) cmd.rawVarintReplace = encodeVarint(conversationType === 2 ? 10011 : 10008);
  return encodeRaw(top);
}

/** Parse the mark_read envelope: OK + command id + the authenticated user. */
function parseMarkReadResponse(buf) {
  const out = { ok: false, status: '', cmd: null, userId: null };
  const top = parseRaw(buf);
  const status = findRaw(top, 4);
  if (status) out.status = status.v.toString('utf8');
  out.ok = out.status === 'OK';
  const cmd = top.find((x) => x.f === 2 && x.w === 0);
  if (cmd) out.cmd = varintBig(cmd.rawVarint);
  const uid = top.find((x) => x.f === 13 && x.w === 0);
  if (uid) out.userId = varintBig(uid.rawVarint);
  return out;
}

module.exports = {
  parseRaw,
  encodeRaw,
  buildSendBody,
  buildCreateBody,
  synthesizeCreateBody,
  createTemplateUsers,
  parseCreateResponse,
  contentJson,
  parseSendResponse,
  describeSendResponse,
  templateConversation,
  buildMarkReadBody,
  parseMarkReadResponse,
};
