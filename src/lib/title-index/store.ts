/**
 * 片名索引的 D1 读写。数据库对象由调用方传入，便于在 Node 的 SQLite 上测试。
 */

import { TITLE_INDEX_LIMITS } from './normalize';
import { mergeTitleSignals, TitleHeatMode, TitleSignal } from './signals';

/** D1Database 的最小子集 */
export interface TitleIndexStatement {
  bind(...values: unknown[]): TitleIndexStatement;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export interface TitleIndexDb {
  prepare(sql: string): TitleIndexStatement;
  batch(statements: TitleIndexStatement[]): Promise<unknown>;
}

export type PinyinMatchKind = 'exact' | 'prefix' | 'contains';

export interface PinyinMatch {
  title: string;
  initials: string;
  heat: number;
  match: PinyinMatchKind;
}

/** 一次 batch 写入的片名数 */
const WRITE_CHUNK_SIZE = 100;

/** 键只含 [a-z0-9]，'~' 排在它们后面，[q, q + '~') 正好覆盖所有以 q 开头的键 */
const PREFIX_RANGE_END = '~';

// 兜底建表，与 migrations/0002_title_index.sql、0003_title_index_meta.sql 保持一致
const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS title_index (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL UNIQUE,
    initials TEXT NOT NULL,
    full_pinyin TEXT NOT NULL,
    heat INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS title_keys (
    key TEXT NOT NULL,
    title_id INTEGER NOT NULL,
    kind INTEGER NOT NULL,
    PRIMARY KEY (key, title_id)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS title_index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
];

const INSERT_TITLES_SQL = `
  INSERT INTO title_index (title, initials, full_pinyin, heat, updated_at)
  SELECT json_extract(value, '$.t'), json_extract(value, '$.i'),
         json_extract(value, '$.f'), json_extract(value, '$.h'), ?2
  FROM json_each(?1) WHERE true`;

// add：已有片名累加热度，initials 和全拼跟着当前算法刷新
const UPSERT_TITLES_ADD_SQL = `${INSERT_TITLES_SQL}
  ON CONFLICT(title) DO UPDATE SET
    heat = title_index.heat + excluded.heat,
    initials = excluded.initials,
    full_pinyin = excluded.full_pinyin,
    updated_at = excluded.updated_at`;

// floor：只在热度更高时才改，热度够了就不写，省 D1 写入
const UPSERT_TITLES_FLOOR_SQL = `${INSERT_TITLES_SQL}
  ON CONFLICT(title) DO UPDATE SET
    heat = excluded.heat,
    updated_at = excluded.updated_at
  WHERE excluded.heat > title_index.heat`;

const INSERT_KEYS_SQL = `
  INSERT OR IGNORE INTO title_keys (key, title_id, kind)
  SELECT json_extract(k.value, '$.k'), t.id, json_extract(k.value, '$.n')
  FROM json_each(?1) AS k
  JOIN title_index AS t ON t.title = json_extract(k.value, '$.t')`;

const PREFIX_SQL = `
  SELECT t.title AS title, t.initials AS initials, t.heat AS heat,
         MAX(k.key = ?1) AS exact
  FROM title_keys AS k
  JOIN title_index AS t ON t.id = k.title_id
  WHERE k.key >= ?1 AND k.key < ?2
  GROUP BY t.id
  ORDER BY exact DESC, t.heat DESC, length(t.title) ASC, t.id ASC
  LIMIT ?3`;

// 包含匹配只看主首字母：备选首字母和全拼参与包含匹配噪音太大（如「洛奇」会被 lj 命中）
const CONTAINS_SQL = `
  SELECT title, initials, heat
  FROM title_index
  WHERE instr(initials, ?1) > 1
  ORDER BY heat DESC, length(title) ASC, id ASC
  LIMIT ?2`;

const schemaReady = new WeakMap<TitleIndexDb, Promise<void>>();

export function ensureTitleIndexSchema(db: TitleIndexDb): Promise<void> {
  const pending = schemaReady.get(db);
  if (pending) return pending;

  const created = db
    .batch(SCHEMA_SQL.map((sql) => db.prepare(sql)))
    .then(() => undefined)
    .catch((error: unknown) => {
      schemaReady.delete(db);
      throw error;
    });
  schemaReady.set(db, created);
  return created;
}

interface TitleRow {
  t: string;
  i: string;
  f: string;
  h: number;
}

interface KeyRow {
  t: string;
  k: string;
  n: number;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function buildRows(
  signals: readonly TitleSignal[]
): Promise<{ titles: TitleRow[]; keys: KeyRow[] }> {
  // pinyin-pro 只在真正写索引时才加载
  const { buildTitleKeys } = await import('./keys');
  const titles: TitleRow[] = [];
  const keys: KeyRow[] = [];

  for (const signal of signals) {
    const built = buildTitleKeys(signal.title);
    if (!built) continue;
    titles.push({
      t: signal.title,
      i: built.initials,
      f: built.fullPinyin,
      h: signal.heat,
    });
    built.keys.forEach(({ key, kind }) => {
      keys.push({ t: signal.title, k: key, n: kind });
    });
  }
  return { titles, keys };
}

export interface UpsertTitleOptions {
  mode?: TitleHeatMode;
  now?: number;
}

/**
 * 把片名写入索引。新片名直接插入；已有片名按 mode 累加热度或抬高热度下限。
 * 返回参与写入的片名数。
 */
export async function upsertTitleSignals(
  db: TitleIndexDb,
  signals: readonly TitleSignal[],
  { mode = 'add', now = Date.now() }: UpsertTitleOptions = {}
): Promise<number> {
  const merged = mergeTitleSignals(signals);
  if (merged.length === 0) return 0;

  await ensureTitleIndexSchema(db);
  const upsertSql =
    mode === 'floor' ? UPSERT_TITLES_FLOOR_SQL : UPSERT_TITLES_ADD_SQL;

  let written = 0;
  for (const part of chunk(merged, WRITE_CHUNK_SIZE)) {
    const { titles, keys } = await buildRows(part);
    if (titles.length === 0) continue;
    await db.batch([
      db.prepare(upsertSql).bind(JSON.stringify(titles), now),
      db.prepare(INSERT_KEYS_SQL).bind(JSON.stringify(keys)),
    ]);
    written += titles.length;
  }
  return written;
}

interface MatchRow {
  title: string;
  initials: string;
  heat: number;
  exact?: number;
}

function toMatch(row: MatchRow, fallback: PinyinMatchKind): PinyinMatch {
  return {
    title: String(row.title),
    initials: String(row.initials),
    heat: Number(row.heat) || 0,
    match: Number(row.exact) === 1 ? 'exact' : fallback,
  };
}

/**
 * 按拼音查片名。query 须先经 normalizePinyinQuery 规整。
 * 排序：完全匹配 > 前缀匹配 > 包含匹配，同一档按热度从高到低。
 */
export async function searchTitlesByPinyin(
  db: TitleIndexDb,
  query: string,
  limit: number
): Promise<PinyinMatch[]> {
  await ensureTitleIndexSchema(db);

  const prefixRows = await db
    .prepare(PREFIX_SQL)
    .bind(query, `${query}${PREFIX_RANGE_END}`, limit)
    .all<MatchRow>();
  const prefix = (prefixRows.results ?? []).map((row) =>
    toMatch(row, 'prefix')
  );

  if (
    prefix.length >= limit ||
    query.length < TITLE_INDEX_LIMITS.MIN_CONTAINS_QUERY_LENGTH
  ) {
    return prefix;
  }

  // 多取 prefix.length 条，抵掉和前缀结果重复的片名
  const containsRows = await db
    .prepare(CONTAINS_SQL)
    .bind(query, limit + prefix.length)
    .all<MatchRow>();
  const seen = new Set(prefix.map((item) => item.title));
  const contains = (containsRows.results ?? [])
    .map((row) => toMatch(row, 'contains'))
    .filter((item) => !seen.has(item.title));

  return [...prefix, ...contains].slice(0, limit);
}
