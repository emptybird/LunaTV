-- 片名索引的维护记录：清洗规则和内置种子的版本，cron 据此判断要不要重新整理、导入
-- 远程执行: npx cf d1 migrations apply <DATABASE_ID>
CREATE TABLE IF NOT EXISTS title_index_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
