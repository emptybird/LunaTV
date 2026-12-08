/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

import Hls from 'hls.js';
import { Heart } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

import Artplayer from '@/lib/artplayer';
import {
  deleteFavorite,
  deletePlayRecord,
  deleteSkipConfig,
  generateStorageKey,
  getAllPlayRecords,
  getSkipConfig,
  isFavorited,
  saveFavorite,
  savePlayRecord,
  saveSkipConfig,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  consumeProbedSegment,
  getProbedManifest,
} from '@/lib/hls-probe-cache';
import {
  buildFallbackSearchQueries,
  filterMatchingPlaySources,
  mergeUniqueSources,
  PLAY_SEARCH_DEFAULTS,
} from '@/lib/play-search';
import {
  calculateSourceCompositeScore,
  isFastHighQualityResult,
  parseSpeedKBps,
  sortAvailableSourcesForDisplay,
  SourceVideoInfo,
} from '@/lib/source-ranking';
import { SearchResult } from '@/lib/types';
import { getVideoResolutionFromM3u8, processImageUrl } from '@/lib/utils';

import EpisodeSelector from '@/components/EpisodeSelector';
import PageLayout from '@/components/PageLayout';

// 扩展 HTMLVideoElement 类型以支持 hls 属性
declare global {
  interface HTMLVideoElement {
    hls?: any;
  }
}

// Wake Lock API 类型声明
interface WakeLockSentinel {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

function PlayPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // -----------------------------------------------------------------------------
  // 状态变量（State）
  // -----------------------------------------------------------------------------
  const [loading, setLoading] = useState(true);
  const [loadingStage, setLoadingStage] = useState<
    'searching' | 'preferring' | 'fetching' | 'ready'
  >('searching');
  const [loadingMessage, setLoadingMessage] = useState('正在搜索播放源...');
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SearchResult | null>(null);

  // 收藏状态
  const [favorited, setFavorited] = useState(false);

  // 跳过片头片尾配置
  const [skipConfig, setSkipConfig] = useState<{
    enable: boolean;
    intro_time: number;
    outro_time: number;
  }>({
    enable: false,
    intro_time: 0,
    outro_time: 0,
  });
  const skipConfigRef = useRef(skipConfig);
  useEffect(() => {
    skipConfigRef.current = skipConfig;
  }, [
    skipConfig,
    skipConfig.enable,
    skipConfig.intro_time,
    skipConfig.outro_time,
  ]);

  // 跳过检查的时间间隔控制
  const lastSkipCheckRef = useRef(0);

