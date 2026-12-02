-- Persistent pure-API sessions (cookies + send/feed templates), keyed by Douyin UID when known.
CREATE TABLE IF NOT EXISTS api_sessions (
  session_key   TEXT PRIMARY KEY,
  douyin_uid    TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '',
  account_name  TEXT NOT NULL DEFAULT '',
  payload_json  TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT '',
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_api_sessions_uid ON api_sessions(douyin_uid);
CREATE INDEX IF NOT EXISTS idx_api_sessions_label ON api_sessions(account_label);
