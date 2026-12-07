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
  getConfig: jest.fn(),
}));

import type { ApiSite } from '@/lib/config';
import {
  browseFromApi,
  buildVodApiUrl,
  extractEpisodesFromVodPlayUrl,
  getSourceCategoriesFromApi,
  parseSourceCategories,
} from '@/lib/downstream';
import {
  applyYellowFilterToBrowseResult,
  filterSourcesByYellow,
} from '@/lib/source-browse';
import type { SearchResult } from '@/lib/types';
import { isYellowSource, isYellowType } from '@/lib/yellow';

describe('yellow content helpers', () => {
  it('detects yellow category names case-insensitively', () => {
    expect(isYellowType('伦理片')).toBe(true);
    expect(isYellowType('日本无码')).toBe(true);
    expect(isYellowType('Cosplay写真')).toBe(true);
    expect(isYellowType('swag精品')).toBe(true);
    expect(isYellowType('动作片')).toBe(false);
    expect(isYellowType(undefined)).toBe(false);
  });

  it('detects yellow source names via 🔞 or yellowWords', () => {
    expect(isYellowSource('🔞测试资源')).toBe(true);
    expect(isYellowSource('福利片资源')).toBe(true);
    expect(isYellowSource('极速资源')).toBe(false);
    expect(isYellowSource('')).toBe(false);
  });
});

describe('downstream vod browse helpers', () => {
  const mockSite: ApiSite = {
    key: 'demo',
    name: '示例资源',
    api: 'https://example.com/api.php/provide/vod',
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds Apple CMS URLs cleanly whether or not baseApi already has query params', () => {
    expect(
      buildVodApiUrl('https://example.com/api.php/provide/vod', {
        ac: 'videolist',
        t: '6',
        pg: 2,
      })
    ).toBe('https://example.com/api.php/provide/vod?ac=videolist&t=6&pg=2');

    expect(
      buildVodApiUrl('https://example.com/api.php/provide/vod?at=json', {
        ac: 'list',
        t: undefined,
      })
    ).toBe('https://example.com/api.php/provide/vod?at=json&ac=list');
  });

  it('extracts m3u8 episodes including query strings and bare URLs, picking longest group', () => {
    const { episodes, titles } = extractEpisodesFromVodPlayUrl(
      '高清$https://a.com/1.mp4$$$第1集$https://a.com/ep1.m3u8?token=1#第2集$https://a.com/ep2.m3u8'
    );
    expect(episodes).toEqual([
      'https://a.com/ep1.m3u8?token=1',
      'https://a.com/ep2.m3u8',
    ]);
    expect(titles).toEqual(['第1集', '第2集']);

    const bare = extractEpisodesFromVodPlayUrl('https://a.com/single.m3u8');
    expect(bare.episodes).toEqual(['https://a.com/single.m3u8']);
    expect(bare.titles).toEqual(['1']);
  });

  it('parses and deduplicates Apple CMS categories with numeric or string ids', () => {
    const categories = parseSourceCategories([
      { type_id: 1, type_pid: 0, type_name: ' 动作片 ' },
      { type_id: '1', type_pid: '0', type_name: '重复动作片' },
      { type_id: 2, type_pid: 0, type_name: '<b>喜剧片</b>' },
      { type_id: null, type_name: '无效项' },
    ]);

    expect(categories).toEqual([
      { id: '1', name: '动作片', pid: '0' },
      { id: '2', name: '喜剧片', pid: '0' },
    ]);
  });

  it('fetches categories from ac=list', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        class: [
          { type_id: 1, type_name: '电影' },
          { type_id: 20, type_name: '福利片' },
        ],
      }),
    }) as jest.Mock;

    const categories = await getSourceCategoriesFromApi(mockSite);
    expect(categories).toEqual([
      { id: '1', name: '电影', pid: undefined },
      { id: '20', name: '福利片', pid: undefined },
    ]);
  });

  it('parses string pagination fields and playable items in browseFromApi', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        page: '2',
        pagecount: '15',
        total: '300',
        list: [
          {
            vod_id: 101,
            vod_name: '测试影片  第一部',
            vod_pic: 'https://img.example.com/1.jpg',
            vod_play_url: 'HD$https://cdn.example.com/101/index.m3u8',
            vod_year: '2025',
            type_name: '动作片',
          },
          {
            vod_id: 102,
            vod_name: '无m3u8影片',
            vod_pic: 'https://img.example.com/2.jpg',
            vod_play_url: 'HD$https://cdn.example.com/102/page.html',
            type_name: '动作片',
          },
        ],
      }),
    }) as jest.Mock;

    const res = await browseFromApi(mockSite, { typeId: '1', page: 2 });
    expect(res.page).toBe(2);
    expect(res.pageCount).toBe(15);
    expect(res.total).toBe(300);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      id: '101',
      title: '测试影片 第一部',
      source: 'demo',
      source_name: '示例资源',
      type_name: '动作片',
      year: '2025',
    });
  });
});

