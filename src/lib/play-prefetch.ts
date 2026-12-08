'use client';

/**
 * 首页卡片悬停轻量预热工具：
 * 1. 预取 /play 路由与客户端 chunk（router.prefetch）；
 * 2. 对未知播放源的豆瓣/Bangumi 卡片，节流预热 Shard 0 首波查源进入边缘二级缓存；
 * 3. 内置去重（2 分钟）、全局节流（800ms）与省流模式跳过，避免快速扫过列表造成请求风暴。
 */

const PREFETCH_DEDUPE_TTL_MS = 2 * 60 * 1000;
const MIN_PREFETCH_INTERVAL_MS = 800;

const prefetchedKeys = new Map<string, number>();
let lastNetworkWarmAt = 0;

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } })
    .connection;
  return Boolean(conn?.saveData);
}

function supportsHoverPointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(hover: hover)').matches;
}

export interface PrefetchPlayCardOptions {
  playUrl: string;
  warmQuery?: string;
  exactTitle?: string;
  routerPrefetch?: (url: string) => void;
}

export function prefetchPlayCard(options: PrefetchPlayCardOptions): void {
  if (typeof window === 'undefined' || isSaveDataEnabled()) return;
  if (!supportsHoverPointer()) return;

  const { playUrl, warmQuery, exactTitle, routerPrefetch } = options;
  if (!playUrl || !playUrl.startsWith('/play')) return;

  const now = Date.now();
  // 路由预取（幂等、极轻量）
  const routeKey = `route::${playUrl}`;
  const lastRouteAt = prefetchedKeys.get(routeKey) ?? 0;
  if (now - lastRouteAt >= PREFETCH_DEDUPE_TTL_MS) {
    prefetchedKeys.set(routeKey, now);
    try {
      routerPrefetch?.(playUrl);
    } catch {
      // ignore
    }
  }

  // 仅对需要查源的推荐片触发一次 Shard 0 首波边缘缓存预热
  const trimmedQuery = (warmQuery || '').trim();
  if (!trimmedQuery) return;

  const warmKey = `warm::${trimmedQuery.toLowerCase()}`;
  const lastWarmAt = prefetchedKeys.get(warmKey) ?? 0;
  if (now - lastWarmAt < PREFETCH_DEDUPE_TTL_MS) return;
  if (now - lastNetworkWarmAt < MIN_PREFETCH_INTERVAL_MS) return;

  prefetchedKeys.set(warmKey, now);
  lastNetworkWarmAt = now;

  const exactParam = (exactTitle || trimmedQuery).trim();
  const warmUrl = `/api/search?q=${encodeURIComponent(trimmedQuery)}&mode=play&exactTitle=${encodeURIComponent(exactParam)}&shard=0&shards=2`;

  try {
    void fetch(warmUrl, {
      method: 'GET',
      credentials: 'same-origin',
    }).catch(() => {
      // 预热失败静默忽略
    });
  } catch {
    // ignore
  }
}

export function resetPlayPrefetchForTests(): void {
  prefetchedKeys.clear();
  lastNetworkWarmAt = 0;
}
