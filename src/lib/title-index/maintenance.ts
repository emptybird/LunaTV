/**
 * 片名索引的一次性维护，由 cron 调用：
 * 1. 按当前清洗规则整理库里的旧片名（如「庆余年 第一季」并进「庆余年」）
 * 2. 导入内置的经典片名种子，补上不在热榜上的老片
 *
 * 维护版本记在 title_index_meta 里，清洗规则或种子不变时直接跳过。
 * 两步都可以重跑，中途失败不写版本，下一次 cron 会重试。
 */

import { normalizeTitle, TITLE_NORMALIZE_VERSION } from './normalize';
import { TitleSignal } from './signals';
import {
  ensureTitleIndexSchema,
  TitleIndexDb,
  upsertTitleSignals,
} from './store';

export interface TitleSeed {
  version: string;
  titles: ReadonlyArray<readonly [string, number]>;
}

export interface TitleIndexMaintenanceResult {
  /** 这次是否真的做了维护；版本没变时为 false */
  ran: boolean;
  version: string;
  /** 按新规则改名或删掉的旧片名数 */
  renamed: number;
  /** 写入的种子片名数 */
  seeded: number;
}

export interface TitleIndexMaintenanceOptions {
  now?: number;
  /** 测试时传入；默认加载 seed-titles.json */
  seed?: TitleSeed;
}

const MAINTENANCE_VERSION_KEY = 'maintenance_version';
/** 一次删除的旧片名数，控制 json_each 参数大小 */
const DELETE_CHUNK_SIZE = 500;

const READ_META_SQL = `SELECT value FROM title_index_meta WHERE key = ?1`;
const WRITE_META_SQL = `
  INSERT INTO title_index_meta (key, value, updated_at) VALUES (?1, ?2, ?3)
  ON CONFLICT(key) DO UPDATE SET
    value = excluded.value,
    updated_at = excluded.updated_at`;
const SELECT_TITLES_SQL = `SELECT id, title, heat FROM title_index`;
const DELETE_KEYS_SQL = `
  DELETE FROM title_keys WHERE title_id IN (SELECT value FROM json_each(?1))`;
const DELETE_TITLES_SQL = `
  DELETE FROM title_index WHERE id IN (SELECT value FROM json_each(?1))`;

export function titleIndexMaintenanceVersion(seed: TitleSeed): string {
  return `normalize-${TITLE_NORMALIZE_VERSION}/seed-${seed.version}`;
}

/**
 * 种子 JSON 约 230KB（gzip 后约 100KB），单独成块，只在 cron 里按需加载。
 * JSON 推断不出元组类型，条目由 seedToSignals 逐条校验。
 */
async function loadBundledSeed(): Promise<TitleSeed> {
  const mod = (await import('./seed-titles.json')) as unknown as {
    default?: TitleSeed;
  } & TitleSeed;
  return mod.default ?? mod;
}

export function seedToSignals(seed: TitleSeed): TitleSignal[] {
  return seed.titles.flatMap((entry) => {
    if (!Array.isArray(entry)) return [];
    const [title, heat] = entry;
    if (typeof title !== 'string' || !Number.isFinite(heat)) return [];
    return [{ title, heat }];
  });
}

async function readMeta(db: TitleIndexDb, key: string): Promise<string | null> {
  const { results } = await db
    .prepare(READ_META_SQL)
    .bind(key)
    .all<{ value: string }>();
  return results?.[0]?.value ?? null;
}

async function writeMeta(
  db: TitleIndexDb,
  key: string,
  value: string,
  now: number
): Promise<void> {
  await db.prepare(WRITE_META_SQL).bind(key, value, now).run();
}

interface StoredTitleRow {
  id: number;
  title: string;
  heat: number;
}

/**
 * 把清洗后会变样的旧片名并到新片名上（热度取较高者），再删掉旧行和它的检索键。
 * 返回处理的旧片名数。
 */
export async function renormalizeStoredTitles(
  db: TitleIndexDb,
  now: number
): Promise<number> {
  const { results } = await db.prepare(SELECT_TITLES_SQL).all<StoredTitleRow>();
  const stale = (results ?? []).filter(
    (row) => normalizeTitle(row.title) !== row.title
  );
  if (stale.length === 0) return 0;

  // 先写新片名再删旧行：中途失败时最多留下重复，不会丢片名
  const replacements = stale.flatMap((row) => {
    const title = normalizeTitle(row.title);
    return title ? [{ title, heat: row.heat }] : [];
  });
  await upsertTitleSignals(db, replacements, { mode: 'floor', now });

  const ids = stale.map((row) => row.id);
  for (let i = 0; i < ids.length; i += DELETE_CHUNK_SIZE) {
    const part = JSON.stringify(ids.slice(i, i + DELETE_CHUNK_SIZE));
    await db.batch([
      db.prepare(DELETE_KEYS_SQL).bind(part),
      db.prepare(DELETE_TITLES_SQL).bind(part),
    ]);
  }
  return stale.length;
}

export async function runTitleIndexMaintenance(
  db: TitleIndexDb,
  { now = Date.now(), seed }: TitleIndexMaintenanceOptions = {}
): Promise<TitleIndexMaintenanceResult> {
  await ensureTitleIndexSchema(db);
  const resolvedSeed = seed ?? (await loadBundledSeed());
  const version = titleIndexMaintenanceVersion(resolvedSeed);

  if ((await readMeta(db, MAINTENANCE_VERSION_KEY)) === version) {
    return { ran: false, version, renamed: 0, seeded: 0 };
  }

  const renamed = await renormalizeStoredTitles(db, now);
  // 种子只抬热度下限，不会压过热榜和搜索累积的热度
  const seeded = await upsertTitleSignals(db, seedToSignals(resolvedSeed), {
    mode: 'floor',
    now,
  });
  await writeMeta(db, MAINTENANCE_VERSION_KEY, version, now);
  return { ran: true, version, renamed, seeded };
}
