jest.mock('@/lib/db', () => ({
  db: {
    getLiveCache: jest.fn(),
    setLiveCache: jest.fn(),
  },
}));

import { db } from '@/lib/db';
import {
  cacheProbedManifest,
  cacheProbedSegment,
  clearHlsProbeCacheForTests,
  consumeProbedSegment,
  getProbedManifest,
} from '@/lib/hls-probe-cache';
import { parseShardParams, selectShardSites } from '@/lib/play-search';
import {
  clearSearchCacheForTests,
  getCachedSearchPage,
  getCachedSearchPageAsync,
  setCachedSearchPageAsync,
} from '@/lib/search-cache';
import {
  ensureHealthSnapshotLoaded,
  isSourceInCooldown,
  recordSourceFailure,
  recordSourceSuccess,
  resetSourceHealthForTests,
  sortSitesByHealth,
} from '@/lib/source-health';
import {
  isFastHighQualityResult,
  parseSpeedKBps,
  sortAvailableSourcesForDisplay,
  SourceVideoInfo,
} from '@/lib/source-ranking';
import type { SearchResult } from '@/lib/types';

function makeSource(
  source: string,
  id: string,
  overrides: Partial<SearchResult> = {}
): SearchResult {
  return {
    id,
    title: '流浪地球',
    poster: '',
    episodes: [`https://cdn.example.com/${source}/${id}/index.m3u8`],
    episodes_titles: ['正片'],
    source,
    source_name: `🎬${source}`,
    year: '2019',
    ...overrides,
  };
}

describe('V2-1: source health profiling, sorting, and circuit breaker', () => {
  beforeEach(() => {
    resetSourceHealthForTests();
    jest.clearAllMocks();
  });

  it('orders fast healthy sources first, untested in middle, slow/failing later, and keeps yellow sources after regular', () => {
    const now = 1_000_000;
    recordSourceSuccess('fast', 220, now);
    recordSourceSuccess('slow', 3200, now);
    recordSourceSuccess('yellow-fast', 100, now);

    const sites = [
      { key: 'yellow-fast', name: '🔞极速成人' },
      { key: 'slow', name: '🎬慢速源' },
      { key: 'untested', name: '🎬未测源' },
      { key: 'fast', name: '🎬快速源' },
    ];

    const { sites: ordered } = sortSitesByHealth(sites, { now });
    expect(ordered.map((s) => s.key)).toEqual([
      'fast',
      'untested',
      'slow',
      'yellow-fast',
    ]);
  });

  it('trips circuit breaker after 3 consecutive failures, skips when healthy sources suffice, and recovers after success', () => {
    const now = 2_000_000;
    recordSourceFailure('dead', 'timeout', 3500, now);
    recordSourceFailure('dead', 'timeout', 3500, now + 100);
    expect(isSourceInCooldown('dead', now + 200)).toBe(false);

    recordSourceFailure('dead', 'timeout', 3500, now + 300);
    expect(isSourceInCooldown('dead', now + 400)).toBe(true);

    const sites = [
      { key: 'dead', name: '🎬死源' },
      { key: 's1', name: '🎬源1' },
      { key: 's2', name: '🎬源2' },
      { key: 's3', name: '🎬源3' },
      { key: 's4', name: '🎬源4' },
    ];

    // 播放模式健康源 >= 4 时直接跳过熔断源
    const skipped = sortSitesByHealth(sites, {
      skipCircuitBroken: true,
      now: now + 500,
    });
    expect(skipped.skippedCooldownKeys).toEqual(['dead']);
    expect(skipped.sites.map((s) => s.key)).toEqual(['s1', 's2', 's3', 's4']);

    // 健康源不足时不丢弃，改为沉底兜底
    const fewSites = [
      { key: 'dead', name: '🎬死源' },
      { key: 's1', name: '🎬源1' },
    ];
    const kept = sortSitesByHealth(fewSites, {
      skipCircuitBroken: true,
      minHealthyToSkip: 4,
      now: now + 500,
    });
    expect(kept.skippedCooldownKeys).toEqual([]);
    expect(kept.sites.map((s) => s.key)).toEqual(['s1', 'dead']);

    // 冷却结束后成功一次即彻底恢复
    recordSourceSuccess('dead', 260, now + 20 * 60 * 1000);
    expect(isSourceInCooldown('dead', now + 20 * 60 * 1000)).toBe(false);
  });

  it('loads persisted health baseline snapshot from D1 without overwriting newer local updates', async () => {
    recordSourceSuccess('local-newer', 300, 5000);
    (db.getLiveCache as jest.Mock).mockResolvedValue({
      data: {
        'local-newer': {
          ewmaLatencyMs: 2500,
          successCount: 1,
          failCount: 0,
          consecutiveFailures: 0,
          cooldownUntil: 0,
          lastUpdatedAt: 1000,
        },
        'remote-fast': {
          ewmaLatencyMs: 180,
          successCount: 5,
          failCount: 0,
          consecutiveFailures: 0,
          cooldownUntil: 0,
          lastUpdatedAt: 4000,
        },
      },
      updatedAt: 4000,
    });

    await ensureHealthSnapshotLoaded();
    const { sites } = sortSitesByHealth([
      { key: 'local-newer', name: '🎬本地较新' },
      { key: 'remote-fast', name: '🎬远端更快' },
      { key: 'unknown', name: '🎬未知' },
    ]);
    expect(sites.map((s) => s.key)).toEqual([
      'remote-fast',
      'local-newer',
      'unknown',
    ]);
  });
});

