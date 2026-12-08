import { SearchResult } from '@/lib/types';

// 缓存状态类型（新增 empty 用于短期负缓存空结果，避免反复请求未收录该片的源）
export type CachedPageStatus = 'ok' | 'empty' | 'timeout' | 'forbidden';

// 缓存条目接口
export interface CachedPageEntry {
  expiresAt: number;
  status: CachedPageStatus;
  data: SearchResult[];
  pageCount?: number; // 仅第一页可选存储
}

// 缓存配置
const SEARCH_CACHE_OK_TTL_MS = 15 * 60 * 1000; // 正常结果 L1 缓存 15 分钟
const SEARCH_CACHE_NEGATIVE_TTL_MS = 5 * 60 * 1000; // 空结果/超时/403 负缓存 5 分钟
const EDGE_CACHE_OK_TTL_SECONDS = 30 * 60; // L2 边缘缓存（正常结果）30 分钟
const EDGE_CACHE_NEGATIVE_TTL_SECONDS = 5 * 60; // L2 边缘缓存（负缓存）5 分钟
const CACHE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 分钟清理一次
const MAX_CACHE_SIZE = 1000; // L1 最大缓存条目数量
const EDGE_CACHE_ORIGIN = 'https://lunatv-search-cache.internal/v2/page';

const SEARCH_CACHE: Map<string, CachedPageEntry> = new Map();

// 上次惰性清理时间戳（不使用常驻 setInterval，以兼容 Cloudflare Workers）
let lastCleanupTime = 0;

interface EdgeCacheLike {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
}

/**
 * 安全获取 Cloudflare Workers 提供的 caches.default 边缘缓存；
 * 在 Node.js / 本地测试等非 Workers 环境下返回 null 自动退化为 L1 内存缓存。
 */
function getEdgeCache(): EdgeCacheLike | null {
  try {
    const cacheStorage = (
      globalThis as unknown as { caches?: { default?: EdgeCacheLike } }
    ).caches;
    if (
      cacheStorage &&
      cacheStorage.default &&
      typeof cacheStorage.default.match === 'function' &&
      typeof cacheStorage.default.put === 'function'
    ) {
      return cacheStorage.default;
    }
  } catch {
    // 非 Workers 环境忽略
  }
  return null;
}

function normalizeCacheQuery(query: string): string {
  return query.trim().toLowerCase();
}

/**
 * 生成搜索缓存键：source + normalizedQuery + page
 * 按单源粒度缓存，读取后再按当前用户权限与黄反开关过滤，杜绝跨用户串权。
 */
export function makeSearchCacheKey(
  sourceKey: string,
  query: string,
  page: number
): string {
  return `${sourceKey}::${normalizeCacheQuery(query)}::${page}`;
}

function makeEdgeCacheUrl(
  sourceKey: string,
  query: string,
  page: number
): string {
  const params = new URLSearchParams({
    s: sourceKey,
    q: normalizeCacheQuery(query),
    p: String(page),
  });
  return `${EDGE_CACHE_ORIGIN}?${params.toString()}`;
}

function getL1TtlMs(status: CachedPageStatus): number {
  return status === 'ok'
    ? SEARCH_CACHE_OK_TTL_MS
    : SEARCH_CACHE_NEGATIVE_TTL_MS;
}

function getEdgeTtlSeconds(status: CachedPageStatus): number {
  return status === 'ok'
    ? EDGE_CACHE_OK_TTL_SECONDS
    : EDGE_CACHE_NEGATIVE_TTL_SECONDS;
}

/**
 * 同步获取 L1 内存缓存中的搜索页面数据
 */
export function getCachedSearchPage(
  sourceKey: string,
  query: string,
  page: number
): CachedPageEntry | null {
  const key = makeSearchCacheKey(sourceKey, query, page);
  const entry = SEARCH_CACHE.get(key);
  if (!entry) return null;

  // 检查是否过期
  if (entry.expiresAt <= Date.now()) {
    SEARCH_CACHE.delete(key);
    return null;
  }

  return entry;
}

/**
 * 同步写入 L1 内存缓存
 */
