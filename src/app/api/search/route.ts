/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { runWithConcurrency } from '@/lib/concurrency';
import { getAvailableApiSites, getCacheTime, getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import {
  createLinkedAbortController,
  parseShardParams,
  PLAY_SEARCH_DEFAULTS,
  selectSearchSites,
  selectShardSites,
} from '@/lib/play-search';
import {
  ensureHealthSnapshotLoaded,
  maybePersistHealthSnapshot,
  sortSitesByHealth,
} from '@/lib/source-health';
import { recordTitleSignalsInBackground } from '@/lib/title-index/runtime';
import { createSearchTitleCollector } from '@/lib/title-index/signals';
import { isYellowType } from '@/lib/yellow';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');
  const mode = searchParams.get('mode');
  const exactTitle = searchParams.get('exactTitle') || undefined;
  const isPlayMode = mode === 'play';

  if (!query) {
    const cacheTime = await getCacheTime();
    return NextResponse.json(
      { results: [] },
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Netlify-Vary': 'query',
        },
      }
    );
  }

  const [config, allApiSites] = await Promise.all([
    getConfig(),
    getAvailableApiSites(authInfo.username),
    ensureHealthSnapshotLoaded(),
  ]);
  const disableYellowFilter = Boolean(config.SiteConfig.DisableYellowFilter);
  const yellowFilteredSites = selectSearchSites(
    allApiSites,
    disableYellowFilter
  );
  const { sites: healthSortedSites } = sortSitesByHealth(yellowFilteredSites, {
    skipCircuitBroken: isPlayMode,
  });
  const { shardIndex, totalShards } = parseShardParams(searchParams);
  const apiSites = selectShardSites(healthSortedSites, shardIndex, totalShards);

  const maxPages = isPlayMode ? PLAY_SEARCH_DEFAULTS.MAX_PAGES : undefined;
  const pageTimeoutMs = isPlayMode
    ? PLAY_SEARCH_DEFAULTS.PAGE_TIMEOUT_MS
    : 8000;
  const sourceTimeoutMs = isPlayMode
    ? PLAY_SEARCH_DEFAULTS.SOURCE_TIMEOUT_MS
    : PLAY_SEARCH_DEFAULTS.DEFAULT_SOURCE_TIMEOUT_MS;
  const searchExactTitle = exactTitle || (isPlayMode ? query : undefined);

  // 使用受控并发池避免在 Workers 中触发同时出站连接上限（6）
  const searchTasks = apiSites.map((site) => async () => {
    if (request.signal.aborted) return [];
    const linked = createLinkedAbortController(request.signal, sourceTimeoutMs);
    try {
      const results = await searchFromApi(site, query, {
        maxPages,
        exactTitle: searchExactTitle,
        pageTimeoutMs,
        signal: linked.signal,
      });
      if (linked.didTimeout()) {
        console.warn(`搜索超时 ${site.name}`);
        return [];
      }
      return results;
    } catch (err: any) {
      console.warn(`搜索失败 ${site.name}:`, err?.message || err);
      return [];
    } finally {
      linked.cleanup();
    }
  });

  try {
    const successResults = await runWithConcurrency(searchTasks, 4);
    maybePersistHealthSnapshot();

    // 片名异步写入拼音索引，不拖慢响应
    const titleCollector = createSearchTitleCollector(query);
    successResults.forEach((siteResults) => titleCollector.add(siteResults));
    recordTitleSignalsInBackground(titleCollector.signals(), 'search');

    let flattenedResults = successResults.flat();
    if (!disableYellowFilter) {
      flattenedResults = flattenedResults.filter(
        (result) => !isYellowType(result.type_name)
      );
    }
    const cacheTime = await getCacheTime();

    if (flattenedResults.length === 0) {
      // no cache if empty
      return NextResponse.json({ results: [] }, { status: 200 });
    }

    return NextResponse.json(
      { results: flattenedResults },
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Netlify-Vary': 'query',
        },
      }
    );
  } catch (error) {
    return NextResponse.json({ error: '搜索失败' }, { status: 500 });
  }
}