describe('V2-2: sharded SSE round-robin partitioning', () => {
  it('parses and clamps shard parameters safely', () => {
    expect(parseShardParams(new URLSearchParams('shard=1&shards=2'))).toEqual({
      shardIndex: 1,
      totalShards: 2,
    });
    expect(parseShardParams(new URLSearchParams('shard=2&shards=9'))).toEqual({
      shardIndex: 2,
      totalShards: 4,
    });
    expect(parseShardParams(new URLSearchParams('shard=5&shards=2'))).toEqual({
      shardIndex: 0,
      totalShards: 1,
    });
    expect(parseShardParams(new URLSearchParams(''))).toEqual({
      shardIndex: 0,
      totalShards: 1,
    });
  });

  it('interleaves top health-ranked sources evenly across shards', () => {
    const sites = ['s0', 's1', 's2', 's3', 's4', 's5'];
    expect(selectShardSites(sites, 0, 2)).toEqual(['s0', 's2', 's4']);
    expect(selectShardSites(sites, 1, 2)).toEqual(['s1', 's3', 's5']);
    expect(selectShardSites(sites, 0, 1)).toEqual(sites);
  });
});

describe('V2-3: two-tier L1 + L2 Cloudflare Cache API search cache', () => {
  const originalCaches = (globalThis as unknown as { caches?: unknown }).caches;
  const originalResponse = (globalThis as unknown as { Response?: unknown })
    .Response;

  beforeEach(() => {
    clearSearchCacheForTests();
  });

  afterEach(() => {
    (globalThis as unknown as { caches?: unknown }).caches = originalCaches;
    (globalThis as unknown as { Response?: unknown }).Response =
      originalResponse;
  });

  it('reads from L2 caches.default on L1 miss, backfills L1, and supports empty negative cache', async () => {
    const store = new Map<string, string>();
    class MockResponse {
      private body: string;
      constructor(body: string) {
        this.body = body;
      }
      async text() {
        return this.body;
      }
      async json() {
        return JSON.parse(this.body);
      }
    }
    (globalThis as unknown as { Response: unknown }).Response = MockResponse;
    (globalThis as unknown as { caches: unknown }).caches = {
      default: {
        match: async (url: string) => {
          const payload = store.get(url);
          if (!payload) return undefined;
          return new MockResponse(payload);
        },
        put: async (url: string, response: { text(): Promise<string> }) => {
          store.set(url, await response.text());
        },
      },
    };

    const item = makeSource('iqiyi', '101');
    await setCachedSearchPageAsync('iqiyi', 'Dune ', 1, 'ok', [item], 3);
    await setCachedSearchPageAsync('iqiyi', '无结果片', 1, 'empty', []);

    // 模拟冷启动清空 L1 内存，仅保留 L2 Edge Cache
    clearSearchCacheForTests();
    expect(getCachedSearchPage('iqiyi', 'dune', 1)).toBeNull();

    const hitOk = await getCachedSearchPageAsync('iqiyi', 'dune', 1);
    expect(hitOk?.status).toBe('ok');
    expect(hitOk?.data).toHaveLength(1);
    expect(hitOk?.pageCount).toBe(3);
    // 已自动回填 L1
    expect(getCachedSearchPage('iqiyi', 'DUNE', 1)?.status).toBe('ok');

    const hitEmpty = await getCachedSearchPageAsync('iqiyi', '无结果片', 1);
    expect(hitEmpty?.status).toBe('empty');
    expect(hitEmpty?.data).toEqual([]);
  });
});

