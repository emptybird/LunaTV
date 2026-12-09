/* eslint-disable no-console,@typescript-eslint/no-explicit-any */

import * as nextServer from 'next/server';
import { NextRequest, NextResponse } from 'next/server';

import { runWithConcurrency } from '@/lib/concurrency';
import { getConfig, refineConfig } from '@/lib/config';
import { db } from '@/lib/db';
import { probeSourceHealth } from '@/lib/downstream';
import { fetchVideoDetail } from '@/lib/fetchVideoDetail';
import { refreshLiveChannels } from '@/lib/live';
import { selectSearchSites } from '@/lib/play-search';
import {
  ensureHealthSnapshotLoaded,
  saveHealthSnapshotToDb,
} from '@/lib/source-health';
import { runTitleIndexMaintenance } from '@/lib/title-index/maintenance';
import { getTitleIndexDb } from '@/lib/title-index/runtime';
import { refreshTitleIndexFromSources } from '@/lib/title-index/sources';
import { SearchResult } from '@/lib/types';

export const runtime = 'nodejs';

// 最小执行间隔：该任务会遍历所有用户的播放记录/收藏并请求上游，
// 频繁触发会造成资源浪费，这里做一层节流与互斥，避免任务堆叠
const MIN_INTERVAL_MS = 5 * 60 * 1000;
let runningJob: Promise<void> | null = null;
let lastRunAt = 0;

