jest.mock('@/lib/config', () => ({
  API_CONFIG: {
    search: {
      path: '?ac=videolist&wd=',
      pagePath: '?ac=videolist&wd={query}&pg={page}',
      headers: { Accept: 'application/json' },
    },
    detail: {
      path: '?ac=videolist&ids=',
      headers: { Accept: 'application/json' },
    },
  },
  getConfig: jest.fn().mockResolvedValue({
    SiteConfig: { SearchDownstreamMaxPage: 5 },
  }),
}));

import type { ApiSite } from '@/lib/config';
import {
  buildVodApiUrl,
  getDetailFromApi,
  parseApiVodItem,
  searchFromApi,
} from '@/lib/downstream';
import {
  buildFallbackSearchQueries,
  createLinkedAbortController,
  doesSearchResultMatchTitle,
  filterMatchingPlaySources,
  getApiQuerySeparator,
  hasExactTitleMatch,
  isEquivalentVideoTitle,
  mergeUniqueSources,
  parseCanonicalTitle,
  selectSearchSites,
} from '@/lib/play-search';
import { getCachedSearchPage } from '@/lib/search-cache';
import type { SearchResult } from '@/lib/types';

function makeResult(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id: '100',
    title: '流浪地球',
    poster: 'https://img.example.com/poster.jpg',
    episodes: ['https://cdn.example.com/1/index.m3u8'],
    episodes_titles: ['正片'],
    source: 'src1',
    source_name: '🎬测试源1',
    year: '2019',
    ...overrides,
  };
}

