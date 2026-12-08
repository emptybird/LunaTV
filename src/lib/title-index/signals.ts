/**
 * 片名热度信号：哪些片名该入库、各加多少热度。纯函数，可在任意运行时使用。
 */

import { isYellowType } from '@/lib/yellow';

import { normalizeTitle } from './normalize';

/** 一条入库信号：片名加上这次要累加的热度 */
export interface TitleSignal {
  title: string;
  heat: number;
}

/**
 * 热度规则。同一档里按热度从高到低排序，热度不衰减。
 *
 * 搜索带来的热度累加（mode: 'add'）：
 * - 片名出现在搜索结果里：+1
 * - 搜索词和片名完全一致（用户点选或播放）：+5
 *
 * cron 带来的热度只设下限（mode: 'floor'），每 6 小时跑一次也不会越滚越大：
 * - 豆瓣热门榜第一页：至少 20；更深的页：至少 10
 * - 新番日历、播放记录和收藏：至少 10
 */
export const TITLE_HEAT = {
  SEARCH_HIT: 1,
  SEARCH_EXACT: 5,
  DOUBAN_HOT_TOP: 20,
  DOUBAN_HOT: 10,
  BANGUMI: 10,
  WATCHED: 10,
} as const;

/** add：在已有热度上累加；floor：已有热度低于给定值时才抬到该值 */
export type TitleHeatMode = 'add' | 'floor';

/** 一次搜索最多入库的片名数，控制 D1 写入量 */
export const MAX_TITLES_PER_SEARCH = 80;

export interface SearchResultLike {
  title?: string;
  type_name?: string;
}

/**
 * 合并信号：片名清洗后去重，同名取最大热度。
 * 顺序保持首次出现的顺序。
 */
export function mergeTitleSignals(
  signals: readonly TitleSignal[]
): TitleSignal[] {
  const merged = new Map<string, number>();
  for (const signal of signals) {
    const title = normalizeTitle(signal.title);
    if (!title || !(signal.heat > 0)) continue;
    const heat = Math.round(signal.heat);
    merged.set(title, Math.max(merged.get(title) ?? 0, heat));
  }
  return Array.from(merged, ([title, heat]) => ({ title, heat }));
}

interface TitleTally {
  title: string;
  hits: number;
  order: number;
}

/**
 * 逐个源收集搜索结果里的片名，最后按「完全匹配优先、出现源数多优先」挑出要入库的片名。
 * 黄色分类无论站点配置如何都不入库。
 */
export function createSearchTitleCollector(query: string) {
  const normalizedQuery = normalizeTitle(query);
  const tallies = new Map<string, TitleTally>();

  const add = (
    results: readonly SearchResultLike[] | null | undefined
  ): void => {
    if (!results) return;
    // 同一个源里同名片（多页、多版本）只算一次
    const seenInSource = new Set<string>();
    for (const result of results) {
      if (isYellowType(result.type_name)) continue;
      const title = normalizeTitle(result.title);
      if (!title || seenInSource.has(title)) continue;
      seenInSource.add(title);
      const existing = tallies.get(title);
      tallies.set(
        title,
        existing
          ? { ...existing, hits: existing.hits + 1 }
          : { title, hits: 1, order: tallies.size }
      );
    }
  };

  const signals = (
    maxTitles: number = MAX_TITLES_PER_SEARCH
  ): TitleSignal[] => {
    const isExact = (title: string) => title === normalizedQuery;
    return Array.from(tallies.values())
      .sort(
        (a, b) =>
          Number(isExact(b.title)) - Number(isExact(a.title)) ||
          b.hits - a.hits ||
          a.order - b.order
      )
      .slice(0, maxTitles)
      .map(({ title }) => ({
        title,
        heat: isExact(title) ? TITLE_HEAT.SEARCH_EXACT : TITLE_HEAT.SEARCH_HIT,
      }));
  };

  return { add, signals };
}

export type SearchTitleCollector = ReturnType<
  typeof createSearchTitleCollector
>;