describe('source browse yellow filter integration', () => {
  const sites: ApiSite[] = [
    { key: 'normal', name: '普通资源', api: 'https://a.com/vod' },
    { key: 'adult1', name: '🔞成人资源', api: 'https://b.com/vod' },
    { key: 'adult2', name: '福利资源站', api: 'https://c.com/vod' },
  ];

  const makeItem = (id: string, typeName: string): SearchResult => ({
    id,
    title: `影片-${id}`,
    poster: '',
    episodes: ['https://cdn.example.com/play.m3u8'],
    episodes_titles: ['正片'],
    source: 'normal',
    source_name: '普通资源',
    year: '2025',
    type_name: typeName,
  });

  it('hides yellow sources when DisableYellowFilter is false and shows all when true', () => {
    const filtered = filterSourcesByYellow(sites, false);
    expect(filtered.yellowFilterEnabled).toBe(true);
    expect(filtered.filteredSourceCount).toBe(2);
    expect(filtered.sources).toEqual([{ key: 'normal', name: '普通资源' }]);

    const unfiltered = filterSourcesByYellow(sites, true);
    expect(unfiltered.yellowFilterEnabled).toBe(false);
    expect(unfiltered.filteredSourceCount).toBe(0);
    expect(unfiltered.sources).toHaveLength(3);
  });

  it('filters yellow categories and yellow items when DisableYellowFilter is false', () => {
    const result = applyYellowFilterToBrowseResult({
      source: { key: 'normal', name: '普通资源' },
      rawCategories: [
        { id: '1', name: '动作片' },
        { id: '99', name: '伦理片' },
      ],
      rawItems: [makeItem('1', '动作片'), makeItem('2', '日本无码')],
      page: 1,
      pageCount: 5,
      total: 100,
      disableYellowFilter: false,
    });

    expect(result.yellowFilterEnabled).toBe(true);
    expect(result.categories).toEqual([{ id: '1', name: '动作片' }]);
    expect(result.filteredCategoryCount).toBe(1);
    expect(result.items.map((i) => i.id)).toEqual(['1']);
    expect(result.filteredItemCount).toBe(1);
    expect(result.allFilteredOnPage).toBe(false);
    expect(result.hasMore).toBe(true);
  });

  it('blocks direct category access to a filtered category and marks allFilteredOnPage', () => {
    const result = applyYellowFilterToBrowseResult({
      source: { key: 'normal', name: '普通资源' },
      rawCategories: [{ id: '99', name: '福利视频' }],
      rawItems: [makeItem('1', '其他')],
      typeId: '99',
      page: 1,
      pageCount: 10,
      total: 200,
      disableYellowFilter: false,
    });

    expect(result.items).toEqual([]);
    expect(result.filteredItemCount).toBe(1);
    expect(result.allFilteredOnPage).toBe(true);
    expect(result.hasMore).toBe(false);
  });

  it('shows all categories, items, and yellow sources when DisableYellowFilter is true', () => {
    const result = applyYellowFilterToBrowseResult({
      source: { key: 'adult1', name: '🔞成人资源' },
      rawCategories: [{ id: '99', name: '日本无码' }],
      rawItems: [makeItem('1', '日本无码')],
      typeId: '99',
      page: 1,
      pageCount: 3,
      total: 60,
      disableYellowFilter: true,
    });

    expect(result.yellowFilterEnabled).toBe(false);
    expect(result.filteredByYellowSource).toBe(false);
    expect(result.categories).toEqual([{ id: '99', name: '日本无码' }]);
    expect(result.items).toHaveLength(1);
    expect(result.filteredItemCount).toBe(0);
    expect(result.hasMore).toBe(true);
  });
});