describe('V2-4: Probe-to-Play HLS cache and fast-win threshold', () => {
  beforeEach(() => {
    clearHlsProbeCacheForTests();
  });

  it('caches manifests with TTL and clones/consumes first segment safely', () => {
    const now = 10_000;
    cacheProbedManifest(
      'https://cdn.test/index.m3u8',
      'https://cdn.test/final.m3u8',
      '#EXTM3U\n#EXTINF:6,\nseg0.ts',
      now
    );
    expect(getProbedManifest('https://cdn.test/index.m3u8', now + 1000)).toEqual(
      {
        url: 'https://cdn.test/final.m3u8',
        data: '#EXTM3U\n#EXTINF:6,\nseg0.ts',
      }
    );
    expect(
      getProbedManifest('https://cdn.test/index.m3u8', now + 70_000)
    ).toBeNull();

    // 非 #EXTM3U 的 HTML 错误页不应被写入 manifest 缓存
    cacheProbedManifest(
      'https://cdn.test/blocked.m3u8',
      'https://cdn.test/blocked.m3u8',
      '<!doctype html><html>403 Forbidden</html>',
      now
    );
    expect(getProbedManifest('https://cdn.test/blocked.m3u8', now + 100)).toBeNull();

    const original = new Uint8Array([1, 2, 3, 4]).buffer;
    cacheProbedSegment(
      'https://cdn.test/seg0.ts',
      'https://cdn.test/seg0.ts',
      original,
      now
    );
    // 修改原始 buffer 不应污染缓存副本
    new Uint8Array(original)[0] = 99;

    const consumed = consumeProbedSegment('https://cdn.test/seg0.ts', now + 500);
    expect(consumed).not.toBeNull();
    expect(
      consumed ? Array.from(new Uint8Array(consumed.data)) : []
    ).toEqual([1, 2, 3, 4]);
    // 一次性消费后立即释放
    expect(consumeProbedSegment('https://cdn.test/seg0.ts', now + 600)).toBeNull();
  });

  it('detects fast high-quality sources accurately for preferBestSource fast-win', () => {
    expect(parseSpeedKBps('2.5 MB/s')).toBe(2560);
    expect(parseSpeedKBps('750 KB/s')).toBe(750);
    expect(parseSpeedKBps('未知')).toBe(0);

    expect(
      isFastHighQualityResult({
        quality: '1080p',
        loadSpeed: '2.0 MB/s',
        pingTime: 300,
      })
    ).toBe(true);
    expect(
      isFastHighQualityResult({
        quality: '720p',
        loadSpeed: '5.0 MB/s',
        pingTime: 100,
      })
    ).toBe(false);
    expect(
      isFastHighQualityResult({
        quality: '4K',
        loadSpeed: '200 KB/s',
        pingTime: 1200,
      })
    ).toBe(false);
    expect(
      isFastHighQualityResult({
        quality: '4K',
        loadSpeed: '5.0 MB/s',
        pingTime: 100,
        hasError: true,
      })
    ).toBe(false);
  });
});

describe('V2-5: source-switching list sorting by validity, speed, and resolution', () => {
  it('pins current source first, ranks valid sources by speed & resolution, keeps pending in middle, and sinks failed sources', () => {
    const sources: SearchResult[] = [
      makeSource('failed-1', '1'),
      makeSource('pending-1', '2'),
      makeSource('slow-4k', '3'),
      makeSource('fast-720p', '4'),
      makeSource('fast-1080p', '5'),
      makeSource('fast-4k', '6'),
      makeSource('current-src', '7'),
      makeSource('empty-ep', '8', { episodes: [] }),
    ];

    const infoMap = new Map<string, SourceVideoInfo>([
      [
        'failed-1-1',
        { quality: '错误', loadSpeed: '未知', pingTime: 0, hasError: true },
      ],
      ['slow-4k-3', { quality: '4K', loadSpeed: '250 KB/s', pingTime: 900 }],
      [
        'fast-720p-4',
        { quality: '720p', loadSpeed: '4.0 MB/s', pingTime: 120 },
      ],
      [
        'fast-1080p-5',
        { quality: '1080p', loadSpeed: '4.0 MB/s', pingTime: 120 },
      ],
      ['fast-4k-6', { quality: '4K', loadSpeed: '4.0 MB/s', pingTime: 120 }],
      [
        'current-src-7',
        { quality: '错误', loadSpeed: '未知', pingTime: 0, hasError: true },
      ],
    ]);

    const sorted = sortAvailableSourcesForDisplay(
      sources,
      infoMap,
      'current-src',
      '7'
    );

    expect(sorted.map((s) => s.source)).toEqual([
      'current-src', // 当前源始终置顶
      'fast-4k', // 有效源第 1：4K + 4MB/s
      'fast-1080p', // 有效源第 2：1080p + 4MB/s
      'fast-720p', // 有效源第 3：720p + 4MB/s
      'slow-4k', // 有效源第 4：4K 但 250KB/s
      'pending-1', // 待测速源居中
      'failed-1', // 失败源沉底
      'empty-ep', // 无剧集源沉底
    ]);
  });
});
