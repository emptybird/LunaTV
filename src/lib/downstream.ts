/* eslint-disable @typescript-eslint/no-explicit-any */

import { API_CONFIG, ApiSite, getConfig } from '@/lib/config';
import {
  createLinkedAbortController,
  getApiQuerySeparator,
  hasExactTitleMatch,
} from '@/lib/play-search';
import {
  getCachedSearchPageAsync,
  setCachedSearchPageAsync,
} from '@/lib/search-cache';
import {
  recordSourceFailure,
  recordSourceSuccess,
} from '@/lib/source-health';
import { SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';

export interface ApiSearchItem {
  vod_id: string | number;
  vod_name: string;
  vod_sub?: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_play_url?: string;
  vod_class?: string;
  vod_year?: string;
  vod_content?: string;
  vod_douban_id?: number;
  type_name?: string;
  type_id?: string | number;
}

export interface SourceCategory {
  id: string;
  name: string;
  pid?: string;
}

export interface SourceBrowseResult {
  items: SearchResult[];
  page: number;
  pageCount: number;
  total: number;
  categories: SourceCategory[];
}

interface ApiVodResponse {
  list?: ApiSearchItem[];
  class?: unknown;
  page?: string | number;
  pagecount?: string | number;
  total?: string | number;
}

export function buildVodApiUrl(
  baseApi: string,
  params: Record<string, string | number | undefined>
): string {
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') {
      searchParams.set(key, String(value));
    }
  });
  const queryString = searchParams.toString();
  if (!queryString) {
    return baseApi;
  }
  const separator = getApiQuerySeparator(baseApi);
  return `${baseApi}${separator}${queryString}`;
}