describe('play-search helpers', () => {
  it('filters out yellow sources before upstream fetch when DisableYellowFilter is false', () => {
    const sites: ApiSite[] = [
      { key: 'adult-top', name: '🔞麻豆视频', api: 'https://a.test/vod' },
      { key: 'vod-1', name: '🎬爱奇艺', api: 'https://b.test/vod' },
      { key: 'adult-2', name: '福利资源站', api: 'https://c.test/vod' },
      { key: 'vod-2', name: '🎬豆瓣资源', api: 'https://d.test/vod' },
    ];

    expect(selectSearchSites(sites, false).map((s) => s.key)).toEqual([
      'vod-1',
      'vod-2',
    ]);
    // DisableYellowFilter=true 时保留全部源，但稳定地将常规源排在前面
    expect(selectSearchSites(sites, true).map((s) => s.key)).toEqual([
      'vod-1',
      'vod-2',
      'adult-top',
      'adult-2',
    ]);
  });

  it('filters and deduplicates matching play sources cleanly including unknown year', () => {
    const items: SearchResult[] = [
      makeResult({ id: '1', source: 'a', title: '流浪 地球', year: '2019' }),
      makeResult({ id: '1', source: 'a', title: '流浪地球', year: '2019' }), // duplicate
      makeResult({ id: '2', source: 'b', title: '流浪地球2', year: '2023' }),
      makeResult({
        id: '3',
        source: 'c',
        title: '流浪地球',
        year: '2019',
        episodes: ['https://a.m3u8', 'https://b.m3u8'],
      }),
      makeResult({ id: '4', source: 'd', title: '流浪地球', episodes: [] }),
    ];

    const movies = filterMatchingPlaySources(items, {
      title: '流浪地球',
      year: '2019',
      searchType: 'movie',
    });
    expect(movies.map((m) => `${m.source}-${m.id}`)).toEqual(['a-1']);

    const tvs = filterMatchingPlaySources(items, {
      title: '流浪地球',
      year: 'unknown',
      searchType: 'tv',
    });
    expect(tvs.map((m) => `${m.source}-${m.id}`)).toEqual(['c-3']);
  });

  it('merges incoming sources without duplicating existing source+id entries', () => {
    const existing = [makeResult({ source: 'a', id: '1' })];
    const incoming = [
      makeResult({ source: 'a', id: '1' }),
      makeResult({ source: 'b', id: '2' }),
    ];
    const merged = mergeUniqueSources(existing, incoming);
    expect(merged.map((m) => `${m.source}-${m.id}`)).toEqual(['a-1', 'b-2']);
    expect(mergeUniqueSources(merged, [makeResult({ source: 'a', id: '1' })])).toBe(
      merged
    );
  });

  it('detects exact title matches ignoring whitespace and case', () => {
    expect(
      hasExactTitleMatch([{ title: 'Dune Part Two' }], 'duneparttwo')
    ).toBe(true);
    expect(hasExactTitleMatch([{ title: 'Dune' }], 'Dune 2')).toBe(false);
  });

  it('handles proxy-wrapped ?url= APIs as well as normal and query-bearing APIs', () => {
    expect(getApiQuerySeparator('https://a.com/api.php/provide/vod')).toBe('?');
    expect(
      getApiQuerySeparator('https://a.com/api.php/provide/vod?at=json')
    ).toBe('&');
    expect(
      getApiQuerySeparator(
        'https://pz.v88.qzz.io/?url=https://api.apibdzy.com/api.php/provide/vod'
      )
    ).toBe('?');
    expect(
      getApiQuerySeparator(
        'https://pz.v88.qzz.io/?url=https://api.apibdzy.com/api.php/provide/vod?at=json'
      )
    ).toBe('&');

    expect(
      buildVodApiUrl(
        'https://pz.v88.qzz.io/?url=https://api.apibdzy.com/api.php/provide/vod',
        { ac: 'videolist', ids: '42' }
      )
    ).toBe(
      'https://pz.v88.qzz.io/?url=https://api.apibdzy.com/api.php/provide/vod?ac=videolist&ids=42'
    );
  });

  it('distinguishes timeout abort vs external parent abort in createLinkedAbortController', () => {
    jest.useFakeTimers();
    try {
      const parent = new AbortController();
      const linkedTimeout = createLinkedAbortController(parent.signal, 500);
      expect(linkedTimeout.signal.aborted).toBe(false);
      jest.advanceTimersByTime(500);
      expect(linkedTimeout.signal.aborted).toBe(true);
      expect(linkedTimeout.didTimeout()).toBe(true);
      linkedTimeout.cleanup();

      const parent2 = new AbortController();
      const linkedParent = createLinkedAbortController(parent2.signal, 5000);
      parent2.abort();
      expect(linkedParent.signal.aborted).toBe(true);
      expect(linkedParent.didTimeout()).toBe(false);
      linkedParent.cleanup();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('downstream V1 search and detail optimizations', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stops at page 1 when maxPages=1 even if upstream reports multiple pages', async () => {
    const site: ApiSite = {
      key: 'single-page-test',
      name: '🎬单页测试',
      api: 'https://single.example.com/api.php/provide/vod',
    };

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        pagecount: 5,
        list: [
          {
            vod_id: 1,
            vod_name: '测试电影',
            vod_play_url: 'HD$https://cdn.example.com/1.m3u8',
          },
        ],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const results = await searchFromApi(site, '测试电影-max1', { maxPages: 1 });
    expect(results).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('early-stops pagination when exactTitle matches on page 1 even with maxPages > 1', async () => {
    const site: ApiSite = {
      key: 'early-stop-test',
      name: '🎬早停测试',
      api: 'https://early.example.com/api.php/provide/vod',
    };

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        pagecount: 5,
        list: [
          {
            vod_id: 2,
            vod_name: '疯狂动物城',
            vod_play_url: 'HD$https://cdn.example.com/2.m3u8',
          },
        ],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const results = await searchFromApi(site, '疯狂动物城-early', {
      maxPages: 5,
      exactTitle: '疯狂动物城',
    });
    expect(results).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not write timeout negative cache when cancelled externally via AbortSignal', async () => {
    const site: ApiSite = {
      key: 'external-cancel-test',
      name: '🎬外部取消测试',
      api: 'https://cancel.example.com/api.php/provide/vod',
    };

    const parent = new AbortController();
    global.fetch = jest.fn().mockImplementation((_url, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        const rejectAbort = () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (init?.signal?.aborted) {
          rejectAbort();
          return;
        }
        init?.signal?.addEventListener('abort', rejectAbort);
      });
    }) as unknown as typeof fetch;

    const pending = searchFromApi(site, '外部取消词', {
      maxPages: 1,
      pageTimeoutMs: 5000,
      signal: parent.signal,
    });
    // 等待异步缓存查询完成后再模拟客户端断开，确保真实中止在途 fetch
    await Promise.resolve();
    parent.abort();
    const results = await pending;

    expect(results).toEqual([]);
    expect(getCachedSearchPage(site.key, '外部取消词', 1)).toBeNull();
  });

  it('prefers JSON API in getDetailFromApi even when site.detail is configured', async () => {
    const site: ApiSite = {
      key: 'iqiyizyapi.com',
      name: '🎬-爱奇艺-',
      api: 'https://iqiyizyapi.com/api.php/provide/vod',
      detail: 'https://iqiyizyapi.com',
    };

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        list: [
          {
            vod_id: 999,
            vod_name: '星际穿越',
            vod_pic: 'https://img.example.com/interstellar.jpg',
            vod_play_url: '正片$https://cdn.example.com/interstellar.m3u8',
            vod_year: '2014',
            vod_class: '科幻',
            type_name: '科幻片',
          },
        ],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const detail = await getDetailFromApi(site, '999');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://iqiyizyapi.com/api.php/provide/vod?ac=videolist&ids=999'
    );
    expect(detail.title).toBe('星际穿越');
    expect(detail.episodes).toEqual([
      'https://cdn.example.com/interstellar.m3u8',
    ]);
    expect(detail.episodes_titles).toEqual(['正片']);
    expect(detail.class).toBe('科幻');
  });

  it('falls back to HTML detail scraping when JSON API returns no episodes and site.detail exists', async () => {
    const site: ApiSite = {
      key: 'special-site',
      name: '🎬特殊源',
      api: 'https://special.example.com/api.php/provide/vod',
      detail: 'https://special.example.com',
    };

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          list: [
            {
              vod_id: 77,
              vod_name: '无直链影片',
              vod_play_url: '第1集$https://special.example.com/play.html',
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () =>
          '<h1>无直链影片</h1><div>$https://cdn.special.com/ep1.m3u8</div>',
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    const detail = await getDetailFromApi(site, '77');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://special.example.com/index.php/vod/detail/id/77.html'
    );
    expect(detail.episodes).toEqual(['https://cdn.special.com/ep1.m3u8']);
  });

  it('preserves vod_sub aliases in parseApiVodItem', () => {
    const site: ApiSite = {
      key: 'lzcaiji',
      name: '🎬量子资源',
      api: 'https://cj.lzcaiji.com/api.php/provide/vod',
    };
    const parsed = parseApiVodItem(
      {
        vod_id: 161402,
        vod_name: '弹珠汽水瓶里的千岁同学Part 2',
        vod_sub:
          '弹珠汽水瓶里的千岁同学 第2部分 / Chitose-kun wa Ramune Bin no Naka Part 2',
        vod_year: '2026',
        vod_play_url: '第01集$https://cdn.example.com/ep1.m3u8',
      },
      site
    );
    expect(parsed.sub_title).toBe(
      '弹珠汽水瓶里的千岁同学 第2部分 / Chitose-kun wa Ramune Bin no Naka Part 2'
    );
  });
});

describe('anime & Bangumi flexible title matching and fallback queries', () => {
  it('matches punctuation, bracket, dot, and season/part variations without false-matching wrong seasons', () => {
    // 标点/括号/破折号/异体间隔号差异
    expect(
      isEquivalentVideoTitle('战斗之魂Re绝界之空', '战斗之魂[Re] 绝界之空')
    ).toBe(true);
    expect(
      isEquivalentVideoTitle('PSYREN 决战游戏', 'PSYREN -决战游戏-')
    ).toBe(true);
    expect(
      isEquivalentVideoTitle(
        '被放逐的作弊赋予魔术师享受随心所欲的第二人生',
        '被放逐的作弊赋予魔术师享受随心所欲的第二人生。'
      )
    ).toBe(true);
    expect(
      isEquivalentVideoTitle(
        '乱世千金倪亚·利斯顿',
        '乱世千金倪亚‧利斯顿'
      )
    ).toBe(true);

    // 季数/部分等价转换
    expect(
      isEquivalentVideoTitle(
        '弹珠汽水瓶里的千岁同学Part 2',
        '弹珠汽水瓶里的千岁同学 第2部分'
      )
    ).toBe(true);
    expect(
      isEquivalentVideoTitle(
        '赛博朋克：边缘行者第二季',
        '赛博朋克：边缘行者 2'
      )
    ).toBe(true);
    expect(
      isEquivalentVideoTitle(
        'Cyberpunk: Edgerunners Season 2',
        'Cyberpunk: Edgerunners 2'
      )
    ).toBe(true);

    // 不能把第 2 季/第 2 部分误匹配到第 1 季，也不误拆年份数字 2077
    expect(
      isEquivalentVideoTitle(
        '弹珠汽水瓶里的千岁同学',
        '弹珠汽水瓶里的千岁同学 第2部分'
      )
    ).toBe(false);
    expect(
      isEquivalentVideoTitle('赛博朋克：边缘行者', '赛博朋克：边缘行者 2')
    ).toBe(false);
    expect(parseCanonicalTitle('赛博朋克2077')).toEqual({
      base: '赛博朋克2077',
      seq: null,
      isNonFeature: false,
    });

    // 排除电影解说/预告片
    expect(
      isEquivalentVideoTitle(
        '药屋少女的呢喃[电影解说]',
        '药屋少女的呢喃'
      )
    ).toBe(false);
  });

  it('matches via sub_title aliases, altTitle, blank result year, and optional +-1 year tolerance', () => {
    const candidates: SearchResult[] = [
      makeResult({
        id: '161402',
        source: 'lz',
        title: '弹珠汽水瓶里的千岁同学Part 2',
        sub_title:
          '弹珠汽水瓶里的千岁同学 第2部分 / Chitose-kun wa Ramune Bin no Naka Part 2',
        year: '2026',
      }),
      makeResult({
        id: '112708',
        source: 'lz',
        title: '弹珠汽水瓶里的千岁同学',
        year: '2025',
      }),
      makeResult({
        id: '91556',
        source: 'md',
        title: '赛博朋克：边缘行者第二季',
        sub_title: 'Cyberpunk: Edgerunners Season 2',
        year: '2026',
      }),
      makeResult({
        id: '90808',
        source: 'md',
        title: '某异译名动漫',
        sub_title: '凶乱令嬢ニア・リストン',
        year: 'unknown',
      }),
      makeResult({
        id: '777',
        source: 'md',
        title: '跨年番剧',
        year: '2025',
      }),
    ];

    expect(
      filterMatchingPlaySources(candidates, {
        title: '弹珠汽水瓶里的千岁同学 第2部分',
        year: '2026',
      }).map((r) => r.id)
    ).toEqual(['161402']);

    expect(
      filterMatchingPlaySources(candidates, {
        title: '赛博朋克：边缘行者 2',
        altTitle: 'Cyberpunk: Edgerunners 2',
        year: '2026',
      }).map((r) => r.id)
    ).toEqual(['91556']);

    expect(
      doesSearchResultMatchTitle(
        candidates[3],
        '乱世千金倪亚‧利斯顿',
        '凶乱令嬢ニア・リストン'
      )
    ).toBe(true);
    expect(
      filterMatchingPlaySources(candidates, {
        title: '乱世千金倪亚‧利斯顿',
        altTitle: '凶乱令嬢ニア・リストン',
        year: '2026',
      }).map((r) => r.id)
    ).toEqual(['90808']);

    // 默认严格年份不匹配 2025 vs 2026，开启 allowYearTolerance 后支持 ±1 年跨年番剧
    expect(
      filterMatchingPlaySources(candidates, {
        title: '跨年番剧',
        year: '2026',
      })
    ).toEqual([]);
    expect(
      filterMatchingPlaySources(candidates, {
        title: '跨年番剧',
        year: '2026',
        allowYearTolerance: true,
      }).map((r) => r.id)
    ).toEqual(['777']);
  });

  it('builds concise fallback search queries for Bangumi-style titles without mangling years', () => {
    expect(
      buildFallbackSearchQueries(
        '赛博朋克：边缘行者 2',
        'Cyberpunk: Edgerunners 2'
      )
    ).toEqual(['赛博朋克：边缘行者', 'Cyberpunk: Edgerunners']);

    expect(
      buildFallbackSearchQueries(
        '弹珠汽水瓶里的千岁同学 第2部分',
        '千歳くんはラムネ瓶のなか 第2クール'
      )
    ).toEqual(['弹珠汽水瓶里的千岁同学', '千歳くんはラムネ瓶のなか']);

    expect(buildFallbackSearchQueries('战斗之魂[Re] 绝界之空')).toEqual([
      '战斗之魂Re 绝界之空',
    ]);

    expect(
      buildFallbackSearchQueries('暗机 DARK MACHINE', 'DARK MACHINE THE ANIMATION')
    ).toEqual(['暗机', 'DARK MACHINE THE ANIMATION']);

    expect(
      buildFallbackSearchQueries('被放逐的作弊赋予魔术师享受随心所欲的第二人生。')
    ).toEqual(['被放逐的作弊赋予魔术师享受随心所欲的第二人生']);

    // 年份数字 2077 不可被误切掉
    expect(buildFallbackSearchQueries('赛博朋克2077')).toEqual([]);
  });
});
