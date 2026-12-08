import type { SearchResult } from '@/lib/types';
import { isYellowSource } from '@/lib/yellow';

export const PLAY_SEARCH_DEFAULTS = {
  /** 播放页精准查源最大翻页数：只拉第 1 页，控制延迟与 Workers 子请求数 */
  MAX_PAGES: 1,
  /** 播放模式单页超时（ms） */
  PAGE_TIMEOUT_MS: 3500,
  /** 播放模式单源总超时（ms） */
  SOURCE_TIMEOUT_MS: 6000,
  /** 普通聚合搜索单源总超时（ms） */
  DEFAULT_SOURCE_TIMEOUT_MS: 15000,
  /** 流式查源早停阈值：凑齐前 N 个精确匹配源立即进入起播/优选 */
  EARLY_START_TARGET_SOURCES: 3,
  /** 流式查源短宽限窗口：收到首个精确匹配源后再等待的毫秒数 */
  EARLY_START_GRACE_MS: 700,
  /** 优选测速单源超时（ms） */
  PREFER_TEST_TIMEOUT_MS: 3000,
  /** 优选测速出现高质量快源后的快速定标窗口（ms），避免苦等慢源超时 */
  PREFER_FAST_WIN_SETTLE_MS: 350,
  /** 播放查源默认分片数：通过 2 条并发 SSE 突破单 Worker 6 并发出站连接上限（4 -> 8 并发） */
  PLAY_SSE_SHARDS: 2,
} as const;

export interface PlaySourceMatchCriteria {
  title: string;
  year?: string;
  searchType?: string;
}

export interface LinkedAbortController {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

/**
 * 标准化片名用于精确匹配（去除所有空白并转小写）
 */
export function normalizeVideoTitle(title: string): string {
  return (title || '').replace(/\s+/g, '').toLowerCase();
}

/**
 * 判断候选结果中是否已存在目标片名的精确匹配
 */
export function hasExactTitleMatch(
  results: Array<Pick<SearchResult, 'title'>>,
  exactTitle?: string
): boolean {
  const normalizedTarget = normalizeVideoTitle(exactTitle || '');
  if (!normalizedTarget) return false;
  return results.some(
    (item) => normalizeVideoTitle(item.title) === normalizedTarget
  );
}

/**
 * 过滤符合当前播放页条件的候选源（精确片名、年份、类型），并按 source+id 去重
 */
export function filterMatchingPlaySources(
  results: SearchResult[],
  criteria: PlaySourceMatchCriteria
): SearchResult[] {
  const targetTitle = normalizeVideoTitle(criteria.title);
  const targetYear = (criteria.year || '').trim().toLowerCase();
  const targetType = (criteria.searchType || '').trim().toLowerCase();
  const seen = new Set<string>();
  const matched: SearchResult[] = [];

  for (const result of results) {
    if (!result || !result.episodes || result.episodes.length === 0) {
      continue;
    }

    if (targetTitle && normalizeVideoTitle(result.title) !== targetTitle) {
      continue;
    }

    if (
      targetYear &&
      targetYear !== 'unknown' &&
      (result.year || '').trim().toLowerCase() !== targetYear
    ) {
      continue;
    }

    if (targetType === 'tv' && result.episodes.length <= 1) {
      continue;
    }
    if (targetType === 'movie' && result.episodes.length !== 1) {
      continue;
    }

    const key = `${result.source}-${result.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(result);
  }

  return matched;
}

/**
 * 将新到达的候选源增量合并到已有列表中（保持原顺序并按 source+id 去重）
 */
export function mergeUniqueSources(
  existing: SearchResult[],
  incoming: SearchResult[]
): SearchResult[] {
  if (incoming.length === 0) return existing;

  const seen = new Set(existing.map((item) => `${item.source}-${item.id}`));
  let changed = false;
  const merged = [...existing];

  for (const item of incoming) {
    const key = `${item.source}-${item.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
      changed = true;
    }
  }

  return changed ? merged : existing;
}

/**
 * 请求上游前按黄反配置裁剪与排序站点：
 * - 开启黄反过滤（disableYellowFilter=false）：直接跳过 🔞 / 黄色名称站点，避免无效网络请求
 * - 关闭黄反过滤（disableYellowFilter=true）：保留全部站点，但稳定地将常规站点排在前面，
 *   保证正常影片搜索优先占满首波并发槽
 */
export function selectSearchSites<T extends { name: string }>(
  sites: T[],
  disableYellowFilter: boolean
): T[] {
  if (!disableYellowFilter) {
    return sites.filter((site) => !isYellowSource(site.name));
  }

  const regular: T[] = [];
  const yellow: T[] = [];
  for (const site of sites) {
    if (isYellowSource(site.name)) {
      yellow.push(site);
    } else {
      regular.push(site);
    }
  }
  return [...regular, ...yellow];
}

/**
 * 解析可选的分片查询参数（shard / shards），用于将采集源拆分为多个独立 Worker 并发执行
 */
export function parseShardParams(searchParams: URLSearchParams): {
  shardIndex: number;
  totalShards: number;
} {
  const rawTotal = Number(searchParams.get('shards'));
  const rawIndex = Number(searchParams.get('shard'));

  if (
    !Number.isInteger(rawTotal) ||
    rawTotal <= 1 ||
    !Number.isInteger(rawIndex) ||
    rawIndex < 0
  ) {
    return { shardIndex: 0, totalShards: 1 };
  }

  const totalShards = Math.min(4, rawTotal);
  if (rawIndex >= totalShards) {
    return { shardIndex: 0, totalShards: 1 };
  }

  return { shardIndex: rawIndex, totalShards };
}

/**
 * 轮询交错分片（Round-Robin）：
 * 配合按健康度降序排列的站点列表，可确保每个分片在第 1 波并发槽中均拿到高优先级快源。
 */
export function selectShardSites<T>(
  sites: T[],
  shardIndex: number,
  totalShards: number
): T[] {
  if (totalShards <= 1 || shardIndex < 0 || shardIndex >= totalShards) {
    return sites;
  }
  return sites.filter((_site, idx) => idx % totalShards === shardIndex);
}

/**
 * 检测带有 `?url=https://...` 代理前缀的基址并决定参数分隔符（? 或 &）
 */
export function getApiQuerySeparator(baseApi: string): '?' | '&' {
  const proxyMatch = baseApi.match(/[?&]url=(https?:\/\/.*)$/i);
  if (proxyMatch) {
    const innerTargetUrl = proxyMatch[1];
    return innerTargetUrl.includes('?') ? '&' : '?';
  }
  return baseApi.includes('?') ? '&' : '?';
}

/**
 * 创建与父级 AbortSignal 和超时时间联动的 AbortController，
 * 确保超时或客户端断开时真实中止底层 fetch，并能区分超时与外部取消。
 */
export function createLinkedAbortController(
  parentSignal?: AbortSignal,
  timeoutMs?: number
): LinkedAbortController {
  const controller = new AbortController();
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const onParentAbort = () => {
    controller.abort();
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  if (
    timeoutMs !== undefined &&
    timeoutMs > 0 &&
    !controller.signal.aborted
  ) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup,
  };
}