function isM3u8PlayUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const withoutQuery = trimmed.split(/[?#]/)[0];
  return withoutQuery.toLowerCase().endsWith('.m3u8');
}

export function extractEpisodesFromVodPlayUrl(vodPlayUrl?: string): {
  episodes: string[];
  titles: string[];
} {
  let episodes: string[] = [];
  let titles: string[] = [];

  if (!vodPlayUrl) {
    return { episodes, titles };
  }

  // 先用 $$$ 分割不同播放组
  const vodPlayUrlArray = vodPlayUrl.split('$$$');
  vodPlayUrlArray.forEach((groupUrl: string) => {
    const matchEpisodes: string[] = [];
    const matchTitles: string[] = [];
    const titleUrlArray = groupUrl.split('#');
    titleUrlArray.forEach((titleUrl: string) => {
      const trimmedEntry = titleUrl.trim();
      if (!trimmedEntry) return;
      const dollarIdx = trimmedEntry.indexOf('$');
      if (dollarIdx >= 0) {
        const title = trimmedEntry.slice(0, dollarIdx).trim();
        const url = trimmedEntry.slice(dollarIdx + 1).trim();
        if (isM3u8PlayUrl(url)) {
          matchTitles.push(title || String(matchEpisodes.length + 1));
          matchEpisodes.push(url);
        }
      } else if (
        /^https?:\/\//i.test(trimmedEntry) &&
        isM3u8PlayUrl(trimmedEntry)
      ) {
        matchTitles.push(String(matchEpisodes.length + 1));
        matchEpisodes.push(trimmedEntry);
      }
    });
    if (matchEpisodes.length > episodes.length) {
      episodes = matchEpisodes;
      titles = matchTitles;
    }
  });

  return { episodes, titles };
}

export function parseApiVodItem(
  item: ApiSearchItem,
  apiSite: ApiSite
): SearchResult {
  const { episodes, titles } = extractEpisodesFromVodPlayUrl(item.vod_play_url);

  const subTitle = item.vod_sub ? cleanHtmlTags(item.vod_sub).trim() : '';

  return {
    id: String(item.vod_id ?? ''),
    title: (item.vod_name || '').trim().replace(/\s+/g, ' '),
    ...(subTitle ? { sub_title: subTitle } : {}),
    poster: item.vod_pic || '',
    episodes,
    episodes_titles: titles,
    source: apiSite.key,
    source_name: apiSite.name,
    class: item.vod_class,
    year: item.vod_year
      ? String(item.vod_year).match(/\d{4}/)?.[0] || ''
      : 'unknown',
    desc: cleanHtmlTags(item.vod_content || ''),
    type_name: item.type_name,
    douban_id: item.vod_douban_id,
  };
}

export function parseSourceCategories(rawClasses: unknown): SourceCategory[] {
  if (!Array.isArray(rawClasses)) {
    return [];
  }

  const seen = new Set<string>();
  const categories: SourceCategory[] = [];

  for (const entry of rawClasses) {
    if (!entry || typeof entry !== 'object') continue;
    const rawId = (entry as Record<string, unknown>).type_id;
    const rawName = (entry as Record<string, unknown>).type_name;
    const rawPid = (entry as Record<string, unknown>).type_pid;

    if (rawId === undefined || rawId === null || rawName === undefined || rawName === null) {
      continue;
    }

    const id = String(rawId).trim();
    const name = cleanHtmlTags(String(rawName)).trim();
    if (!id || !name || seen.has(id)) {
      continue;
    }

    seen.add(id);
    categories.push({
      id,
      name,
      pid:
        rawPid !== undefined && rawPid !== null
          ? String(rawPid).trim()
          : undefined,
    });
  }

  return categories;
}

/**
 * 通用的带二级缓存（L1 内存 + L2 边缘 Cache API）与健康度统计的搜索函数
 */
async function searchWithCache(
  apiSite: ApiSite,
  query: string,
  page: number,
  url: string,
  timeoutMs = 8000,
  signal?: AbortSignal
): Promise<{ results: SearchResult[]; pageCount?: number }> {
  if (signal?.aborted) {
    return { results: [] };
  }

  // 先查二级缓存（L1 内存 → L2 Cloudflare Cache API）
  const cached = await getCachedSearchPageAsync(apiSite.key, query, page);
  if (signal?.aborted) {
    return { results: [] };
  }
  if (cached) {
    if (cached.status === 'ok') {
      return { results: cached.data, pageCount: cached.pageCount };
    } else {
      return { results: [] };
    }
  }

  // 缓存未命中，发起网络请求（将超时与外部取消信号真正联动到 fetch）
  const linked = createLinkedAbortController(signal, timeoutMs);
  const startedAt = Date.now();

  try {
    const response = await fetch(url, {
      headers: API_CONFIG.search.headers,
      signal: linked.signal,
    });
    const latencyMs = Date.now() - startedAt;

    if (!response.ok) {
      recordSourceFailure(apiSite.key, 'http_error', latencyMs);
      if (response.status === 403) {
        await setCachedSearchPageAsync(
          apiSite.key,
          query,
          page,
          'forbidden',
          []
        );
      }
      return { results: [] };
    }

    const data = (await response.json()) as ApiVodResponse;
    recordSourceSuccess(apiSite.key, latencyMs);

    if (
      !data ||
      !data.list ||
      !Array.isArray(data.list) ||
      data.list.length === 0
    ) {
      // 空结果写入短期负缓存（5 分钟），避免反复请求未收录该片的源
      await setCachedSearchPageAsync(apiSite.key, query, page, 'empty', []);
      return { results: [] };
    }

    // 处理结果数据
    const allResults = data.list.map((item: ApiSearchItem) =>
      parseApiVodItem(item, apiSite)
    );

    // 过滤掉集数为 0 的结果
    const results = allResults.filter(
      (result: SearchResult) => result.episodes.length > 0
    );

    if (results.length === 0) {
      await setCachedSearchPageAsync(apiSite.key, query, page, 'empty', []);
      return { results: [] };
    }

    const pageCount = page === 1 ? Number(data.pagecount) || 1 : undefined;
    // 写入二级缓存（成功）
    await setCachedSearchPageAsync(
      apiSite.key,
      query,
      page,
      'ok',
      results,
      pageCount
    );
    return { results, pageCount };
  } catch (error: any) {
    const latencyMs = Date.now() - startedAt;
    // 仅当由本页超时或真实网络错误触发失败时计入健康度与负缓存，避免客户端主动断开误伤健康源
    const aborted =
      error?.name === 'AbortError' ||
      error?.code === 20 ||
      error?.message?.includes('aborted');
    if (aborted) {
      if (linked.didTimeout()) {
        recordSourceFailure(apiSite.key, 'timeout', latencyMs);
        await setCachedSearchPageAsync(apiSite.key, query, page, 'timeout', []);
      }
    } else if (!signal?.aborted) {
      recordSourceFailure(apiSite.key, 'network_error', latencyMs);
    }
    return { results: [] };
  } finally {
    linked.cleanup();
  }
}

/**
 * 轻量探测单个采集源的健康状态（供 Cron 定时基线探测使用）
 */
export async function probeSourceHealth(
  apiSite: ApiSite,
  timeoutMs = 3000
): Promise<{ ok: boolean; latencyMs: number }> {
  const url = buildVodApiUrl(apiSite.api, { ac: 'list' });
  const linked = createLinkedAbortController(undefined, timeoutMs);
  const startedAt = Date.now();

  try {
    const response = await fetch(url, {
      headers: API_CONFIG.search.headers,
      signal: linked.signal,
    });
    const latencyMs = Date.now() - startedAt;
    if (!response.ok) {
      recordSourceFailure(apiSite.key, 'http_error', latencyMs);
      return { ok: false, latencyMs };
    }
    // 校验返回为合法 JSON，排除被 Cloudflare 拦截页返回 200 HTML 的假阳性
    const data = (await response.json()) as ApiVodResponse;
    if (!data || typeof data !== 'object') {
      recordSourceFailure(apiSite.key, 'network_error', latencyMs);
      return { ok: false, latencyMs };
    }
    recordSourceSuccess(apiSite.key, latencyMs);
    return { ok: true, latencyMs };
  } catch {
    const latencyMs = Date.now() - startedAt;
    recordSourceFailure(
      apiSite.key,
      linked.didTimeout() ? 'timeout' : 'network_error',
      latencyMs
    );
    return { ok: false, latencyMs };
  } finally {
    linked.cleanup();
  }
}

export async function getSourceCategoriesFromApi(
  apiSite: ApiSite,
  timeoutMs = 8000
): Promise<SourceCategory[]> {
  const url = buildVodApiUrl(apiSite.api, { ac: 'list' });
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      headers: API_CONFIG.search.headers,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      return [];
    }

    const data = (await response.json()) as ApiVodResponse;
    return parseSourceCategories(data?.class);
  } catch {
    clearTimeout(timeoutId);
    return [];
  }
}

