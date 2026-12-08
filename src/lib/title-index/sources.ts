/* eslint-disable no-console */

/**
 * cron 用的片名来源：豆瓣热门榜单、Bangumi 新番日历、所有用户的播放记录和收藏。
 */

import { runWithConcurrency } from '@/lib/concurrency';
import { fetchDoubanData } from '@/lib/douban';

import { TITLE_HEAT, TitleSignal } from './signals';
import { TitleIndexDb, upsertTitleSignals } from './store';

interface DoubanHotList {
  kind: 'movie' | 'tv';
  category: string;
  type: string;
}

/** 与首页同源的豆瓣 recent_hot 榜单 */
export const DOUBAN_HOT_LISTS: readonly DoubanHotList[] = [
  { kind: 'movie', category: '热门', type: '全部' },
  { kind: 'movie', category: '最新', type: '全部' },
  { kind: 'movie', category: '豆瓣高分', type: '全部' },
  { kind: 'tv', category: 'tv', type: 'tv' },
  { kind: 'tv', category: 'tv', type: 'tv_domestic' },
  { kind: 'tv', category: 'tv', type: 'tv_animation' },
  { kind: 'tv', category: 'show', type: 'show' },
];

const DOUBAN_PAGE_SIZE = 50;
/** 每次除第一页外再轮换抓一页深页（第 2 到第 6 页），约一天半把前 300 名抓全 */
const DOUBAN_DEEP_PAGES = 5;
const CRON_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FETCH_CONCURRENCY = 3;
const BANGUMI_TIMEOUT_MS = 10_000;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';

/** 本轮要抓的深页起始位置，按 cron 时间槽轮换 */
export function rotatingDeepPageStart(now: number): number {
  const slot = Math.floor(now / CRON_INTERVAL_MS) % DOUBAN_DEEP_PAGES;
  return (slot + 1) * DOUBAN_PAGE_SIZE;
}

function doubanHotUrl(list: DoubanHotList, start: number): string {
  const params = new URLSearchParams({
    start: String(start),
    limit: String(DOUBAN_PAGE_SIZE),
    category: list.category,
    type: list.type,
  });
  return `https://m.douban.com/rexxar/api/v2/subject/recent_hot/${list.kind}?${params}`;
}

async function fetchDoubanHotSignals(
  list: DoubanHotList,
  start: number
): Promise<TitleSignal[]> {
  const data = await fetchDoubanData<{ items?: Array<{ title?: string }> }>(
    doubanHotUrl(list, start)
  );
  const heat = start === 0 ? TITLE_HEAT.DOUBAN_HOT_TOP : TITLE_HEAT.DOUBAN_HOT;
  return (data.items ?? [])
    .map((item) => item.title)
    .filter((title): title is string => Boolean(title))
    .map((title) => ({ title, heat }));
}

async function collectDoubanSignals(now: number): Promise<TitleSignal[]> {
  const deepStart = rotatingDeepPageStart(now);
  const tasks = DOUBAN_HOT_LISTS.flatMap((list) =>
    [0, deepStart].map((start) => async () => {
      try {
        return await fetchDoubanHotSignals(list, start);
      } catch (error) {
        console.warn(
          `[title-index] 豆瓣榜单 ${list.kind}/${list.category}/${list.type}@${start} 获取失败:`,
          error
        );
        return [];
      }
    })
  );
  const results = await runWithConcurrency(tasks, FETCH_CONCURRENCY);
  return results.flat();
}

interface BangumiCalendarDay {
  items?: Array<{ name_cn?: string }>;
}

/** 只收有中文名的条目，日文原名算出来的拼音没法用 */
async function collectBangumiSignals(): Promise<TitleSignal[]> {
  try {
    const response = await fetch('https://api.bgm.tv/calendar', {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(BANGUMI_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const days = (await response.json()) as BangumiCalendarDay[];
    return (Array.isArray(days) ? days : [])
      .flatMap((day) => day.items ?? [])
      .map((item) => item.name_cn?.trim())
      .filter((title): title is string => Boolean(title))
      .map((title) => ({ title, heat: TITLE_HEAT.BANGUMI }));
  } catch (error) {
    console.warn('[title-index] Bangumi 新番日历获取失败:', error);
    return [];
  }
}

const WATCHED_TITLES_SQL = `
  SELECT json_extract(data, '$.title') AS title FROM play_records
  UNION
  SELECT json_extract(data, '$.title') AS title FROM favorites
  WHERE COALESCE(json_extract(data, '$.origin'), 'vod') != 'live'`;

async function collectWatchedSignals(db: TitleIndexDb): Promise<TitleSignal[]> {
  try {
    const { results } = await db
      .prepare(WATCHED_TITLES_SQL)
      .all<{ title: string | null }>();
    return (results ?? [])
      .map((row) => row.title)
      .filter((title): title is string => Boolean(title))
      .map((title) => ({ title, heat: TITLE_HEAT.WATCHED }));
  } catch (error) {
    console.warn('[title-index] 读取播放记录和收藏失败:', error);
    return [];
  }
}

export interface TitleIndexRefreshSummary {
  douban: number;
  bangumi: number;
  watched: number;
  written: number;
}

/**
 * cron 步骤：把榜单、新番和看过的片名写进索引。
 * 用 floor 模式只抬高热度下限，反复执行不会让热度无限增长。
 */
export async function refreshTitleIndexFromSources(
  db: TitleIndexDb,
  now: number = Date.now()
): Promise<TitleIndexRefreshSummary> {
  const [douban, bangumi, watched] = await Promise.all([
    collectDoubanSignals(now),
    collectBangumiSignals(),
    collectWatchedSignals(db),
  ]);
  const written = await upsertTitleSignals(
    db,
    [...douban, ...bangumi, ...watched],
    {
      mode: 'floor',
      now,
    }
  );
  return {
    douban: douban.length,
    bangumi: bangumi.length,
    watched: watched.length,
    written,
  };
}