export async function GET(request: NextRequest) {
  console.log(request.url);
  try {
    console.log('Cron job triggered:', new Date().toISOString());

    const { searchParams } = new URL(request.url);
    const isSyncCron =
      searchParams.get('sync') === '1' ||
      Boolean(request.headers.get('x-cloudflare-cron'));

    // Cloudflare Cron Trigger（经由 worker/index.ts scheduled()）直接同步等待完成
    if (isSyncCron) {
      await cronJob();
      return NextResponse.json({
        success: true,
        message: 'Cron job completed',
        timestamp: new Date().toISOString(),
      });
    }

    if (runningJob) {
      return NextResponse.json({
        success: true,
        message: 'Cron job already running, skipped',
        timestamp: new Date().toISOString(),
      });
    }

    const now = Date.now();
    if (now - lastRunAt < MIN_INTERVAL_MS) {
      return NextResponse.json({
        success: true,
        message: 'Cron job skipped, triggered too frequently',
        timestamp: new Date().toISOString(),
      });
    }

    lastRunAt = now;
    const execute = async () => {
      runningJob = cronJob()
        .catch((err) => {
          console.error('Cron job failed:', err);
        })
        .finally(() => {
          runningJob = null;
        });
      await runningJob;
    };

    // 使用 next/server 的 after()（vinext / Next 15+ 支持）将后台任务绑定到 Workers waitUntil，避免响应返回后被中止
    const scheduleAfter = (
      nextServer as unknown as {
        after?: (task: () => void | Promise<void>) => void;
      }
    ).after;
    if (typeof scheduleAfter === 'function') {
      scheduleAfter(execute);
    } else {
      await execute();
    }

    return NextResponse.json({
      success: true,
      message: 'Cron job scheduled successfully',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Cron job failed:', error);

    return NextResponse.json(
      {
        success: false,
        message: 'Cron job failed',
        error: error instanceof Error ? error.message : 'Unknown error',
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}

async function cronJob() {
  await refreshConfig();
  await refreshAllLiveChannels();
  await refreshSourceHealth();
  await refreshRecordAndFavorites();
  await refreshTitleIndex();
}

async function refreshTitleIndex() {
  const titleIndexDb = getTitleIndexDb();
  if (!titleIndexDb) {
    console.log('跳过片名索引：未绑定 D1');
    return;
  }
  // 维护失败不影响热榜刷新，没写版本号，下一次 cron 会重试
  try {
    const maintenance = await runTitleIndexMaintenance(titleIndexDb);
    if (maintenance.ran) {
      console.log(
        `片名索引维护完成(${maintenance.version}): 整理旧片名 ${maintenance.renamed} 个，导入种子 ${maintenance.seeded} 个`
      );
    }
  } catch (err) {
    console.error('片名索引维护失败:', err);
  }

  try {
    const summary = await refreshTitleIndexFromSources(titleIndexDb);
    console.log(
      `片名索引刷新完成: 豆瓣 ${summary.douban} 条、新番 ${summary.bangumi} 条、看过 ${summary.watched} 条，写入 ${summary.written} 个片名`
    );
  } catch (err) {
    console.error('片名索引刷新失败:', err);
  }
}

async function refreshSourceHealth() {
  try {
    const config = await getConfig();
    await ensureHealthSnapshotLoaded();

    const enabledSites = (config.SourceConfig || []).filter(
      (site) => !site.disabled
    );
    // 优先探测常规影视源，上限 30 个以控制单次 Cron 子请求配额
    const targetSites = selectSearchSites(
      enabledSites,
      Boolean(config.SiteConfig.DisableYellowFilter)
    ).slice(0, 30);

    if (targetSites.length === 0) return;

    let healthy = 0;
    const tasks = targetSites.map((site) => async () => {
      const res = await probeSourceHealth(site, 3000);
      if (res.ok) healthy += 1;
    });

    await runWithConcurrency(tasks, 4);
    await saveHealthSnapshotToDb();
    console.log(
      `采集源健康探测完成: ${healthy}/${targetSites.length} 个源正常响应`
    );
  } catch (err) {
    console.error('采集源健康探测失败:', err);
  }
}

async function refreshAllLiveChannels() {
  const config = await getConfig();

  // 受控并发刷新启用的直播源（避免触碰 Workers 并发出站连接限制）
  const refreshTasks = (config.LiveConfig || [])
    .filter((liveInfo) => !liveInfo.disabled)
    .map((liveInfo) => async () => {
      try {
        const nums = await refreshLiveChannels(liveInfo);
        liveInfo.channelNumber = nums;
      } catch (error) {
        console.error(
          `刷新直播源失败 [${liveInfo.name || liveInfo.key}]:`,
          error
        );
        liveInfo.channelNumber = 0;
      }
    });

  await runWithConcurrency(refreshTasks, 2);

  // 保存配置
  await db.saveAdminConfig(config);
}

async function refreshConfig() {
  let config = await getConfig();
  if (config && config.ConfigSubscribtion && config.ConfigSubscribtion.URL && config.ConfigSubscribtion.AutoUpdate) {
    try {
      const response = await fetch(config.ConfigSubscribtion.URL);

      if (!response.ok) {
        throw new Error(`请求失败: ${response.status} ${response.statusText}`);
      }

      const configContent = await response.text();

      // 对 configContent 进行 base58 解码
      let decodedContent;
      try {
        const bs58 = (await import('bs58')).default;
        const decodedBytes = bs58.decode(configContent);
        decodedContent = new TextDecoder().decode(decodedBytes);
      } catch (decodeError) {
        console.warn('Base58 解码失败:', decodeError);
        throw decodeError;
      }

      try {
        JSON.parse(decodedContent);
      } catch (e) {
        throw new Error('配置文件格式错误，请检查 JSON 语法');
      }
      config.ConfigFile = decodedContent;
      config.ConfigSubscribtion.LastCheck = new Date().toISOString();
      config = refineConfig(config);
      await db.saveAdminConfig(config);
    } catch (e) {
      console.error('刷新配置失败:', e);
    }
  } else {
    console.log('跳过刷新：未配置订阅地址或自动更新');
  }
}

async function refreshRecordAndFavorites() {
  try {
    const users = await db.getAllUsers();
    if (process.env.USERNAME && !users.includes(process.env.USERNAME)) {
      users.push(process.env.USERNAME);
    }
    // 函数级缓存：key 为 `${source}+${id}`，值为 Promise<VideoDetail | null>
    const detailCache = new Map<string, Promise<SearchResult | null>>();

    // 获取详情 Promise（带缓存和错误处理）
    const getDetail = async (
      source: string,
      id: string,
      fallbackTitle: string
    ): Promise<SearchResult | null> => {
      const key = `${source}+${id}`;
      let promise = detailCache.get(key);
      if (!promise) {
        promise = fetchVideoDetail({
          source,
          id,
          fallbackTitle: fallbackTitle.trim(),
        })
          .then((detail) => {
            const successPromise = Promise.resolve(detail);
            detailCache.set(key, successPromise);
            return detail;
          })
          .catch((err) => {
            console.error(`获取视频详情失败 (${source}+${id}):`, err);
            return null;
          });
        detailCache.set(key, promise);
      }
      return promise;
    };

    // 处理单个用户的播放记录和收藏
    const processUser = async (user: string) => {
      console.log(`开始处理用户: ${user}`);

      // 播放记录
      try {
        const playRecords = await db.getAllPlayRecords(user);
        const entries = Object.entries(playRecords);
        const totalRecords = entries.length;
        let processedRecords = 0;

        const tasks = entries.map(([key, record]) => async () => {
          try {
            const [source, id] = key.split('+');
            if (!source || !id) {
              console.warn(`跳过无效的播放记录键: ${key}`);
              return;
            }

            const detail = await getDetail(source, id, record.title);
            if (!detail) {
              console.warn(`跳过无法获取详情的播放记录: ${key}`);
              return;
            }

            const episodeCount = detail.episodes?.length || 0;
            if (episodeCount > 0 && episodeCount !== record.total_episodes) {
              await db.savePlayRecord(user, source, id, {
                title: detail.title || record.title,
                source_name: record.source_name,
                cover: detail.poster || record.cover,
                index: record.index,
                total_episodes: episodeCount,
                play_time: record.play_time,
                year: detail.year || record.year,
                total_time: record.total_time,
                save_time: record.save_time,
                search_title: record.search_title,
              });
              console.log(
                `更新播放记录: ${record.title} (${record.total_episodes} -> ${episodeCount})`
              );
            }

            processedRecords++;
          } catch (err) {
            console.error(`处理播放记录失败 (${key}):`, err);
          }
        });

        await runWithConcurrency(tasks, 2);
        console.log(`播放记录处理完成: ${processedRecords}/${totalRecords}`);
      } catch (err) {
        console.error(`获取用户播放记录失败 (${user}):`, err);
      }

      // 收藏
      try {
        let favorites = await db.getAllFavorites(user);
        favorites = Object.fromEntries(
          Object.entries(favorites).filter(([_, fav]) => fav.origin !== 'live')
        );
        const favEntries = Object.entries(favorites);
        const totalFavorites = favEntries.length;
        let processedFavorites = 0;

        const tasks = favEntries.map(([key, fav]) => async () => {
          try {
            const [source, id] = key.split('+');
            if (!source || !id) {
              console.warn(`跳过无效的收藏键: ${key}`);
              return;
            }

            const favDetail = await getDetail(source, id, fav.title);
            if (!favDetail) {
              console.warn(`跳过无法获取详情的收藏: ${key}`);
              return;
            }

            const favEpisodeCount = favDetail.episodes?.length || 0;
            if (favEpisodeCount > 0 && favEpisodeCount !== fav.total_episodes) {
              await db.saveFavorite(user, source, id, {
                title: favDetail.title || fav.title,
                source_name: fav.source_name,
                cover: favDetail.poster || fav.cover,
                year: favDetail.year || fav.year,
                total_episodes: favEpisodeCount,
                save_time: fav.save_time,
                search_title: fav.search_title,
              });
              console.log(
                `更新收藏: ${fav.title} (${fav.total_episodes} -> ${favEpisodeCount})`
              );
            }

            processedFavorites++;
          } catch (err) {
            console.error(`处理收藏失败 (${key}):`, err);
          }
        });

        await runWithConcurrency(tasks, 2);
        console.log(`收藏处理完成: ${processedFavorites}/${totalFavorites}`);
      } catch (err) {
        console.error(`获取用户收藏失败 (${user}):`, err);
      }
    };

    // 用户间并发处理（2 用户 × 2 记录 = 最多 4 个并发出站连接，兼容 Workers 6 连接上限）
    const userTasks = users.map((user) => () => processUser(user));
    await runWithConcurrency(userTasks, 2);

    console.log('刷新播放记录/收藏任务完成');
  } catch (err) {
    console.error('刷新播放记录/收藏任务启动失败', err);
  }
}
