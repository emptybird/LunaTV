/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { runWithConcurrency } from '@/lib/concurrency';
import { getAvailableApiSites, getConfig } from '@/lib/config';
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
import { deferTitleSignals } from '@/lib/title-index/runtime';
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
    return new Response(
      JSON.stringify({ error: '搜索关键词不能为空' }),
      {
        status: 400,
        headers: {
          'Content-Type': 'application/json',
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
  // 1. 黄反前置裁剪 + 常规源优先
  const yellowFilteredSites = selectSearchSites(
    allApiSites,
    disableYellowFilter
  );
  // 2. 按健康度与响应速度排序（播放模式跳过连续超时处于冷却期的死源）
  const { sites: healthSortedSites } = sortSitesByHealth(yellowFilteredSites, {
    skipCircuitBroken: isPlayMode,
  });
  // 3. 若客户端启用分片并发，按轮询交错切分站点，保证每个分片首波均命中快源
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

  // 共享状态与真中止控制器（客户端断开时同步 abort 所有在途上游请求）
  let streamClosed = false;
  const streamAbortController = new AbortController();
  const closeAndAbort = () => {
    streamClosed = true;
    if (!streamAbortController.signal.aborted) {
      streamAbortController.abort();
    }
  };

  if (request.signal.aborted) {
    closeAndAbort();
  } else {
    request.signal.addEventListener('abort', closeAndAbort, { once: true });
  }

  // 片名索引：请求开始时占住 waitUntil，流结束（含客户端提前断开）时交出收集到的片名
  const titleCollector = createSearchTitleCollector(query);
  const submitTitleSignals = deferTitleSignals('search/ws');

  // 创建可读流
  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();

      // 辅助函数：安全地向控制器写入数据
      const safeEnqueue = (data: Uint8Array) => {
        try {
          if (
            streamClosed ||
            (!controller.desiredSize && controller.desiredSize !== 0)
          ) {
            // 流已标记为关闭或控制器已关闭
            return false;
          }
          controller.enqueue(data);
          return true;
        } catch (error) {
          // 控制器已关闭或出现其他错误
          console.warn('Failed to enqueue data:', error);
          closeAndAbort();
          return false;
        }
      };

      try {
        // 发送开始事件
        const startEvent = `data: ${JSON.stringify({
          type: 'start',
          query,
          totalSources: apiSites.length,
          timestamp: Date.now(),
        })}\n\n`;

        if (!safeEnqueue(encoder.encode(startEvent))) {
          return; // 连接已关闭，提前退出
        }

        // 记录已完成的源数量
        let completedSources = 0;
        const allResults: any[] = [];

        // 为每个源创建受控并发搜索任务（最多 4 并发，避免触碰 Workers 6 连接限制）
        const searchTasks = apiSites.map((site) => async () => {
          if (streamClosed || streamAbortController.signal.aborted) return;

          const linked = createLinkedAbortController(
            streamAbortController.signal,
            sourceTimeoutMs
          );
          try {
            const results = await searchFromApi(site, query, {
              maxPages,
              exactTitle: searchExactTitle,
              pageTimeoutMs,
              signal: linked.signal,
            });

            if (streamClosed || streamAbortController.signal.aborted) return;
            if (linked.didTimeout()) {
              throw new Error(`${site.name} timeout`);
            }

            // 过滤黄色内容
            let filteredResults = results;
            if (!disableYellowFilter) {
              filteredResults = results.filter(
                (result) => !isYellowType(result.type_name)
              );
            }

            // 发送该源的搜索结果
            completedSources++;

            if (!streamClosed) {
              const sourceEvent = `data: ${JSON.stringify({
                type: 'source_result',
                source: site.key,
                sourceName: site.name,
                results: filteredResults,
                timestamp: Date.now(),
              })}\n\n`;

              if (!safeEnqueue(encoder.encode(sourceEvent))) {
                closeAndAbort();
                return; // 连接已关闭，停止处理
              }
            }

            if (filteredResults.length > 0) {
              allResults.push(...filteredResults);
              titleCollector.add(filteredResults);
            }
          } catch (error) {
            if (streamClosed || streamAbortController.signal.aborted) return;
            console.warn(`搜索失败 ${site.name}:`, error);

            // 发送源错误事件
            completedSources++;

            if (!streamClosed) {
              const errorEvent = `data: ${JSON.stringify({
                type: 'source_error',
                source: site.key,
                sourceName: site.name,
                error: error instanceof Error ? error.message : '搜索失败',
                timestamp: Date.now(),
              })}\n\n`;

              if (!safeEnqueue(encoder.encode(errorEvent))) {
                closeAndAbort();
                return; // 连接已关闭，停止处理
              }
            }
          } finally {
            linked.cleanup();
          }
        });

        // 按受控并发执行所有源搜索
        await runWithConcurrency(searchTasks, 4);
        maybePersistHealthSnapshot();

        if (!streamClosed) {
          const completeEvent = `data: ${JSON.stringify({
            type: 'complete',
            totalResults: allResults.length,
            completedSources,
            timestamp: Date.now(),
          })}\n\n`;

          if (safeEnqueue(encoder.encode(completeEvent))) {
            try {
              controller.close();
            } catch (error) {
              console.warn('Failed to close controller:', error);
            }
          }
        }
      } finally {
        request.signal.removeEventListener('abort', closeAndAbort);
        submitTitleSignals(titleCollector.signals());
      }
    },

    cancel() {
      // 客户端断开连接时，标记流已关闭并中止所有在途上游请求
      closeAndAbort();
      request.signal.removeEventListener('abort', closeAndAbort);
      console.log('Client disconnected, cancelling search stream');
    },
  });

  // 返回流式响应
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