export async function browseFromApi(
  apiSite: ApiSite,
  options: {
    typeId?: string;
    page?: number;
    timeoutMs?: number;
  } = {}
): Promise<SourceBrowseResult> {
  const { typeId, page = 1, timeoutMs = 10000 } = options;
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const url = buildVodApiUrl(apiSite.api, {
    ac: 'videolist',
    t: typeId || undefined,
    pg: safePage,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      headers: API_CONFIG.search.headers,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`源站请求失败 (HTTP ${response.status})`);
    }

    const data = (await response.json()) as ApiVodResponse;
    if (!data || typeof data !== 'object') {
      throw new Error('源站返回数据格式无效');
    }

    const rawList: ApiSearchItem[] = Array.isArray(data.list) ? data.list : [];
    const parsedItems = rawList
      .map((item) => parseApiVodItem(item, apiSite))
      .filter(
        (result) =>
          Boolean(result.id && result.title) &&
          (result.episodes.length > 0 || Boolean(apiSite.detail))
      );

    const parsedPage = Number(data.page) || safePage;
    const parsedPageCount = Number(data.pagecount) || (rawList.length > 0 ? parsedPage : 0);
    const parsedTotal = Number(data.total) || parsedItems.length;

    return {
      items: parsedItems,
      page: parsedPage,
      pageCount: parsedPageCount,
      total: parsedTotal,
      categories: parseSourceCategories(data.class),
    };
  } catch (error: any) {
    clearTimeout(timeoutId);
    const aborted =
      error?.name === 'AbortError' ||
      error?.code === 20 ||
      error?.message?.includes('aborted');
    if (aborted) {
      throw new Error('源站响应超时，请稍后重试或切换其他片源');
    }
    throw error instanceof Error ? error : new Error('获取源站列表失败');
  }
}