  // 去广告开关（从 localStorage 继承，默认 true）
  const [blockAdEnabled, setBlockAdEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const v = localStorage.getItem('enable_blockad');
      if (v !== null) return v === 'true';
    }
    return true;
  });
  const blockAdEnabledRef = useRef(blockAdEnabled);
  useEffect(() => {
    blockAdEnabledRef.current = blockAdEnabled;
  }, [blockAdEnabled]);

  // 视频基本信息
  const [videoTitle, setVideoTitle] = useState(searchParams.get('title') || '');
  const [videoYear, setVideoYear] = useState(searchParams.get('year') || '');
  const [videoCover, setVideoCover] = useState('');
  const [videoDoubanId, setVideoDoubanId] = useState(0);
  // 当前源和ID
  const [currentSource, setCurrentSource] = useState(
    searchParams.get('source') || ''
  );
  const [currentId, setCurrentId] = useState(searchParams.get('id') || '');

  // 搜索所需信息
  const [searchTitle] = useState(searchParams.get('stitle') || '');
  const [searchType] = useState(searchParams.get('stype') || '');
  const [altTitle] = useState(searchParams.get('atitle') || '');

  // 是否需要优选
  const [needPrefer, setNeedPrefer] = useState(
    searchParams.get('prefer') === 'true'
  );
  const needPreferRef = useRef(needPrefer);
  useEffect(() => {
    needPreferRef.current = needPrefer;
  }, [needPrefer]);
  // 集数相关
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState(0);

  const currentSourceRef = useRef(currentSource);
  const currentIdRef = useRef(currentId);
  const videoTitleRef = useRef(videoTitle);
  const videoYearRef = useRef(videoYear);
  const detailRef = useRef<SearchResult | null>(detail);
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);

  // 同步最新值到 refs
  useEffect(() => {
    currentSourceRef.current = currentSource;
    currentIdRef.current = currentId;
    detailRef.current = detail;
    currentEpisodeIndexRef.current = currentEpisodeIndex;
    videoTitleRef.current = videoTitle;
    videoYearRef.current = videoYear;
  }, [
    currentSource,
    currentId,
    detail,
    currentEpisodeIndex,
    videoTitle,
    videoYear,
  ]);

  // 视频播放地址
  const [videoUrl, setVideoUrl] = useState('');

  // 总集数
  const totalEpisodes = detail?.episodes?.length || 0;

  // 用于记录是否需要在播放器 ready 后跳转到指定进度
  const resumeTimeRef = useRef<number | null>(null);
  // 上次使用的音量，默认 0.7
  const lastVolumeRef = useRef<number>(0.7);
  // 上次使用的播放速率，默认 1.0
  const lastPlaybackRateRef = useRef<number>(1.0);

  // 换源相关状态
  const [availableSources, setAvailableSources] = useState<SearchResult[]>([]);
  const [sourceSearchLoading, setSourceSearchLoading] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(
    null
  );
  const availableSourcesRef = useRef<SearchResult[]>(availableSources);
  const sourceSearchLoadingRef = useRef<boolean>(sourceSearchLoading);
  const videoUrlRef = useRef<string>(videoUrl);

  useEffect(() => {
    availableSourcesRef.current = availableSources;
  }, [availableSources]);

  useEffect(() => {
    sourceSearchLoadingRef.current = sourceSearchLoading;
  }, [sourceSearchLoading]);

  useEffect(() => {
    videoUrlRef.current = videoUrl;
  }, [videoUrl]);

  // 优选和测速开关
  const [optimizationEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('enableOptimization');
      if (saved !== null) {
        try {
          return JSON.parse(saved);
        } catch {
          /* ignore */
        }
      }
    }
    return true;
  });

  // 保存优选时的测速结果，避免EpisodeSelector重复测速
  const [precomputedVideoInfo, setPrecomputedVideoInfo] = useState<
    Map<string, SourceVideoInfo>
  >(new Map());
  const precomputedVideoInfoRef = useRef<Map<string, SourceVideoInfo>>(
    precomputedVideoInfo
  );
  useEffect(() => {
    precomputedVideoInfoRef.current = precomputedVideoInfo;
  }, [precomputedVideoInfo]);

  // 折叠状态（仅在 lg 及以上屏幕有效）
  const [isEpisodeSelectorCollapsed, setIsEpisodeSelectorCollapsed] =
    useState(false);

  // 换源与起播加载状态、自动容灾切换状态
  const [isVideoLoading, setIsVideoLoading] = useState(true);
  const [videoLoadingStage, setVideoLoadingStage] = useState<
    'initing' | 'sourceChanging'
  >('initing');
  const [videoLoadingMessage, setVideoLoadingMessage] = useState<string>('');
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [playbackReloadNonce, setPlaybackReloadNonce] = useState(0);

  const failedVideoUrlsRef = useRef<Set<string>>(new Set());
  const autoFailoverCountRef = useRef<number>(0);
  const waitingForFailoverRef = useRef<boolean>(false);
  const startupWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const MAX_AUTO_FAILOVERS = 3;
  const PLAYBACK_STARTUP_WATCHDOG_MS = 10000;

  const clearStartupWatchdog = () => {
    if (startupWatchdogRef.current !== null) {
      clearTimeout(startupWatchdogRef.current);
      startupWatchdogRef.current = null;
    }
  };

  const commitSourceVideoInfo = (sourceKey: string, info: SourceVideoInfo) => {
    setPrecomputedVideoInfo((prev) => {
      const next = new Map(prev);
      next.set(sourceKey, info);
      precomputedVideoInfoRef.current = next;
      return next;
    });
  };

  // 播放进度保存相关
  const saveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastSaveTimeRef = useRef<number>(0);

  const artPlayerRef = useRef<any>(null);
  const artRef = useRef<HTMLDivElement | null>(null);

  // Wake Lock 相关
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  // -----------------------------------------------------------------------------
  // 工具函数（Utils）
  // -----------------------------------------------------------------------------

  // 播放源优选函数（支持高速高画质源早退定标，无需苦等慢/坏源超时）
  const preferBestSource = async (
    sources: SearchResult[],
    targetEpisodeIndex = 0
  ): Promise<{ source: SearchResult; verified: boolean }> => {
    if (sources.length <= 1) return { source: sources[0], verified: false };

    const MAX_CONCURRENT_TEST = 4;
    const settledResults: Array<
      | { status: 'pending' }
      | { status: 'ok'; source: SearchResult; testResult: SourceVideoInfo }
      | { status: 'error'; source: SearchResult }
    > = sources.map(() => ({ status: 'pending' }));

    let settledCount = 0;
    let decided = false;
    let fastWinTimer: ReturnType<typeof setTimeout> | null = null;

    const pickWinner = (): { source: SearchResult; verified: boolean } => {
      const successfulResults = settledResults.filter(
        (
          item
        ): item is {
          status: 'ok';
          source: SearchResult;
          testResult: SourceVideoInfo;
        } => item.status === 'ok'
      );

      if (successfulResults.length === 0) {
        console.warn('当前批次播放源测速均失败，将回退或等待其他可用源');
        return { source: sources[0], verified: false };
      }

      const validSpeeds = successfulResults
        .map((result) => parseSpeedKBps(result.testResult.loadSpeed))
        .filter((speed) => speed > 0);
      const maxSpeed = validSpeeds.length > 0 ? Math.max(...validSpeeds) : 1024;

      const validPings = successfulResults
        .map((result) => result.testResult.pingTime)
        .filter((ping) => ping > 0);
      const minPing = validPings.length > 0 ? Math.min(...validPings) : 50;
      const maxPing = validPings.length > 0 ? Math.max(...validPings) : 1000;

      const resultsWithScore = successfulResults.map((result) => ({
        ...result,
        score: calculateSourceCompositeScore(
          result.testResult,
          maxSpeed,
          minPing,
          maxPing
        ),
      }));

      resultsWithScore.sort((a, b) => b.score - a.score);

      console.log('播放源评分排序结果:');
      resultsWithScore.forEach((result, index) => {
        console.log(
          `${index + 1}. ${result.source.source_name} - 评分: ${result.score.toFixed(
            2
          )} (${result.testResult.quality}, ${result.testResult.loadSpeed}, ${
            result.testResult.pingTime
          }ms)`
        );
      });

      return { source: resultsWithScore[0].source, verified: true };
    };

    const commitSettledInfo = (source: SearchResult, info: SourceVideoInfo) => {
      commitSourceVideoInfo(`${source.source}-${source.id}`, info);
    };

    return new Promise<{ source: SearchResult; verified: boolean }>(
      (resolve) => {
        const finishDecision = () => {
          if (decided) return;
          decided = true;
          if (fastWinTimer !== null) {
            clearTimeout(fastWinTimer);
            fastWinTimer = null;
          }
          resolve(pickWinner());
        };

      const testOne = async (index: number) => {
        const source = sources[index];
        try {
          if (!source.episodes || source.episodes.length === 0) {
            console.warn(`播放源 ${source.source_name} 没有可用的播放地址`);
            settledResults[index] = { status: 'error', source };
            commitSettledInfo(source, {
              quality: '错误',
              loadSpeed: '未知',
              pingTime: 0,
              hasError: true,
            });
            return;
          }

          // 优先测速当前即将播放的集数，便于与正式起播复用 manifest 与首片缓存
          const safeEpIdx = Math.min(
            Math.max(0, targetEpisodeIndex),
            source.episodes.length - 1
          );
          const episodeUrl = source.episodes[safeEpIdx] || source.episodes[0];
          const testResult = await getVideoResolutionFromM3u8(
            episodeUrl,
            PLAY_SEARCH_DEFAULTS.PREFER_TEST_TIMEOUT_MS
          );

          settledResults[index] = { status: 'ok', source, testResult };
          commitSettledInfo(source, testResult);

          // 只要出现高速高清源，开启极短定标窗口（350ms），避免为慢/坏源死等 3 秒
          if (
            !decided &&
            fastWinTimer === null &&
            isFastHighQualityResult(testResult)
          ) {
            fastWinTimer = setTimeout(() => {
              fastWinTimer = null;
              finishDecision();
            }, PLAY_SEARCH_DEFAULTS.PREFER_FAST_WIN_SETTLE_MS);
          }
        } catch {
          settledResults[index] = { status: 'error', source };
          commitSettledInfo(source, {
            quality: '错误',
            loadSpeed: '未知',
            pingTime: 0,
            hasError: true,
          });
        } finally {
          settledCount += 1;
          if (settledCount >= sources.length) {
            finishDecision();
          }
        }
      };

      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(MAX_CONCURRENT_TEST, sources.length) },
        async () => {
          while (cursor < sources.length) {
            const current = cursor++;
            await testOne(current);
          }
        }
      );
      void Promise.all(workers).then(() => {
        finishDecision();
      });
    });
  };

  // 更新视频地址
  const updateVideoUrl = (
    detailData: SearchResult | null,
    episodeIndex: number
  ) => {
    if (
      !detailData ||
      !detailData.episodes ||
      episodeIndex >= detailData.episodes.length
    ) {
      setVideoUrl('');
      return;
    }
    const newUrl = detailData?.episodes[episodeIndex] || '';
    if (newUrl !== videoUrl) {
      setVideoUrl(newUrl);
    }
  };

  const ensureVideoSource = (video: HTMLVideoElement | null, url: string) => {
    if (!video || !url) return;
    const sources = Array.from(video.getElementsByTagName('source'));
    const existed = sources.some((s) => s.src === url);
    if (!existed) {
      // 移除旧的 source，保持唯一
      sources.forEach((s) => s.remove());
      const sourceEl = document.createElement('source');
      sourceEl.src = url;
      video.appendChild(sourceEl);
    }

    // 始终允许远程播放（AirPlay / Cast）
    video.disableRemotePlayback = false;
    // 如果曾经有禁用属性，移除之
    if (video.hasAttribute('disableRemotePlayback')) {
      video.removeAttribute('disableRemotePlayback');
    }
  };

  // Wake Lock 相关函数
  const requestWakeLock = async () => {
    try {
      if ('wakeLock' in navigator) {
        wakeLockRef.current = await (navigator as any).wakeLock.request(
          'screen'
        );
        console.log('Wake Lock 已启用');
      }
    } catch (err) {
      console.warn('Wake Lock 请求失败:', err);
    }
  };

  const releaseWakeLock = async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
        console.log('Wake Lock 已释放');
      }
    } catch (err) {
      console.warn('Wake Lock 释放失败:', err);
    }
  };

  // 清理播放器资源的统一函数
  const cleanupPlayer = () => {
    if (artPlayerRef.current) {
      try {
        // 销毁 HLS 实例
        if (artPlayerRef.current.video && artPlayerRef.current.video.hls) {
          artPlayerRef.current.video.hls.destroy();
        }

        // 销毁 ArtPlayer 实例
        artPlayerRef.current.destroy();
        artPlayerRef.current = null;

        console.log('播放器资源已清理');
      } catch (err) {
        console.warn('清理播放器资源时出错:', err);
        artPlayerRef.current = null;
      }
    }
  };

  // 去广告相关函数
  function filterAdsFromM3U8(m3u8Content: string): string {
    if (!m3u8Content) return '';

    // 按行分割M3U8内容
    const lines = m3u8Content.split('\n');
    const filteredLines = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // 只过滤#EXT-X-DISCONTINUITY标识
      if (!line.includes('#EXT-X-DISCONTINUITY')) {
        filteredLines.push(line);
      }
    }

    return filteredLines.join('\n');
  }

  // 跳过片头片尾配置相关函数
  const handleSkipConfigChange = async (newConfig: {
    enable: boolean;
    intro_time: number;
    outro_time: number;
  }) => {
    if (!currentSourceRef.current || !currentIdRef.current) return;

    try {
      setSkipConfig(newConfig);
      if (!newConfig.enable && !newConfig.intro_time && !newConfig.outro_time) {
        await deleteSkipConfig(currentSourceRef.current, currentIdRef.current);
        artPlayerRef.current.setting.update({
          name: '跳过片头片尾',
          html: '跳过片头片尾',
          switch: skipConfigRef.current.enable,
          onSwitch: function (item: any) {
            const newConfig = {
              ...skipConfigRef.current,
              enable: !item.switch,
            };
            handleSkipConfigChange(newConfig);
            return !item.switch;
          },
        });
        artPlayerRef.current.setting.update({
          name: '设置片头',
          html: '设置片头',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
          tooltip:
            skipConfigRef.current.intro_time === 0
              ? '设置片头时间'
              : `${formatTime(skipConfigRef.current.intro_time)}`,
          onClick: function () {
            const currentTime = artPlayerRef.current?.currentTime || 0;
            if (currentTime > 0) {
              const newConfig = {
                ...skipConfigRef.current,
                intro_time: currentTime,
              };
              handleSkipConfigChange(newConfig);
              return `${formatTime(currentTime)}`;
            }
          },
        });
        artPlayerRef.current.setting.update({
          name: '设置片尾',
          html: '设置片尾',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
          tooltip:
            skipConfigRef.current.outro_time >= 0
              ? '设置片尾时间'
              : `-${formatTime(-skipConfigRef.current.outro_time)}`,
          onClick: function () {
            const outroTime =
              -(
                artPlayerRef.current?.duration -
                artPlayerRef.current?.currentTime
              ) || 0;
            if (outroTime < 0) {
              const newConfig = {
                ...skipConfigRef.current,
                outro_time: outroTime,
              };
              handleSkipConfigChange(newConfig);
              return `-${formatTime(-outroTime)}`;
            }
          },
        });
      } else {
        await saveSkipConfig(
          currentSourceRef.current,
          currentIdRef.current,
          newConfig
        );
      }
      console.log('跳过片头片尾配置已保存:', newConfig);
    } catch (err) {
      console.error('保存跳过片头片尾配置失败:', err);
    }
  };

  const formatTime = (seconds: number): string => {
    if (seconds === 0) return '00:00';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = Math.round(seconds % 60);

    if (hours === 0) {
      // 不到一小时，格式为 00:00
      return `${minutes.toString().padStart(2, '0')}:${remainingSeconds
        .toString()
        .padStart(2, '0')}`;
    } else {
      // 超过一小时，格式为 00:00:00
      return `${hours.toString().padStart(2, '0')}:${minutes
        .toString()
        .padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
    }
  };

  class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
    constructor(config: any) {
      super(config);
      const load = this.load.bind(this);
      const originalAbort = this.abort.bind(this);
      const originalDestroy = this.destroy.bind(this);

      // 命中 Probe-to-Play 缓存时未创建底层 XHR，覆写 abort/destroy 确保 stats.aborted 被正确置位
      this.abort = function () {
        if (this.stats) {
          this.stats.aborted = true;
        }
        originalAbort();
      };
      this.destroy = function () {
        if (this.stats) {
          this.stats.aborted = true;
        }
        originalDestroy();
      };

      this.load = function (context: any, loadConfig: any, callbacks: any) {
        const isManifest =
          (context as any).type === 'manifest' ||
          (context as any).type === 'level';

        // Probe-to-Play 零二次拉流：优先命中测速阶段缓存的 m3u8 播放列表
        if (isManifest && context?.url) {
          const cachedManifest = getProbedManifest(context.url);
          if (cachedManifest) {
            const payload = blockAdEnabledRef.current
              ? filterAdsFromM3U8(cachedManifest.data)
              : cachedManifest.data;
            const now = performance.now();
            const byteLen = payload.length;
            this.context = context;
            (this as any).config = loadConfig;
            (this as any).callbacks = callbacks;
            this.stats.aborted = false;
            this.stats.loaded = byteLen;
            this.stats.total = byteLen;
            this.stats.chunkCount = 0;
            this.stats.loading = { start: now, first: now, end: now + 1 };
            this.stats.bwEstimate = byteLen * 8000;
            queueMicrotask(() => {
              if (!this.stats?.aborted) {
                callbacks.onSuccess(
                  { url: cachedManifest.url, data: payload, code: 200 },
                  this.stats,
                  context,
                  null
                );
              }
            });
            return;
          }
        }

        // Probe-to-Play 零二次拉流：优先一次性消费测速阶段已下载的首个视频分片
        if (
          !isManifest &&
          !context?.keyInfo &&
          context?.url &&
          context?.frag &&
          context?.frag?.sn !== 'initSegment'
        ) {
          const cachedSeg = consumeProbedSegment(context.url);
          if (cachedSeg) {
            const now = performance.now();
            const byteLen = cachedSeg.data.byteLength;
            this.context = context;
            (this as any).config = loadConfig;
            (this as any).callbacks = callbacks;
            this.stats.aborted = false;
            this.stats.loaded = byteLen;
            this.stats.total = byteLen;
            this.stats.chunkCount = 0;
            this.stats.loading = { start: now, first: now, end: now + 1 };
            this.stats.bwEstimate = byteLen * 8000;
            queueMicrotask(() => {
              if (!this.stats?.aborted) {
                if (typeof callbacks.onProgress === 'function') {
                  callbacks.onProgress(this.stats, context, cachedSeg.data, null);
                }
                callbacks.onSuccess(
                  { url: cachedSeg.url, data: cachedSeg.data, code: 200 },
                  this.stats,
                  context,
                  null
                );
              }
            });
            return;
          }
        }

        // 拦截 manifest 和 level 请求按开关过滤广告标记
        if (isManifest && blockAdEnabledRef.current) {
          const onSuccess = callbacks.onSuccess;
          callbacks.onSuccess = function (
            response: any,
            stats: any,
            ctx: any,
            networkDetails: any
          ) {
            if (response.data && typeof response.data === 'string') {
              response.data = filterAdsFromM3U8(response.data);
            }
            return onSuccess(response, stats, ctx, networkDetails);
          };
        }
        // 执行原始 load 方法
        load(context, loadConfig, callbacks);
      };
    }
  }

  // 当集数索引变化时自动更新视频地址
  useEffect(() => {
    updateVideoUrl(detail, currentEpisodeIndex);
  }, [detail, currentEpisodeIndex]);

  // 进入页面时获取播放源信息（已知源直连 /api/detail 起播；未知源走分片 SSE 流式早停）
  useEffect(() => {
    let cancelled = false;
    let activeEventSources: EventSource[] = [];
    let activeGraceTimer: ReturnType<typeof setTimeout> | null = null;
    const abortController = new AbortController();

    const cleanupStream = () => {
      if (activeGraceTimer !== null) {
        clearTimeout(activeGraceTimer);
        activeGraceTimer = null;
      }
      if (activeEventSources.length > 0) {
        activeEventSources.forEach((es) => {
          try {
            es.close();
          } catch {
            // ignore
          }
        });
        activeEventSources = [];
      }
    };

    const getMatchCriteria = (allowYearTolerance = false) => ({
      title: videoTitleRef.current,
      altTitle,
      year: videoYearRef.current,
      searchType,
      allowYearTolerance,
    });

    const appendAvailableSources = (incoming: SearchResult[]) => {
      if (incoming.length === 0) return;
      setAvailableSources((prev) => {
        const merged = mergeUniqueSources(prev, incoming);
        availableSourcesRef.current = merged;
        return merged;
      });
    };

    const fetchSourceDetail = async (
      source: string,
      id: string
    ): Promise<SearchResult | null> => {
      try {
        const detailResponse = await fetch(
          `/api/detail?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`,
          { signal: abortController.signal }
        );
        if (!detailResponse.ok) {
          throw new Error('获取视频详情失败');
        }
        const detailData = (await detailResponse.json()) as SearchResult;
        if (!detailData || !detailData.episodes || detailData.episodes.length === 0) {
          return null;
        }
        return detailData;
      } catch (err) {
        if (!abortController.signal.aborted) {
          console.error('获取视频详情失败:', err);
        }
        return null;
      }
    };

    const fetchSourcesFallback = async (
      query: string
    ): Promise<SearchResult[]> => {
      try {
        const trimmedQuery = query.trim();
        const exactTitleParam = (videoTitleRef.current || trimmedQuery).trim();
        const response = await fetch(
          `/api/search?q=${encodeURIComponent(trimmedQuery)}&mode=play&exactTitle=${encodeURIComponent(exactTitleParam)}`,
          { signal: abortController.signal }
        );
        if (!response.ok) {
          throw new Error('搜索失败');
        }
        const data = (await response.json()) as { results?: SearchResult[] };
        const rawResults = Array.isArray(data.results) ? data.results : [];
        let results = filterMatchingPlaySources(
          rawResults,
          getMatchCriteria(false)
        );
        if (results.length === 0 && rawResults.length > 0) {
          results = filterMatchingPlaySources(
            rawResults,
            getMatchCriteria(true)
          );
        }
        if (!cancelled) {
          appendAvailableSources(results);
        }
        return results;
      } catch (err) {
        if (!cancelled && !abortController.signal.aborted) {
          setSourceSearchError(err instanceof Error ? err.message : '搜索失败');
        }
        return [];
      } finally {
        if (!cancelled) {
          setSourceSearchLoading(false);
        }
      }
    };

    // 使用分片 SSE 流式接收播放源（默认 2 分片突破 Workers 单请求 6 出站连接上限）：
    // 满足早停条件后立即返回用于起播，剩余源在后台持续追加到换源列表
    const startStreamingSourcesSearch = (
      query: string,
      options: {
        earlyStart: boolean;
        targetCount: number;
        graceMs: number;
        shards?: number;
      }
    ): Promise<SearchResult[]> => {
      const trimmedQuery = query.trim();
      if (!trimmedQuery) {
        setSourceSearchLoading(false);
        return Promise.resolve([]);
      }

      if (typeof EventSource === 'undefined') {
        setSourceSearchLoading(true);
        setSourceSearchError(null);
        return fetchSourcesFallback(trimmedQuery);
      }

      cleanupStream();
      setSourceSearchLoading(true);
      setSourceSearchError(null);

      const exactTitleParam = (videoTitleRef.current || trimmedQuery).trim();
      const totalShards = Math.max(1, Math.min(4, options.shards ?? 1));

      return new Promise<SearchResult[]>((resolve) => {
        let matchedSources: SearchResult[] = [];
        const rawFallbackPool: SearchResult[] = [];
        let settled = false;
        let finishedShards = 0;
        let erroredShards = 0;

        const settle = (results: SearchResult[]) => {
          if (settled) return;
          settled = true;
          if (activeGraceTimer !== null) {
            clearTimeout(activeGraceTimer);
            activeGraceTimer = null;
          }
          resolve(results);
        };

        const checkAllShardsFinished = () => {
          if (finishedShards < totalShards) return;
          cleanupStream();
          if (cancelled) {
            settle(matchedSources);
            return;
          }
          if (!settled) {
            // 严格年份未命中时，零网络成本对已拉回的本批结果执行 ±1 年份容错复筛（适配跨年番剧）
            if (matchedSources.length === 0 && rawFallbackPool.length > 0) {
              const relaxed = filterMatchingPlaySources(
                rawFallbackPool,
                getMatchCriteria(true)
              );
              if (relaxed.length > 0) {
                matchedSources = mergeUniqueSources(matchedSources, relaxed);
                appendAvailableSources(relaxed);
              }
            }
            if (matchedSources.length > 0) {
              setSourceSearchLoading(false);
              settle([...matchedSources]);
            } else if (erroredShards === totalShards) {
              // 全部分片连接异常且尚无结果时，平滑降级到 /api/search?mode=play
              fetchSourcesFallback(trimmedQuery).then(settle);
            } else {
              setSourceSearchLoading(false);
              settle([]);
            }
          } else {
            setSourceSearchLoading(false);
          }
        };

        for (let shardIdx = 0; shardIdx < totalShards; shardIdx++) {
          const shardQuery =
            totalShards > 1
              ? `&shard=${shardIdx}&shards=${totalShards}`
              : '';
          const streamUrl = `/api/search/ws?q=${encodeURIComponent(trimmedQuery)}&mode=play&exactTitle=${encodeURIComponent(exactTitleParam)}${shardQuery}`;
          const es = new EventSource(streamUrl);
          activeEventSources.push(es);
          let shardDone = false;

          const markShardDone = (isError: boolean) => {
            if (shardDone) return;
            shardDone = true;
            try {
              es.close();
            } catch {
              // ignore
            }
            finishedShards += 1;
            if (isError) erroredShards += 1;
            checkAllShardsFinished();
          };

          es.onmessage = (event) => {
            if (cancelled) {
              cleanupStream();
              settle(matchedSources);
              return;
            }

            try {
              const data = JSON.parse(event.data);
              if (data.type === 'source_result' && Array.isArray(data.results)) {
                if (!settled && data.results.length > 0) {
                  rawFallbackPool.push(...data.results);
                }
                const incomingMatches = filterMatchingPlaySources(
                  data.results,
                  getMatchCriteria(false)
                );
                if (incomingMatches.length > 0) {
                  matchedSources = mergeUniqueSources(
                    matchedSources,
                    incomingMatches
                  );
                  appendAvailableSources(incomingMatches);

                  if (options.earlyStart && !settled) {
                    if (matchedSources.length >= options.targetCount) {
                      settle([...matchedSources]);
                    } else if (activeGraceTimer === null) {
                      activeGraceTimer = setTimeout(() => {
                        activeGraceTimer = null;
                        settle([...matchedSources]);
                      }, options.graceMs);
                    }
                  }
                }
              } else if (data.type === 'complete') {
                markShardDone(false);
              }
            } catch (err) {
              console.warn('解析流式搜索消息失败:', err);
            }
          };

          es.onerror = () => {
            markShardDone(true);
          };
        }
      });
    };

    const applyDetailAndStartPlay = (detailData: SearchResult) => {
      if (cancelled) return;

      const resolvedTitle = detailData.title || videoTitleRef.current;
      const resolvedYear = detailData.year || videoYearRef.current;
      const currentIdx = currentEpisodeIndexRef.current;
      const nextEpIndex =
        currentIdx >= detailData.episodes.length ? 0 : currentIdx;

      // 同步刷新 refs，保证紧接着启动的后台流式搜索能拿到最新标题和年份
      currentSourceRef.current = detailData.source;
      currentIdRef.current = detailData.id;
      videoTitleRef.current = resolvedTitle;
      videoYearRef.current = resolvedYear;
      detailRef.current = detailData;
      currentEpisodeIndexRef.current = nextEpIndex;

      setNeedPrefer(false);
      setCurrentSource(detailData.source);
      setCurrentId(detailData.id);
      setVideoYear(resolvedYear);
      setVideoTitle(resolvedTitle);
      setVideoCover(detailData.poster);
      setVideoDoubanId(detailData.douban_id || 0);
      setDetail(detailData);
      appendAvailableSources([detailData]);
      if (nextEpIndex !== currentIdx) {
        setCurrentEpisodeIndex(nextEpIndex);
      }
      const nextUrl = detailData.episodes[nextEpIndex] || '';
      videoUrlRef.current = nextUrl;
      setVideoUrl(nextUrl);
      setPlaybackError(null);
      setVideoLoadingMessage('');
      setVideoLoadingStage('initing');
      setIsVideoLoading(true);

      // 规范 URL 参数
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', detailData.source);
      newUrl.searchParams.set('id', detailData.id);
      newUrl.searchParams.set('year', resolvedYear);
      newUrl.searchParams.set('title', resolvedTitle);
      newUrl.searchParams.delete('prefer');
      window.history.replaceState({}, '', newUrl.toString());

      // 立即挂载播放器开始拉流，不再人为硬编码等待 1000ms
      setLoadingStage('ready');
      setLoadingMessage('✨ 准备就绪，即将开始播放...');
      setLoading(false);
    };

    const initAll = async () => {
      if (!currentSource && !currentId && !videoTitle && !searchTitle) {
        setError('缺少必要参数');
        setLoading(false);
        return;
      }
      setLoading(true);

      // 快车道：已知 source 与 id 且无需优选时，直接拉取单源详情立刻起播，全源搜索放后台异步补全
      if (currentSource && currentId && !needPreferRef.current) {
        setLoadingStage('fetching');
        setLoadingMessage('🎬 正在获取视频详情...');

        const directDetail = await fetchSourceDetail(currentSource, currentId);
        if (cancelled) return;

        if (directDetail) {
          applyDetailAndStartPlay(directDetail);

          const bgQuery = (
            searchTitle ||
            directDetail.title ||
            videoTitleRef.current
          ).trim();
          if (bgQuery) {
            void startStreamingSourcesSearch(bgQuery, {
              earlyStart: false,
              targetCount: 1,
              graceMs: 0,
              shards: 1,
            });
          } else {
            setSourceSearchLoading(false);
          }
          return;
        }
      }

      // 未知源（首页豆瓣/Bangumi 卡片）或聚合优选：通过分片 SSE 流式早停快速起播
      setLoadingStage('searching');
      setLoadingMessage('🔍 正在搜索播放源...');

      const query = (searchTitle || videoTitle).trim();
      const targetCount = optimizationEnabled
        ? PLAY_SEARCH_DEFAULTS.EARLY_START_TARGET_SOURCES
        : 1;
      const graceMs = optimizationEnabled
        ? PLAY_SEARCH_DEFAULTS.EARLY_START_GRACE_MS
        : 0;

      let sourcesInfo = await startStreamingSourcesSearch(query, {
        earlyStart: true,
        targetCount,
        graceMs,
        shards: PLAY_SEARCH_DEFAULTS.PLAY_SSE_SHARDS,
      });
      if (cancelled) return;

      // 主搜索未命中时（常见于新番含标点/括号/「第2部分」/中英混排等片名），自动尝试别名/简化关键词降级搜索
      if (sourcesInfo.length === 0) {
        const fallbackQueries = buildFallbackSearchQueries(query, altTitle);
        for (const fallbackQuery of fallbackQueries) {
          if (cancelled) return;
          setLoadingMessage('🔍 正在尝试别名/简化片名搜索...');
          const fallbackMatches = await startStreamingSourcesSearch(
            fallbackQuery,
            {
              earlyStart: true,
              targetCount,
              graceMs,
              shards: PLAY_SEARCH_DEFAULTS.PLAY_SSE_SHARDS,
            }
          );
          if (cancelled) return;
          if (fallbackMatches.length > 0) {
            sourcesInfo = fallbackMatches;
            break;
          }
        }
      }

      if (sourcesInfo.length === 0) {
        setError(
          videoTitle || query
            ? `未在当前订阅源中找到「${videoTitle || query}」的播放资源`
            : '未找到匹配结果'
        );
        setLoading(false);
        return;
      }

      let detailData: SearchResult = sourcesInfo[0];
      if (currentSource && currentId && !needPreferRef.current) {
        const target = sourcesInfo.find(
          (source) => source.source === currentSource && source.id === currentId
        );
        if (target) {
          detailData = target;
        }
      } else if (optimizationEnabled && sourcesInfo.length > 1) {
        setLoadingStage('preferring');
        setLoadingMessage('⚡ 正在优选最佳播放源...');
        const firstPrefer = await preferBestSource(
          sourcesInfo,
          currentEpisodeIndexRef.current
        );
        if (cancelled) return;
        detailData = firstPrefer.source;

        // 若首批候选源全部测速失败，且后台流式搜索已追加新的未测源，立即补测最多 3 个新到达源
        if (!firstPrefer.verified) {
          const testedKeys = new Set(
            sourcesInfo.map((s) => `${s.source}-${s.id}`)
          );
          const extraCandidates = availableSourcesRef.current
            .filter((s) => !testedKeys.has(`${s.source}-${s.id}`))
            .slice(0, 3);
          if (extraCandidates.length > 0) {
            const secondPrefer = await preferBestSource(
              extraCandidates,
              currentEpisodeIndexRef.current
            );
            if (cancelled) return;
            if (secondPrefer.verified) {
              detailData = secondPrefer.source;
            }
          }
        }
      }

      console.log(detailData.source, detailData.id);
      applyDetailAndStartPlay(detailData);
    };

    initAll();

    return () => {
      cancelled = true;
      abortController.abort();
      cleanupStream();
    };
  }, []);

  // 播放记录处理
  useEffect(() => {
    // 仅在初次挂载时检查播放记录
    const initFromHistory = async () => {
      if (!currentSource || !currentId) return;

      try {
        const allRecords = await getAllPlayRecords();
        const key = generateStorageKey(currentSource, currentId);
        const record = allRecords[key];

        if (record) {
          const targetIndex = record.index - 1;
          const targetTime = record.play_time;

          // 更新当前选集索引
          if (targetIndex !== currentEpisodeIndex) {
            setCurrentEpisodeIndex(targetIndex);
          }

          // 保存待恢复的播放进度，待播放器就绪后跳转
          resumeTimeRef.current = targetTime;
        }
      } catch (err) {
        console.error('读取播放记录失败:', err);
      }
    };

    initFromHistory();
  }, []);

  // 跳过片头片尾配置处理
  useEffect(() => {
    // 仅在初次挂载时检查跳过片头片尾配置
    const initSkipConfig = async () => {
      if (!currentSource || !currentId) return;

      try {
        const config = await getSkipConfig(currentSource, currentId);
        if (config) {
          setSkipConfig(config);
        }
      } catch (err) {
        console.error('读取跳过片头片尾配置失败:', err);
      }
    };

    initSkipConfig();
  }, []);

  // 播放失败时的自动容灾切源辅助函数
  const pickNextFailoverCandidate = (): SearchResult | null => {
    const sorted = sortAvailableSourcesForDisplay(
      availableSourcesRef.current,
      precomputedVideoInfoRef.current,
      currentSourceRef.current,
      currentIdRef.current
    );
    const epIdx = currentEpisodeIndexRef.current;

    for (const candidate of sorted) {
      if (
        candidate.source === currentSourceRef.current &&
        candidate.id === currentIdRef.current
      ) {
        continue;
      }
      if (!candidate.episodes || candidate.episodes.length === 0) {
        continue;
      }
      const info = precomputedVideoInfoRef.current.get(
        `${candidate.source}-${candidate.id}`
      );
      if (info?.hasError) {
        continue;
      }
      const safeIdx = epIdx < candidate.episodes.length ? epIdx : 0;
      const candidateUrl = candidate.episodes[safeIdx] || '';
      if (!candidateUrl || failedVideoUrlsRef.current.has(candidateUrl)) {
        continue;
      }
      return candidate;
    }
    return null;
  };

  const switchToFailoverSource = (candidate: SearchResult) => {
    clearStartupWatchdog();
    waitingForFailoverRef.current = false;
    autoFailoverCountRef.current += 1;

    const currentIdx = currentEpisodeIndexRef.current;
    const targetIndex =
      currentIdx < candidate.episodes.length ? currentIdx : 0;
    const nextUrl = candidate.episodes[targetIndex] || '';

    currentSourceRef.current = candidate.source;
    currentIdRef.current = candidate.id;
    detailRef.current = candidate;
    currentEpisodeIndexRef.current = targetIndex;
    videoUrlRef.current = nextUrl;

    const newUrl = new URL(window.location.href);
    newUrl.searchParams.set('source', candidate.source);
    newUrl.searchParams.set('id', candidate.id);
    if (candidate.year) {
      newUrl.searchParams.set('year', candidate.year);
    }
    window.history.replaceState({}, '', newUrl.toString());

    setPlaybackError(null);
    setVideoLoadingStage('sourceChanging');
    setVideoLoadingMessage(
      `当前播放源不可用，正在切换至「${candidate.source_name || candidate.source}」...`
    );
    setIsVideoLoading(true);
    setVideoTitle(candidate.title || videoTitleRef.current);
    setVideoYear(candidate.year || videoYearRef.current);
    setVideoCover(candidate.poster || videoCover);
    setVideoDoubanId(candidate.douban_id || 0);
    setCurrentSource(candidate.source);
    setCurrentId(candidate.id);
    setDetail(candidate);
    setCurrentEpisodeIndex(targetIndex);
    setVideoUrl(nextUrl);
  };

  const triggerPlaybackFailure = (reason: string) => {
    clearStartupWatchdog();

    const failedUrl = videoUrlRef.current;
    if (failedUrl) {
      failedVideoUrlsRef.current.add(failedUrl);
    }
    if (currentSourceRef.current && currentIdRef.current) {
      commitSourceVideoInfo(
        `${currentSourceRef.current}-${currentIdRef.current}`,
        {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
        }
      );
    }

    // 停止已失效的 HLS 实例，避免死循环重试占用连接
    if (artPlayerRef.current?.video?.hls) {
      try {
        artPlayerRef.current.video.hls.destroy();
        artPlayerRef.current.video.hls = null;
      } catch {
        // ignore
      }
    }

    if (autoFailoverCountRef.current < MAX_AUTO_FAILOVERS) {
      const nextCandidate = pickNextFailoverCandidate();
      if (nextCandidate) {
        switchToFailoverSource(nextCandidate);
        return;
      }
      if (sourceSearchLoadingRef.current) {
        waitingForFailoverRef.current = true;
        setVideoLoadingStage('sourceChanging');
        setVideoLoadingMessage('当前源加载失败，正在等待其他播放源...');
        setIsVideoLoading(true);
        return;
      }
    }

    waitingForFailoverRef.current = false;
    setVideoLoadingMessage('');
    setIsVideoLoading(false);
    setPlaybackError(reason);
  };

  const triggerPlaybackFailureRef = useRef(triggerPlaybackFailure);
  triggerPlaybackFailureRef.current = triggerPlaybackFailure;

  // 若当前源失败时后台仍在搜索，一旦有新源到达则自动切源；搜索彻底结束仍无可用源则解除加载蒙层提示用户
  useEffect(() => {
    if (!waitingForFailoverRef.current) return;
    if (autoFailoverCountRef.current < MAX_AUTO_FAILOVERS) {
      const nextCandidate = pickNextFailoverCandidate();
      if (nextCandidate) {
        switchToFailoverSource(nextCandidate);
        return;
      }
    }
    if (!sourceSearchLoading) {
      waitingForFailoverRef.current = false;
      setVideoLoadingMessage('');
      setIsVideoLoading(false);
      setPlaybackError('当前播放源无法加载，请点击右侧「换源」尝试其他线路');
    }
  }, [availableSources, sourceSearchLoading]);

  // 处理换源
  const handleSourceChange = async (
    newSource: string,
    newId: string,
    newTitle: string
  ) => {
    try {
      clearStartupWatchdog();
      autoFailoverCountRef.current = 0;
      waitingForFailoverRef.current = false;
      setPlaybackError(null);
      setVideoLoadingMessage('');
      // 显示换源加载状态
      setVideoLoadingStage('sourceChanging');
      setIsVideoLoading(true);

      // 记录当前播放进度（仅在同一集数切换时恢复）
      const currentPlayTime = artPlayerRef.current?.currentTime || 0;
      console.log('换源前当前播放时间:', currentPlayTime);

      // 清除前一个历史记录
      if (currentSourceRef.current && currentIdRef.current) {
        try {
          await deletePlayRecord(
            currentSourceRef.current,
            currentIdRef.current
          );
          console.log('已清除前一个播放记录');
        } catch (err) {
          console.error('清除播放记录失败:', err);
        }
      }

      // 清除并设置下一个跳过片头片尾配置
      if (currentSourceRef.current && currentIdRef.current) {
        try {
          await deleteSkipConfig(
            currentSourceRef.current,
            currentIdRef.current
          );
          await saveSkipConfig(newSource, newId, skipConfigRef.current);
        } catch (err) {
          console.error('清除跳过片头片尾配置失败:', err);
        }
      }

      const newDetail = availableSources.find(
        (source) => source.source === newSource && source.id === newId
      );
      if (!newDetail) {
        setIsVideoLoading(false);
        setError('未找到匹配结果');
        return;
      }

      // 尝试跳转到当前正在播放的集数
      let targetIndex = currentEpisodeIndex;

      // 如果当前集数超出新源的范围，则跳转到第一集
      if (!newDetail.episodes || targetIndex >= newDetail.episodes.length) {
        targetIndex = 0;
      }

      // 如果仍然是同一集数且播放进度有效，则在播放器就绪后恢复到原始进度
      if (targetIndex !== currentEpisodeIndex) {
        resumeTimeRef.current = 0;
      } else if (
        (!resumeTimeRef.current || resumeTimeRef.current === 0) &&
        currentPlayTime > 1
      ) {
        resumeTimeRef.current = currentPlayTime;
      }

      // 更新URL参数（不刷新页面）
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', newSource);
      newUrl.searchParams.set('id', newId);
      newUrl.searchParams.set('year', newDetail.year);
      window.history.replaceState({}, '', newUrl.toString());

      const targetEpisodeUrl = newDetail.episodes[targetIndex] || '';
      const isSameVideoUrl =
        Boolean(targetEpisodeUrl) && targetEpisodeUrl === videoUrlRef.current;

      setVideoTitle(newDetail.title || newTitle);
      setVideoYear(newDetail.year);
      setVideoCover(newDetail.poster);
      setVideoDoubanId(newDetail.douban_id || 0);
      setCurrentSource(newSource);
      setCurrentId(newId);
      setDetail(newDetail);
      setCurrentEpisodeIndex(targetIndex);

      // 两个不同资源站可能复用同一条 m3u8 地址：避免因 videoUrl 未变化导致加载蒙层永远无法关闭
      if (isSameVideoUrl) {
        const videoEl = artPlayerRef.current?.video as
          | HTMLVideoElement
          | undefined;
        if (videoEl && videoEl.readyState >= 3 && !videoEl.error) {
          setIsVideoLoading(false);
        } else {
          failedVideoUrlsRef.current.delete(targetEpisodeUrl);
          setPlaybackReloadNonce((n) => n + 1);
        }
      }
    } catch (err) {
      // 隐藏换源加载状态
      setIsVideoLoading(false);
      setError(err instanceof Error ? err.message : '换源失败');
    }
  };

  useEffect(() => {
    document.addEventListener('keydown', handleKeyboardShortcuts);
    return () => {
      document.removeEventListener('keydown', handleKeyboardShortcuts);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 集数切换
  // ---------------------------------------------------------------------------
  const resetEpisodePlaybackState = () => {
    clearStartupWatchdog();
    failedVideoUrlsRef.current.clear();
    autoFailoverCountRef.current = 0;
    waitingForFailoverRef.current = false;
    setPlaybackError(null);
    setVideoLoadingMessage('');
    setVideoLoadingStage('initing');
    setIsVideoLoading(true);
  };

  // 处理集数切换
  const handleEpisodeChange = (episodeNumber: number) => {
    if (
      episodeNumber >= 0 &&
      episodeNumber < totalEpisodes &&
      episodeNumber !== currentEpisodeIndex
    ) {
      // 在更换集数前保存当前播放进度
      if (artPlayerRef.current && artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      resetEpisodePlaybackState();
      setCurrentEpisodeIndex(episodeNumber);
    }
  };

  const handlePreviousEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx > 0) {
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      resetEpisodePlaybackState();
      setCurrentEpisodeIndex(idx - 1);
    }
  };

  const handleNextEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx < d.episodes.length - 1) {
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      resetEpisodePlaybackState();
      setCurrentEpisodeIndex(idx + 1);
    }
  };

  // ---------------------------------------------------------------------------
  // 键盘快捷键
  // ---------------------------------------------------------------------------
  // 处理全局快捷键
  const handleKeyboardShortcuts = (e: KeyboardEvent) => {
    // 忽略输入框中的按键事件
    if (
      (e.target as HTMLElement).tagName === 'INPUT' ||
      (e.target as HTMLElement).tagName === 'TEXTAREA'
    )
      return;

    // Alt + 左箭头 = 上一集
    if (e.altKey && e.key === 'ArrowLeft') {
      if (detailRef.current && currentEpisodeIndexRef.current > 0) {
        handlePreviousEpisode();
        e.preventDefault();
      }
    }

    // Alt + 右箭头 = 下一集
    if (e.altKey && e.key === 'ArrowRight') {
      const d = detailRef.current;
      const idx = currentEpisodeIndexRef.current;
      if (d && idx < d.episodes.length - 1) {
        handleNextEpisode();
        e.preventDefault();
      }
    }

    // 左箭头 = 快退
    if (!e.altKey && e.key === 'ArrowLeft') {
      if (artPlayerRef.current && artPlayerRef.current.currentTime > 5) {
        artPlayerRef.current.currentTime -= 10;
        e.preventDefault();
      }
    }

    // 右箭头 = 快进
    if (!e.altKey && e.key === 'ArrowRight') {
      if (
        artPlayerRef.current &&
        artPlayerRef.current.currentTime < artPlayerRef.current.duration - 5
      ) {
        artPlayerRef.current.currentTime += 10;
        e.preventDefault();
      }
    }

    // 上箭头 = 音量+
    if (e.key === 'ArrowUp') {
      if (artPlayerRef.current && artPlayerRef.current.volume < 1) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume + 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 下箭头 = 音量-
    if (e.key === 'ArrowDown') {
      if (artPlayerRef.current && artPlayerRef.current.volume > 0) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume - 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 空格 = 播放/暂停
    if (e.key === ' ') {
      if (artPlayerRef.current) {
        artPlayerRef.current.toggle();
        e.preventDefault();
      }
    }

    // f 键 = 切换全屏
    if (e.key === 'f' || e.key === 'F') {
      if (artPlayerRef.current) {
        artPlayerRef.current.fullscreen = !artPlayerRef.current.fullscreen;
        e.preventDefault();
      }
    }
  };

  // ---------------------------------------------------------------------------
  // 播放记录相关
  // ---------------------------------------------------------------------------
  // 保存播放进度
  const saveCurrentPlayProgress = async () => {
    if (
      !artPlayerRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current ||
      !videoTitleRef.current ||
      !detailRef.current?.source_name
    ) {
      return;
    }

    const player = artPlayerRef.current;
    const currentTime = player.currentTime || 0;
    const duration = player.duration || 0;

    // 如果播放时间太短（少于5秒）或者视频时长无效，不保存
    if (currentTime < 1 || !duration) {
      return;
    }

    try {
      await savePlayRecord(currentSourceRef.current, currentIdRef.current, {
        title: videoTitleRef.current,
        source_name: detailRef.current?.source_name || '',
        year: detailRef.current?.year,
        cover: detailRef.current?.poster || '',
        index: currentEpisodeIndexRef.current + 1, // 转换为1基索引
        total_episodes: detailRef.current?.episodes.length || 1,
        play_time: Math.floor(currentTime),
        total_time: Math.floor(duration),
        save_time: Date.now(),
        search_title: searchTitle,
      });

      lastSaveTimeRef.current = Date.now();
      console.log('播放进度已保存:', {
        title: videoTitleRef.current,
        episode: currentEpisodeIndexRef.current + 1,
        year: detailRef.current?.year,
        progress: `${Math.floor(currentTime)}/${Math.floor(duration)}`,
      });
    } catch (err) {
      console.error('保存播放进度失败:', err);
    }
  };

  useEffect(() => {
    // 页面即将卸载时保存播放进度和清理资源
    const handleBeforeUnload = () => {
      saveCurrentPlayProgress();
      releaseWakeLock();
      cleanupPlayer();
    };

    // 页面可见性变化时保存播放进度和释放 Wake Lock
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveCurrentPlayProgress();
        releaseWakeLock();
      } else if (document.visibilityState === 'visible') {
        // 页面重新可见时，如果正在播放则重新请求 Wake Lock
        if (artPlayerRef.current && !artPlayerRef.current.paused) {
          requestWakeLock();
        }
      }
    };

    // 添加事件监听器
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      // 清理事件监听器
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentEpisodeIndex, detail, artPlayerRef.current]);

  // 清理定时器
  useEffect(() => {
    return () => {
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 收藏相关
  // ---------------------------------------------------------------------------
  // 每当 source 或 id 变化时检查收藏状态
  useEffect(() => {
    if (!currentSource || !currentId) return;
    (async () => {
      try {
        const fav = await isFavorited(currentSource, currentId);
        setFavorited(fav);
      } catch (err) {
        console.error('检查收藏状态失败:', err);
      }
    })();
  }, [currentSource, currentId]);

  // 监听收藏数据更新事件
  useEffect(() => {
    if (!currentSource || !currentId) return;

    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (favorites: Record<string, any>) => {
        const key = generateStorageKey(currentSource, currentId);
        const isFav = !!favorites[key];
        setFavorited(isFav);
      }
    );

    return unsubscribe;
  }, [currentSource, currentId]);

  // 切换收藏
  const handleToggleFavorite = async () => {
    if (
      !videoTitleRef.current ||
      !detailRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current
    )
      return;

    try {
      if (favorited) {
        // 如果已收藏，删除收藏
        await deleteFavorite(currentSourceRef.current, currentIdRef.current);
        setFavorited(false);
      } else {
        // 如果未收藏，添加收藏
        await saveFavorite(currentSourceRef.current, currentIdRef.current, {
          title: videoTitleRef.current,
          source_name: detailRef.current?.source_name || '',
          year: detailRef.current?.year,
          cover: detailRef.current?.poster || '',
          total_episodes: detailRef.current?.episodes.length || 1,
          save_time: Date.now(),
          search_title: searchTitle,
        });
        setFavorited(true);
      }
    } catch (err) {
      console.error('切换收藏失败:', err);
    }
  };

  useEffect(() => {
    if (
      !Artplayer ||
      !Hls ||
      !videoUrl ||
      loading ||
      currentEpisodeIndex === null ||
      !artRef.current
    ) {
      return;
    }

    // 确保选集索引有效
    if (
      !detail ||
      !detail.episodes ||
      currentEpisodeIndex >= detail.episodes.length ||
      currentEpisodeIndex < 0
    ) {
      setError(`选集索引无效，当前共 ${totalEpisodes} 集`);
      return;
    }

    if (!videoUrl) {
      setError('视频地址无效');
      return;
    }
    console.log(videoUrl);

    // 检测是否为WebKit浏览器
    const isWebkit =
      typeof window !== 'undefined' &&
      typeof (window as any).webkitConvertPointFromNodeToPage === 'function';

    // 为每次新视频拉流启动 10 秒看门狗：避免死链/静默阻塞让页面无限停留在「视频加载中...」
    clearStartupWatchdog();
    const watchdogTargetUrl = videoUrl;
    startupWatchdogRef.current = setTimeout(() => {
      startupWatchdogRef.current = null;
      if (videoUrlRef.current !== watchdogTargetUrl) return;
      const videoEl = artPlayerRef.current?.video as
        | HTMLVideoElement
        | undefined;
      if (videoEl && videoEl.readyState >= 3) {
        setIsVideoLoading(false);
        return;
      }
      console.warn('视频起播超时，尝试自动切换备用播放源:', watchdogTargetUrl);
      triggerPlaybackFailureRef.current(
        '当前播放源响应超时，请点击右侧「换源」切换其他线路'
      );
    }, PLAYBACK_STARTUP_WATCHDOG_MS);

    // 非WebKit浏览器且播放器已存在，使用switch方法切换
    if (!isWebkit && artPlayerRef.current) {
      artPlayerRef.current.switch = videoUrl;
      artPlayerRef.current.title = `${videoTitle} - 第${currentEpisodeIndex + 1
        }集`;
      artPlayerRef.current.poster = videoCover;
      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
      return;
    }

    // WebKit浏览器或首次创建：销毁之前的播放器实例并创建新的
    if (artPlayerRef.current) {
      cleanupPlayer();
    }

    try {
      // 创建新的播放器实例
      Artplayer.PLAYBACK_RATE = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
      Artplayer.USE_RAF = false;
      Artplayer.FULLSCREEN_WEB_IN_BODY = true;

      artPlayerRef.current = new Artplayer({
        container: artRef.current,
        url: videoUrl,
        poster: videoCover,
        volume: 0.7,
        isLive: false,
        muted: false,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: false,
        screenshot: false,
        setting: true,
        loop: false,
        flip: false,
        playbackRate: true,
        aspectRatio: false,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: false,
        miniProgressBar: false,
        mutex: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        theme: '#22c55e',
        lang: 'zh-cn',
        hotkey: false,
        fastForward: true,
        autoOrientation: true,
        lock: true,
        moreVideoAttr: {
          crossOrigin: 'anonymous',
        },
        // HLS 支持配置
        customType: {
          m3u8: function (video: HTMLVideoElement, url: string) {
            if (!Hls) {
              console.error('HLS.js 未加载');
              return;
            }

            if (video.hls) {
              video.hls.destroy();
            }
            const hls = new Hls({
              debug: false, // 关闭日志
              enableWorker: true, // WebWorker 解码，降低主线程压力
              lowLatencyMode: false, // 点播无需低延迟，关闭后缓冲更充足，弱网下不易卡顿

              /* 缓冲/内存相关 */
              maxBufferLength: 60, // 前向缓冲最大 60s，出网带宽小的源可提前缓冲，减少卡顿
              maxMaxBufferLength: 120, // 网络较差时允许缓冲区扩大到 120s
              backBufferLength: 30, // 仅保留 30s 已播放内容，避免内存占用
              maxBufferSize: 100 * 1000 * 1000, // 约 100MB，超出后触发清理

              /* 始终启用自定义 loader，以支持 Probe-to-Play 缓存复用与按开关去广告 */
              loader: CustomHlsJsLoader,
            });

            hls.loadSource(url);
            hls.attachMedia(video);
            video.hls = hls;

            ensureVideoSource(video, url);

            let networkErrorRetries = 0;
            let mediaErrorRetries = 0;
            let fatalHandled = false;

            hls.on(Hls.Events.ERROR, function (event: any, data: any) {
              console.error('HLS Error:', event, data);
              if (!data?.fatal || fatalHandled) {
                return;
              }

              const httpCode = Number(data?.response?.code || 0);
              const isDefinitiveBadSource =
                httpCode === 403 ||
                httpCode === 404 ||
                httpCode === 410 ||
                data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR;

              if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                if (!isDefinitiveBadSource && networkErrorRetries < 1) {
                  networkErrorRetries += 1;
                  console.log('网络错误，尝试恢复 (1/1)...');
                  hls.startLoad();
                  return;
                }
                fatalHandled = true;
                hls.destroy();
                triggerPlaybackFailureRef.current(
                  httpCode
                    ? `当前播放源返回错误 (HTTP ${httpCode})，请尝试切换其他线路`
                    : '当前播放源网络加载失败，请尝试切换其他线路'
                );
                return;
              }

              if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                if (mediaErrorRetries < 1) {
                  mediaErrorRetries += 1;
                  console.log('媒体错误，尝试恢复 (1/1)...');
                  hls.recoverMediaError();
                  return;
                }
                fatalHandled = true;
                hls.destroy();
                triggerPlaybackFailureRef.current(
                  '当前播放源解码异常，请尝试切换其他线路'
                );
                return;
              }

              fatalHandled = true;
              console.log('无法恢复的错误');
              hls.destroy();
              triggerPlaybackFailureRef.current(
                '当前播放源无法播放，请尝试切换其他线路'
              );
            });
          },
        },
        icons: {
          loading:
            '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MCIgaGVpZ2h0PSI1MCIgdmlld0JveD0iMCAwIDUwIDUwIj48cGF0aCBkPSJNMjUuMjUxIDYuNDYxYy0xMC4zMTggMC0xOC42ODMgOC4zNjUtMTguNjgzIDE4LjY4M2g0LjA2OGMwLTguMDcgNi41NDUtMTQuNjE1IDE0LjYxNS0xNC42MTVWNi40NjF6IiBmaWxsPSIjMDA5Njg4Ij48YW5pbWF0ZVRyYW5zZm9ybSBhdHRyaWJ1dGVOYW1lPSJ0cmFuc2Zvcm0iIGF0dHJpYnV0ZVR5cGU9IlhNTCIgZHVyPSIxcyIgZnJvbT0iMCAyNSAyNSIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiIHRvPSIzNjAgMjUgMjUiIHR5cGU9InJvdGF0ZSIvPjwvcGF0aD48L3N2Zz4=">',
        },
        settings: [
          {
            html: '去广告',
            icon: '<text x="50%" y="50%" font-size="20" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="#ffffff">AD</text>',
            tooltip: blockAdEnabled ? '已开启' : '已关闭',
            onClick() {
              const newVal = !blockAdEnabled;
              try {
                localStorage.setItem('enable_blockad', String(newVal));
                if (artPlayerRef.current) {
                  resumeTimeRef.current = artPlayerRef.current.currentTime;
                  if (
                    artPlayerRef.current.video &&
                    artPlayerRef.current.video.hls
                  ) {
                    artPlayerRef.current.video.hls.destroy();
                  }
                  artPlayerRef.current.destroy();
                  artPlayerRef.current = null;
                }
                setBlockAdEnabled(newVal);
              } catch (_) {
                // ignore
              }
              return newVal ? '当前开启' : '当前关闭';
            },
          },
          {
            name: '跳过片头片尾',
            html: '跳过片头片尾',
            switch: skipConfigRef.current.enable,
            onSwitch: function (item) {
              const newConfig = {
                ...skipConfigRef.current,
                enable: !item.switch,
              };
              handleSkipConfigChange(newConfig);
              return !item.switch;
            },
          },
          {
            html: '删除跳过配置',
            onClick: function () {
              handleSkipConfigChange({
                enable: false,
                intro_time: 0,
                outro_time: 0,
              });
              return '';
            },
          },
          {
            name: '设置片头',
            html: '设置片头',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
            tooltip:
              skipConfigRef.current.intro_time === 0
                ? '设置片头时间'
                : `${formatTime(skipConfigRef.current.intro_time)}`,
            onClick: function () {
              const currentTime = artPlayerRef.current?.currentTime || 0;
              if (currentTime > 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  intro_time: currentTime,
                };
                handleSkipConfigChange(newConfig);
                return `${formatTime(currentTime)}`;
              }
            },
          },
          {
            name: '设置片尾',
            html: '设置片尾',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
            tooltip:
              skipConfigRef.current.outro_time >= 0
                ? '设置片尾时间'
                : `-${formatTime(-skipConfigRef.current.outro_time)}`,
            onClick: function () {
              const outroTime =
                -(
                  artPlayerRef.current?.duration -
                  artPlayerRef.current?.currentTime
                ) || 0;
              if (outroTime < 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  outro_time: outroTime,
                };
                handleSkipConfigChange(newConfig);
                return `-${formatTime(-outroTime)}`;
              }
            },
          },
        ],
        // 控制栏配置
        controls: [
          {
            position: 'left',
            index: 13,
            html: '<i class="art-icon flex"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" fill="currentColor"/></svg></i>',
            tooltip: '播放下一集',
            click: function () {
              handleNextEpisode();
            },
          },
        ],
      });

      // 监听播放器事件
      artPlayerRef.current.on('ready', () => {
        setError(null);

        // 播放器就绪后，如果正在播放则请求 Wake Lock
        if (artPlayerRef.current && !artPlayerRef.current.paused) {
          requestWakeLock();
        }
      });

      // 监听播放状态变化，控制 Wake Lock
      artPlayerRef.current.on('play', () => {
        requestWakeLock();
      });

      artPlayerRef.current.on('pause', () => {
        releaseWakeLock();
        saveCurrentPlayProgress();
      });

      // 如果播放器初始化时已经在播放状态，则请求 Wake Lock
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        requestWakeLock();
      }

      artPlayerRef.current.on('video:volumechange', () => {
        lastVolumeRef.current = artPlayerRef.current.volume;
      });
      artPlayerRef.current.on('video:ratechange', () => {
        lastPlaybackRateRef.current = artPlayerRef.current.playbackRate;
      });

      // 监听视频可播放事件，这时恢复播放进度更可靠
      artPlayerRef.current.on('video:canplay', () => {
        // 若存在需要恢复的播放进度，则跳转
        if (resumeTimeRef.current && resumeTimeRef.current > 0) {
          try {
            const duration = artPlayerRef.current.duration || 0;
            let target = resumeTimeRef.current;
            if (duration && target >= duration - 2) {
              target = Math.max(0, duration - 5);
            }
            artPlayerRef.current.currentTime = target;
            console.log('成功恢复播放进度到:', resumeTimeRef.current);
          } catch (err) {
            console.warn('恢复播放进度失败:', err);
          }
        }
        resumeTimeRef.current = null;

        setTimeout(() => {
          if (
            Math.abs(artPlayerRef.current.volume - lastVolumeRef.current) > 0.01
          ) {
            artPlayerRef.current.volume = lastVolumeRef.current;
          }
          if (
            Math.abs(
              artPlayerRef.current.playbackRate - lastPlaybackRateRef.current
            ) > 0.01 &&
            isWebkit
          ) {
            artPlayerRef.current.playbackRate = lastPlaybackRateRef.current;
          }
          artPlayerRef.current.notice.show = '';
        }, 0);

        // 隐藏换源加载状态并清理超时看门狗
        clearStartupWatchdog();
        waitingForFailoverRef.current = false;
        setPlaybackError(null);
        setVideoLoadingMessage('');
        setIsVideoLoading(false);
      });

      // 兜底：部分浏览器在 playing 或 loadeddata 时才视为可播放
      artPlayerRef.current.on('video:playing', () => {
        clearStartupWatchdog();
        waitingForFailoverRef.current = false;
        setPlaybackError(null);
        setVideoLoadingMessage('');
        setIsVideoLoading(false);
      });

      artPlayerRef.current.on('video:loadeddata', () => {
        const videoEl = artPlayerRef.current?.video as
          | HTMLVideoElement
          | undefined;
        if (videoEl && videoEl.readyState >= 3) {
          clearStartupWatchdog();
          waitingForFailoverRef.current = false;
          setPlaybackError(null);
          setVideoLoadingMessage('');
          setIsVideoLoading(false);
        }
      });

      // 监听视频时间更新事件，实现跳过片头片尾
      artPlayerRef.current.on('video:timeupdate', () => {
        if (!skipConfigRef.current.enable) return;

        const currentTime = artPlayerRef.current.currentTime || 0;
        const duration = artPlayerRef.current.duration || 0;
        const now = Date.now();

        // 限制跳过检查频率为1.5秒一次
        if (now - lastSkipCheckRef.current < 1500) return;
        lastSkipCheckRef.current = now;

        // 跳过片头
        if (
          skipConfigRef.current.intro_time > 0 &&
          currentTime < skipConfigRef.current.intro_time
        ) {
          artPlayerRef.current.currentTime = skipConfigRef.current.intro_time;
          artPlayerRef.current.notice.show = `已跳过片头 (${formatTime(
            skipConfigRef.current.intro_time
          )})`;
        }

        // 跳过片尾
        if (
          skipConfigRef.current.outro_time < 0 &&
          duration > 0 &&
          currentTime >
          artPlayerRef.current.duration + skipConfigRef.current.outro_time
        ) {
          if (
            currentEpisodeIndexRef.current <
            (detailRef.current?.episodes?.length || 1) - 1
          ) {
            handleNextEpisode();
          } else {
            artPlayerRef.current.pause();
          }
          artPlayerRef.current.notice.show = `已跳过片尾 (${formatTime(
            skipConfigRef.current.outro_time
          )})`;
        }
      });

      artPlayerRef.current.on('error', (err: any) => {
        console.error('播放器错误:', err);
        if (artPlayerRef.current.currentTime > 0) {
          return;
        }
      });

      // 监听视频播放结束事件：释放 Wake Lock 并自动播放下一集
      artPlayerRef.current.on('video:ended', () => {
        releaseWakeLock();

        const d = detailRef.current;
        const idx = currentEpisodeIndexRef.current;
        if (d && d.episodes && idx < d.episodes.length - 1) {
          setTimeout(() => {
            failedVideoUrlsRef.current.clear();
            autoFailoverCountRef.current = 0;
            waitingForFailoverRef.current = false;
            setPlaybackError(null);
            setCurrentEpisodeIndex(idx + 1);
          }, 1000);
        }
      });

      artPlayerRef.current.on('video:timeupdate', () => {
        const now = Date.now();
        let interval = 5000;
        const runtimeStorageType =
          (typeof window !== 'undefined' &&
            (window as any).RUNTIME_CONFIG?.STORAGE_TYPE) ||
          process.env.NEXT_PUBLIC_STORAGE_TYPE;
        if (runtimeStorageType === 'upstash') {
          interval = 20000;
        } else if (runtimeStorageType === 'd1') {
          interval = 15000;
        }
        if (now - lastSaveTimeRef.current > interval) {
          saveCurrentPlayProgress();
          lastSaveTimeRef.current = now;
        }
      });

      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
    } catch (err) {
      console.error('创建播放器失败:', err);
      setError('播放器初始化失败');
    }
  }, [Artplayer, Hls, videoUrl, loading, blockAdEnabled, playbackReloadNonce]);

  // 当组件卸载时清理定时器、Wake Lock 和播放器资源
  useEffect(() => {
    return () => {
      clearStartupWatchdog();

      // 清理定时器
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }

      // 释放 Wake Lock
      releaseWakeLock();

      // 销毁播放器实例
      cleanupPlayer();
    };
  }, []);

  if (loading) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 动画影院图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>
                  {loadingStage === 'searching' && '🔍'}
                  {loadingStage === 'preferring' && '⚡'}
                  {loadingStage === 'fetching' && '🎬'}
                  {loadingStage === 'ready' && '✨'}
                </div>
                {/* 旋转光环 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl opacity-20 animate-spin'></div>
              </div>

              {/* 浮动粒子效果 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-green-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-lime-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 进度指示器 */}
            <div className='mb-6 w-80 mx-auto'>
              <div className='flex justify-center space-x-2 mb-4'>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${loadingStage === 'searching' || loadingStage === 'fetching'
                    ? 'bg-green-500 scale-125'
                    : loadingStage === 'preferring' ||
                      loadingStage === 'ready'
                      ? 'bg-green-500'
                      : 'bg-gray-300'
                    }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${loadingStage === 'preferring'
                    ? 'bg-green-500 scale-125'
                    : loadingStage === 'ready'
                      ? 'bg-green-500'
                      : 'bg-gray-300'
                    }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${loadingStage === 'ready'
                    ? 'bg-green-500 scale-125'
                    : 'bg-gray-300'
                    }`}
                ></div>
              </div>

              {/* 进度条 */}
              <div className='w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden'>
                <div
                  className='h-full bg-gradient-to-r from-green-500 to-emerald-600 rounded-full transition-all duration-1000 ease-out'
                  style={{
                    width:
                      loadingStage === 'searching' ||
                        loadingStage === 'fetching'
                        ? '33%'
                        : loadingStage === 'preferring'
                          ? '66%'
                          : '100%',
                  }}
                ></div>
              </div>
            </div>

            {/* 加载消息 */}
            <div className='space-y-2'>
              <p className='text-xl font-semibold text-gray-800 dark:text-gray-200 animate-pulse'>
                {loadingMessage}
              </p>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  if (error) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 错误图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>😵</div>
                {/* 脉冲效果 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl opacity-20 animate-pulse'></div>
              </div>

              {/* 浮动错误粒子 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-red-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-orange-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-yellow-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 错误信息 */}
            <div className='space-y-4 mb-8'>
              <h2 className='text-2xl font-bold text-gray-800 dark:text-gray-200'>
                哎呀，出现了一些问题
              </h2>
              <div className='bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4'>
                <p className='text-red-600 dark:text-red-400 font-medium'>
                  {error}
                </p>
              </div>
              <p className='text-sm text-gray-500 dark:text-gray-400'>
                请检查网络连接或尝试刷新页面
              </p>
            </div>

            {/* 操作按钮 */}
            <div className='space-y-3'>
              <button
                onClick={() =>
                  videoTitle
                    ? router.push(`/search?q=${encodeURIComponent(videoTitle)}`)
                    : router.back()
                }
                className='w-full px-6 py-3 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-xl font-medium hover:from-green-600 hover:to-emerald-700 transform hover:scale-105 transition-all duration-200 shadow-lg hover:shadow-xl'
              >
                {videoTitle ? '🔍 返回搜索' : '← 返回上页'}
              </button>

              <button
                onClick={() => window.location.reload()}
                className='w-full px-6 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-xl font-medium hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors duration-200'
              >
                🔄 重新尝试
              </button>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout activePath='/play'>
      <div className='flex flex-col gap-3 py-4 px-5 lg:px-[3rem] 2xl:px-20'>
        {/* 第一行：影片标题 */}
        <div className='py-1'>
          <h1 className='text-xl font-semibold text-gray-900 dark:text-gray-100'>
            {videoTitle || '影片标题'}
            {totalEpisodes > 1 && (
              <span className='text-gray-500 dark:text-gray-400'>
                {` > ${detail?.episodes_titles?.[currentEpisodeIndex] || `第 ${currentEpisodeIndex + 1} 集`}`}
              </span>
            )}
          </h1>
        </div>
        {/* 第二行：播放器和选集 */}
        <div className='space-y-2'>
          {/* 折叠控制 - 仅在 lg 及以上屏幕显示 */}
          <div className='hidden lg:flex justify-end'>
            <button
              onClick={() =>
                setIsEpisodeSelectorCollapsed(!isEpisodeSelectorCollapsed)
              }
              className='group relative flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-white/80 hover:bg-white dark:bg-gray-800/80 dark:hover:bg-gray-800 backdrop-blur-sm border border-gray-200/50 dark:border-gray-700/50 shadow-sm hover:shadow-md transition-all duration-200'
              title={
                isEpisodeSelectorCollapsed ? '显示选集面板' : '隐藏选集面板'
              }
            >
              <svg
                className={`w-3.5 h-3.5 text-gray-500 dark:text-gray-400 transition-transform duration-200 ${isEpisodeSelectorCollapsed ? 'rotate-180' : 'rotate-0'
                  }`}
                fill='none'
                stroke='currentColor'
                viewBox='0 0 24 24'
              >
                <path
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth='2'
                  d='M9 5l7 7-7 7'
                />
              </svg>
              <span className='text-xs font-medium text-gray-600 dark:text-gray-300'>
                {isEpisodeSelectorCollapsed ? '显示' : '隐藏'}
              </span>

              {/* 精致的状态指示点 */}
              <div
                className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full transition-all duration-200 ${isEpisodeSelectorCollapsed
                  ? 'bg-orange-400 animate-pulse'
                  : 'bg-green-400'
                  }`}
              ></div>
            </button>
          </div>

          <div
            className={`grid gap-4 lg:h-[500px] xl:h-[650px] 2xl:h-[750px] transition-all duration-300 ease-in-out ${isEpisodeSelectorCollapsed
              ? 'grid-cols-1'
              : 'grid-cols-1 md:grid-cols-4'
              }`}
          >
            {/* 播放器 */}
            <div
              className={`h-full transition-all duration-300 ease-in-out rounded-xl border border-white/0 dark:border-white/30 ${isEpisodeSelectorCollapsed ? 'col-span-1' : 'md:col-span-3'
                }`}
            >
              <div className='relative w-full h-[300px] lg:h-full'>
                <div
                  ref={artRef}
                  className='bg-black w-full h-full rounded-xl overflow-hidden shadow-lg'
                ></div>

                {/* 换源加载蒙层 */}
                {isVideoLoading && (
                  <div className='absolute inset-0 bg-black/85 backdrop-blur-sm rounded-xl flex items-center justify-center z-[500] transition-all duration-300'>
                    <div className='text-center max-w-md mx-auto px-6'>
                      {/* 动画影院图标 */}
                      <div className='relative mb-8'>
                        <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                          <div className='text-white text-4xl'>🎬</div>
                          {/* 旋转光环 */}
                          <div className='absolute -inset-2 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl opacity-20 animate-spin'></div>
                        </div>

                        {/* 浮动粒子效果 */}
                        <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                          <div className='absolute top-2 left-2 w-2 h-2 bg-green-400 rounded-full animate-bounce'></div>
                          <div
                            className='absolute top-4 right-4 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-bounce'
                            style={{ animationDelay: '0.5s' }}
                          ></div>
                          <div
                            className='absolute bottom-3 left-6 w-1 h-1 bg-lime-400 rounded-full animate-bounce'
                            style={{ animationDelay: '1s' }}
                          ></div>
                        </div>
                      </div>

                      {/* 换源消息 */}
                      <div className='space-y-2'>
                        <p className='text-xl font-semibold text-white animate-pulse'>
                          {videoLoadingMessage ||
                            (videoLoadingStage === 'sourceChanging'
                              ? '🔄 切换播放源...'
                              : '🔄 视频加载中...')}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* 播放失败非阻塞提示蒙层（保留右侧选集/换源可点击） */}
                {!isVideoLoading && playbackError && (
                  <div className='absolute inset-0 bg-black/85 backdrop-blur-sm rounded-xl flex items-center justify-center z-[500] px-6'>
                    <div className='text-center max-w-md mx-auto space-y-4'>
                      <div className='text-4xl'>⚠️</div>
                      <p className='text-base font-medium text-white'>
                        {playbackError}
                      </p>
                      <div className='flex flex-wrap items-center justify-center gap-3'>
                        {availableSources.length > 1 && (
                          <button
                            onClick={() => {
                              const nextCandidate = pickNextFailoverCandidate();
                              if (nextCandidate) {
                                autoFailoverCountRef.current = 0;
                                switchToFailoverSource(nextCandidate);
                              } else {
                                const fallbackAlt = availableSources.find(
                                  (s) =>
                                    !(
                                      s.source === currentSource &&
                                      s.id === currentId
                                    ) &&
                                    s.episodes &&
                                    s.episodes.length > 0
                                );
                                if (fallbackAlt) {
                                  failedVideoUrlsRef.current.clear();
                                  autoFailoverCountRef.current = 0;
                                  switchToFailoverSource(fallbackAlt);
                                }
                              }
                            }}
                            className='px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-sm font-medium rounded-lg transition-colors'
                          >
                            🔄 切换其他线路
                          </button>
                        )}
                        <button
                          onClick={() => {
                            if (videoUrlRef.current) {
                              failedVideoUrlsRef.current.delete(
                                videoUrlRef.current
                              );
                            }
                            autoFailoverCountRef.current = 0;
                            setPlaybackError(null);
                            setVideoLoadingMessage('');
                            setVideoLoadingStage('initing');
                            setIsVideoLoading(true);
                            setPlaybackReloadNonce((n) => n + 1);
                          }}
                          className='px-4 py-2 bg-white/15 hover:bg-white/25 text-white text-sm font-medium rounded-lg transition-colors'
                        >
                          ↻ 重试当前源
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 选集和换源 - 在移动端始终显示，在 lg 及以上可折叠 */}
            <div
              className={`h-[300px] lg:h-full md:overflow-hidden transition-all duration-300 ease-in-out ${isEpisodeSelectorCollapsed
                ? 'md:col-span-1 lg:hidden lg:opacity-0 lg:scale-95'
                : 'md:col-span-1 lg:opacity-100 lg:scale-100'
                }`}
            >
              <EpisodeSelector
                totalEpisodes={totalEpisodes}
                episodes_titles={detail?.episodes_titles || []}
                value={currentEpisodeIndex + 1}
                onChange={handleEpisodeChange}
                onSourceChange={handleSourceChange}
                currentSource={currentSource}
                currentId={currentId}
                videoTitle={searchTitle || videoTitle}
                availableSources={availableSources}
                sourceSearchLoading={sourceSearchLoading}
                sourceSearchError={sourceSearchError}
                precomputedVideoInfo={precomputedVideoInfo}
                isVideoLoading={isVideoLoading}
              />
            </div>
          </div>
        </div>

        {/* 详情展示 */}
        <div className='grid grid-cols-1 md:grid-cols-4 gap-4'>
          {/* 文字区 */}
          <div className='md:col-span-3'>
            <div className='p-6 flex flex-col min-h-0'>
              {/* 标题 */}
              <h1 className='text-3xl font-bold mb-2 tracking-wide flex items-center flex-shrink-0 text-center md:text-left w-full'>
                {videoTitle || '影片标题'}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleFavorite();
                  }}
                  className='ml-3 flex-shrink-0 hover:opacity-80 transition-opacity'
                >
                  <FavoriteIcon filled={favorited} />
                </button>
              </h1>

              {/* 关键信息行 */}
              <div className='flex flex-wrap items-center gap-3 text-base mb-4 opacity-80 flex-shrink-0'>
                {detail?.class && (
                  <span className='text-green-600 font-semibold'>
                    {detail.class}
                  </span>
                )}
                {(detail?.year || videoYear) && (
                  <span>{detail?.year || videoYear}</span>
                )}
                {detail?.source_name && (
                  <span className='border border-gray-500/60 px-2 py-[1px] rounded'>
                    {detail.source_name}
                  </span>
                )}
                {detail?.type_name && <span>{detail.type_name}</span>}
              </div>
              {/* 剧情简介 */}
              {detail?.desc && (
                <div
                  className='mt-0 text-base leading-relaxed opacity-90 overflow-y-auto pr-2 flex-1 min-h-0 scrollbar-hide'
                  style={{ whiteSpace: 'pre-line' }}
                >
                  {detail.desc}
                </div>
              )}
            </div>
          </div>

          {/* 封面展示 */}
          <div className='hidden md:block md:col-span-1 md:order-first'>
            <div className='pl-0 py-4 pr-6'>
              <div className='relative bg-gray-300 dark:bg-gray-700 aspect-[2/3] flex items-center justify-center rounded-xl overflow-hidden'>
                {videoCover ? (
                  <>
                    <img
                      src={processImageUrl(videoCover)}
                      alt={videoTitle}
                      className='w-full h-full object-cover'
                    />

                    {/* 豆瓣链接按钮 */}
                    {videoDoubanId !== 0 && (
                      <a
                        href={`https://movie.douban.com/subject/${videoDoubanId.toString()}`}
                        target='_blank'
                        rel='noopener noreferrer'
                        className='absolute top-3 left-3'
                      >
                        <div className='bg-green-500 text-white text-xs font-bold w-8 h-8 rounded-full flex items-center justify-center shadow-md hover:bg-green-600 hover:scale-[1.1] transition-all duration-300 ease-out'>
                          <svg
                            width='16'
                            height='16'
                            viewBox='0 0 24 24'
                            fill='none'
                            stroke='currentColor'
                            strokeWidth='2'
                            strokeLinecap='round'
                            strokeLinejoin='round'
                          >
                            <path d='M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'></path>
                            <path d='M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'></path>
                          </svg>
                        </div>
                      </a>
                    )}
                  </>
                ) : (
                  <span className='text-gray-600 dark:text-gray-400'>
                    封面图片
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </PageLayout>
  );
}

// FavoriteIcon 组件
const FavoriteIcon = ({ filled }: { filled: boolean }) => {
  if (filled) {
    return (
      <svg
        className='h-7 w-7'
        viewBox='0 0 24 24'
        xmlns='http://www.w3.org/2000/svg'
      >
        <path
          d='M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'
          fill='#ef4444' /* Tailwind red-500 */
          stroke='#ef4444'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        />
      </svg>
    );
  }
  return (
    <Heart className='h-7 w-7 stroke-[1] text-gray-600 dark:text-gray-300' />
  );
};

export default function PlayPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <PlayPageClient />
    </Suspense>
  );
}