export function setCachedSearchPage(
  sourceKey: string,
  query: string,
  page: number,
  status: CachedPageStatus,
  data: SearchResult[],
  pageCount?: number
): void {
  // 惰性清理：每次写入时检查是否需要清理
  const now = Date.now();
  if (now - lastCleanupTime > CACHE_CLEANUP_INTERVAL_MS) {
    performCacheCleanup();
  }

  const key = makeSearchCacheKey(sourceKey, query, page);
  SEARCH_CACHE.set(key, {
    expiresAt: now + getL1TtlMs(status),
    status,
    data,
    pageCount,
  });
}

/**
 * 二级缓存读取：先查 L1 内存，未命中时查 Cloudflare Workers 边缘 Cache API（L2）并回填 L1
 */
export async function getCachedSearchPageAsync(
  sourceKey: string,
  query: string,
  page: number
): Promise<CachedPageEntry | null> {
  const l1 = getCachedSearchPage(sourceKey, query, page);
  if (l1) return l1;

  const edgeCache = getEdgeCache();
  if (!edgeCache) return null;

  try {
    const cacheUrl = makeEdgeCacheUrl(sourceKey, query, page);
    const matched = await edgeCache.match(cacheUrl);
    if (!matched) return null;

    const parsed = (await matched.json()) as {
      status?: CachedPageStatus;
      data?: SearchResult[];
      pageCount?: number;
      expiresAt?: number;
    };
    if (!parsed || !parsed.status || !Array.isArray(parsed.data)) {
      return null;
    }
    if (parsed.expiresAt && parsed.expiresAt <= Date.now()) {
      return null;
    }

    // 回填 L1，后续同 isolate 请求微秒级命中
    setCachedSearchPage(
      sourceKey,
      query,
      page,
      parsed.status,
      parsed.data,
      parsed.pageCount
    );
    return getCachedSearchPage(sourceKey, query, page);
  } catch {
    return null;
  }
}

/**
 * 二级缓存写入：同步写 L1 + 异步写 Cloudflare Workers 边缘 Cache API（L2）
 */
export async function setCachedSearchPageAsync(
  sourceKey: string,
  query: string,
  page: number,
  status: CachedPageStatus,
  data: SearchResult[],
  pageCount?: number
): Promise<void> {
  setCachedSearchPage(sourceKey, query, page, status, data, pageCount);

  const edgeCache = getEdgeCache();
  if (!edgeCache || typeof Response === 'undefined') return;

  try {
    const ttlSeconds = getEdgeTtlSeconds(status);
    const cacheUrl = makeEdgeCacheUrl(sourceKey, query, page);
    const body = JSON.stringify({
      status,
      data,
      pageCount,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
    const response = new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttlSeconds}`,
      },
    });
    await edgeCache.put(cacheUrl, response);
  } catch {
    // 边缘缓存写入失败（如本地预览或不支持 Cache API 的域名）时静默忽略
  }
}

export function clearSearchCacheForTests(): void {
  SEARCH_CACHE.clear();
  lastCleanupTime = 0;
}

/**
 * 智能清理过期的缓存条目
 */
function performCacheCleanup(): {
  expired: number;
  total: number;
  sizeLimited: number;
} {
  const now = Date.now();
  const keysToDelete: string[] = [];
  let sizeLimitedDeleted = 0;

  // 1. 清理过期条目
  SEARCH_CACHE.forEach((entry, key) => {
    if (entry.expiresAt <= now) {
      keysToDelete.push(key);
    }
  });

  const expiredCount = keysToDelete.length;
  keysToDelete.forEach((key) => SEARCH_CACHE.delete(key));

  // 2. 如果缓存大小超限，清理最老的条目（LRU策略）
  if (SEARCH_CACHE.size > MAX_CACHE_SIZE) {
    const entries = Array.from(SEARCH_CACHE.entries());
    // 按照过期时间排序，最早过期的在前面
    entries.sort((a, b) => a[1].expiresAt - b[1].expiresAt);

    const toRemove = SEARCH_CACHE.size - MAX_CACHE_SIZE;
    for (let i = 0; i < toRemove; i++) {
      SEARCH_CACHE.delete(entries[i][0]);
      sizeLimitedDeleted++;
    }
  }

  lastCleanupTime = now;

  return {
    expired: expiredCount,
    total: SEARCH_CACHE.size,
    sizeLimited: sizeLimitedDeleted,
  };
}