export interface SearchFromApiOptions {
  maxPages?: number;
  exactTitle?: string;
  pageTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface DetailFromApiOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function searchFromApi(
  apiSite: ApiSite,
  query: string,
  options: SearchFromApiOptions = {}
): Promise<SearchResult[]> {
  try {
    const { maxPages, exactTitle, pageTimeoutMs = 8000, signal } = options;
    if (signal?.aborted) {
      return [];
    }

    const apiBaseUrl = apiSite.api;
    const separator = getApiQuerySeparator(apiBaseUrl);
    const searchPath = API_CONFIG.search.path.replace(/^\?/, separator);
    const apiUrl = apiBaseUrl + searchPath + encodeURIComponent(query);

    // 使用新的缓存搜索函数处理第一页
    const firstPageResult = await searchWithCache(
      apiSite,
      query,
      1,
      apiUrl,
      pageTimeoutMs,
      signal
    );
    const results = [...firstPageResult.results];
    const pageCountFromFirst = firstPageResult.pageCount;

    if (signal?.aborted) {
      return results;
    }

    // 精准标题模式：第 1 页已命中目标片名则立即早停，不再翻页
    if (exactTitle && hasExactTitleMatch(results, exactTitle)) {
      return results;
    }

    const maxSearchPages =
      maxPages !== undefined
        ? Math.max(1, Math.floor(maxPages))
        : (await getConfig()).SiteConfig.SearchDownstreamMaxPage;

    if (maxSearchPages <= 1) {
      return results;
    }

    // 获取总页数
    const pageCount = pageCountFromFirst || 1;
    // 确定需要获取的额外页数
    const pagesToFetch = Math.min(pageCount - 1, maxSearchPages - 1);

    // 如果有额外页数，顺序拉取该源后续分页（外层已按多源并发池执行，避免超过 Workers 6 并发连接上限）
    if (pagesToFetch > 0) {
      const pagePath = API_CONFIG.search.pagePath.replace(/^\?/, separator);
      for (let page = 2; page <= pagesToFetch + 1; page++) {
        if (signal?.aborted) {
          break;
        }
        const pageUrl =
          apiBaseUrl +
          pagePath
            .replace('{query}', encodeURIComponent(query))
            .replace('{page}', page.toString());

        const pageResult = await searchWithCache(
          apiSite,
          query,
          page,
          pageUrl,
          pageTimeoutMs,
          signal
        );
        if (pageResult.results.length > 0) {
          results.push(...pageResult.results);
          if (exactTitle && hasExactTitleMatch(pageResult.results, exactTitle)) {
            break;
          }
        }
      }
    }

    return results;
  } catch (error) {
    return [];
  }
}

// 匹配 m3u8 链接的正则
const M3U8_PATTERN = /(https?:\/\/[^"'\s]+?\.m3u8)/g;

async function getDetailFromJsonApi(
  apiSite: ApiSite,
  id: string,
  options: DetailFromApiOptions = {}
): Promise<SearchResult> {
  const { timeoutMs = 5000, signal } = options;
  const detailUrl = buildVodApiUrl(apiSite.api, { ac: 'videolist', ids: id });
  const linked = createLinkedAbortController(signal, timeoutMs);

  try {
    const response = await fetch(detailUrl, {
      headers: API_CONFIG.detail.headers,
      signal: linked.signal,
    });

    if (!response.ok) {
      throw new Error(`详情请求失败: ${response.status}`);
    }

    const data = (await response.json()) as ApiVodResponse;

    if (
      !data ||
      !data.list ||
      !Array.isArray(data.list) ||
      data.list.length === 0
    ) {
      throw new Error('获取到的详情内容无效');
    }

    const videoDetail = data.list[0];
    let { episodes, titles } = extractEpisodesFromVodPlayUrl(
      videoDetail.vod_play_url
    );

    // 如果播放源为空，则尝试从内容中解析 m3u8
    if (episodes.length === 0 && videoDetail.vod_content) {
      const matches = videoDetail.vod_content.match(M3U8_PATTERN) || [];
      episodes = matches.map((link: string) => link.replace(/^\$/, ''));
      titles = episodes.map((_, idx) => String(idx + 1));
    }

    const subTitle = videoDetail.vod_sub
      ? cleanHtmlTags(videoDetail.vod_sub).trim()
      : '';

    return {
      id: id.toString(),
      title: (videoDetail.vod_name || '').trim().replace(/\s+/g, ' '),
      ...(subTitle ? { sub_title: subTitle } : {}),
      poster: videoDetail.vod_pic || '',
      episodes,
      episodes_titles: titles,
      source: apiSite.key,
      source_name: apiSite.name,
      class: videoDetail.vod_class,
      year: videoDetail.vod_year
        ? String(videoDetail.vod_year).match(/\d{4}/)?.[0] || ''
        : 'unknown',
      desc: cleanHtmlTags(videoDetail.vod_content || ''),
      type_name: videoDetail.type_name,
      douban_id: videoDetail.vod_douban_id,
    };
  } finally {
    linked.cleanup();
  }
}

export async function getDetailFromApi(
  apiSite: ApiSite,
  id: string,
  options: DetailFromApiOptions = {}
): Promise<SearchResult> {
  const { timeoutMs = 5000, signal } = options;

  if (!apiSite.api && apiSite.detail) {
    return handleSpecialSourceDetail(id, apiSite, {
      timeoutMs: Math.max(timeoutMs, 6000),
      signal,
    });
  }

  let jsonFallbackResult: SearchResult | null = null;
  let jsonError: unknown = null;

  // 优先走标准苹果 CMS JSON 接口（快速且保留完整剧集标题与元信息）
  if (apiSite.api) {
    try {
      const detail = await getDetailFromJsonApi(apiSite, id, {
        timeoutMs,
        signal,
      });
      if (detail.episodes.length > 0 || !apiSite.detail) {
        return detail;
      }
      jsonFallbackResult = detail;
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      jsonError = error;
    }
  }

  // JSON 接口失败或未解析出 m3u8 且源站配置了 detail 页面时，回退到 HTML 抓取
  if (apiSite.detail) {
    try {
      const specialDetail = await handleSpecialSourceDetail(id, apiSite, {
        timeoutMs: Math.max(timeoutMs, 6000),
        signal,
      });
      if (specialDetail.episodes.length > 0 || !jsonFallbackResult) {
        return specialDetail;
      }
      return jsonFallbackResult;
    } catch (specialError) {
      if (jsonFallbackResult) {
        return jsonFallbackResult;
      }
      throw specialError;
    }
  }

  throw jsonError instanceof Error ? jsonError : new Error('获取视频详情失败');
}

async function handleSpecialSourceDetail(
  id: string,
  apiSite: ApiSite,
  options: DetailFromApiOptions = {}
): Promise<SearchResult> {
  const { timeoutMs = 6000, signal } = options;
  const detailUrl = `${apiSite.detail}/index.php/vod/detail/id/${id}.html`;
  const linked = createLinkedAbortController(signal, timeoutMs);

  let html: string;
  try {
    const response = await fetch(detailUrl, {
      headers: API_CONFIG.detail.headers,
      signal: linked.signal,
    });

    if (!response.ok) {
      throw new Error(`详情页请求失败: ${response.status}`);
    }

    html = await response.text();
  } finally {
    linked.cleanup();
  }
  let matches: string[] = [];

  if (apiSite.key === 'ffzy') {
    const ffzyPattern =
      /\$(https?:\/\/[^"'\s]+?\/\d{8}\/\d+_[a-f0-9]+\/index\.m3u8)/g;
    matches = html.match(ffzyPattern) || [];
  }

  if (matches.length === 0) {
    const generalPattern = /\$(https?:\/\/[^"'\s]+?\.m3u8)/g;
    matches = html.match(generalPattern) || [];
  }

  // 去重并清理链接前缀
  matches = Array.from(new Set(matches)).map((link: string) => {
    link = link.substring(1); // 去掉开头的 $
    const parenIndex = link.indexOf('(');
    return parenIndex > 0 ? link.substring(0, parenIndex) : link;
  });

  // 根据 matches 数量生成剧集标题
  const episodes_titles = Array.from({ length: matches.length }, (_, i) =>
    (i + 1).toString()
  );

  // 提取标题
  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const titleText = titleMatch ? titleMatch[1].trim() : '';

  // 提取描述
  const descMatch = html.match(
    /<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/
  );
  const descText = descMatch ? cleanHtmlTags(descMatch[1]) : '';

  // 提取封面
  const coverMatch = html.match(/(https?:\/\/[^"'\s]+?\.jpg)/g);
  const coverUrl = coverMatch ? coverMatch[0].trim() : '';

  // 提取年份
  const yearMatch = html.match(/>(\d{4})</);
  const yearText = yearMatch ? yearMatch[1] : 'unknown';

  return {
    id,
    title: titleText,
    poster: coverUrl,
    episodes: matches,
    episodes_titles,
    source: apiSite.key,
    source_name: apiSite.name,
    class: '',
    year: yearText,
    desc: descText,
    type_name: '',
    douban_id: 0,
  };
}
