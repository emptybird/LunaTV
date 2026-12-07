-- LunaTV Cloudflare D1 初始化迁移脚本
-- 本地执行: pnpm d1:migrate:local
-- 远程执行: pnpm d1:migrate:remote

CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS play_records (
  username TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  data TEXT NOT NULL,
  save_time INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (username, storage_key)
);

CREATE INDEX IF NOT EXISTS idx_play_records_user_time
  ON play_records (username, save_time DESC);

CREATE TABLE IF NOT EXISTS favorites (
  username TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  data TEXT NOT NULL,
  save_time INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (username, storage_key)
);

CREATE INDEX IF NOT EXISTS idx_favorites_user_time
  ON favorites (username, save_time DESC);

CREATE TABLE IF NOT EXISTS search_history (
  username TEXT NOT NULL,
  keyword TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (username, keyword)
);

CREATE INDEX IF NOT EXISTS idx_search_history_user_time
  ON search_history (username, updated_at DESC);

CREATE TABLE IF NOT EXISTS skip_configs (
  username TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (username, storage_key)
);

CREATE TABLE IF NOT EXISTS admin_config (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS live_cache (
  source_key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
