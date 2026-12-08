-- 片名索引：供 TV 端拼音首字母搜索（GET /api/search/pinyin）
-- 远程执行: npx cf d1 migrations apply <DATABASE_ID>

-- 每个片名一行。initials 为 pinyin-pro 按词判断出的主首字母，heat 越大排得越前
CREATE TABLE IF NOT EXISTS title_index (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL UNIQUE,
  initials TEXT NOT NULL,
  full_pinyin TEXT NOT NULL,
  heat INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- 检索键：一个片名对应多条，包括主首字母、多音字备选首字母和全拼
-- kind: 0 = 首字母，1 = 全拼。主键 (key, title_id) 同时承担前缀范围查询
CREATE TABLE IF NOT EXISTS title_keys (
  key TEXT NOT NULL,
  title_id INTEGER NOT NULL,
  kind INTEGER NOT NULL,
  PRIMARY KEY (key, title_id)
) WITHOUT ROWID;
