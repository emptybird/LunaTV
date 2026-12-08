/* eslint-disable @next/next/no-img-element */

import { ArrowDownUp } from 'lucide-react';
import { useRouter } from 'next/navigation';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  sortAvailableSourcesForDisplay,
  SourceVideoInfo,
} from '@/lib/source-ranking';
import { SearchResult } from '@/lib/types';
import { getVideoResolutionFromM3u8, processImageUrl } from '@/lib/utils';

// 定义视频信息类型
type VideoInfo = SourceVideoInfo;

interface EpisodeSelectorProps {
  /** 总集数 */
  totalEpisodes: number;
  /** 剧集标题 */
  episodes_titles: string[];
  /** 每页显示多少集，默认 50 */
  episodesPerPage?: number;
  /** 当前选中的集数（1 开始） */
  value?: number;
  /** 用户点击选集后的回调 */
  onChange?: (episodeNumber: number) => void;
  /** 换源相关 */
  onSourceChange?: (source: string, id: string, title: string) => void;
  currentSource?: string;
  currentId?: string;
  videoTitle?: string;
  videoYear?: string;
  availableSources?: SearchResult[];
  sourceSearchLoading?: boolean;
  sourceSearchError?: string | null;
  /** 预计算的测速结果，避免重复测速 */
  precomputedVideoInfo?: Map<string, VideoInfo>;
  /** 主播放器是否正在初次加载/换源加载，加载完成前暂停后台换源测速以免抢占带宽 */
  isVideoLoading?: boolean;
}

/**
 * 选集组件，支持分页、自动滚动聚焦当前分页标签，以及换源功能。
 */
const EpisodeSelector: React.FC<EpisodeSelectorProps> = ({
  totalEpisodes,
  episodes_titles,
  episodesPerPage = 50,
  value = 1,
  onChange,
  onSourceChange,
  currentSource,
  currentId,
  videoTitle,
  availableSources = [],
  sourceSearchLoading = false,
  sourceSearchError = null,
  precomputedVideoInfo,
  isVideoLoading = false,
}) => {
  const router = useRouter();
  const pageCount = Math.ceil(totalEpisodes / episodesPerPage);

  // 存储每个源的视频信息
  const [videoInfoMap, setVideoInfoMap] = useState<Map<string, VideoInfo>>(
    new Map()
  );
  const [attemptedSources, setAttemptedSources] = useState<Set<string>>(
    new Set()
  );

  // 使用 ref 来避免闭包问题
  const attemptedSourcesRef = useRef<Set<string>>(new Set());
  const videoInfoMapRef = useRef<Map<string, VideoInfo>>(new Map());

  // 同步状态到 ref
  useEffect(() => {
    attemptedSourcesRef.current = attemptedSources;
  }, [attemptedSources]);

  useEffect(() => {
    videoInfoMapRef.current = videoInfoMap;
  }, [videoInfoMap]);

  // 主要的 tab 状态：'episodes' 或 'sources'
  // 当只有一集时默认展示 "换源"，并隐藏 "选集" 标签
  const [activeTab, setActiveTab] = useState<'episodes' | 'sources'>(
    totalEpisodes > 1 ? 'episodes' : 'sources'
  );

  // 当前分页索引（0 开始）
  const initialPage = Math.floor((value - 1) / episodesPerPage);
  const [currentPage, setCurrentPage] = useState<number>(initialPage);

  // 是否倒序显示
  const [descending, setDescending] = useState<boolean>(false);

  // 根据 descending 状态计算实际显示的分页索引
  const displayPage = useMemo(() => {
    if (descending) {
      return pageCount - 1 - currentPage;
    }
    return currentPage;
  }, [currentPage, descending, pageCount]);

  // 获取视频信息的函数 - 移除 attemptedSources 依赖避免不必要的重新创建
  const getVideoInfo = useCallback(async (source: SearchResult) => {
    const sourceKey = `${source.source}-${source.id}`;

    // 使用 ref 获取最新的状态，避免闭包问题
    if (attemptedSourcesRef.current.has(sourceKey)) {
      return;
    }

    // 获取当前集（默认第 1 集）的 URL，便于与起播复用连接
    if (!source.episodes || source.episodes.length === 0) {
      return;
    }
    const targetIndex = Math.min(
      Math.max(0, value - 1),
      source.episodes.length - 1
    );
    const episodeUrl = source.episodes[targetIndex] || source.episodes[0];

    // 标记为已尝试（同步更新 ref，避免并发重复测速）
    attemptedSourcesRef.current.add(sourceKey);
    setAttemptedSources((prev) => new Set(prev).add(sourceKey));

    try {
      const info = await getVideoResolutionFromM3u8(episodeUrl, 4500);
      setVideoInfoMap((prev) => new Map(prev).set(sourceKey, info));
    } catch (error) {
      // 失败时保存错误状态
      setVideoInfoMap((prev) =>
        new Map(prev).set(sourceKey, {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
        })
      );
    }
  }, [value]);

  // 当有预计算结果时，先合并到videoInfoMap中（含失败源，避免挂载后立刻二次重测）
  useEffect(() => {
    if (precomputedVideoInfo && precomputedVideoInfo.size > 0) {
      setVideoInfoMap((prev) => {
        const newMap = new Map(prev);
        precomputedVideoInfo.forEach((info, key) => {
          newMap.set(key, info);
        });
        return newMap;
      });

      setAttemptedSources((prev) => {
        const newSet = new Set(prev);
        precomputedVideoInfo.forEach((_info, key) => {
          newSet.add(key);
        });
        return newSet;
      });

      // 同步更新 ref，确保 getVideoInfo 能立即看到更新（含测速失败/超时的源）
      precomputedVideoInfo.forEach((_info, key) => {
        attemptedSourcesRef.current.add(key);
      });
    }
  }, [precomputedVideoInfo]);

  // 读取本地"优选和测速"开关，默认开启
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

  // 当切换到换源tab、主播放器已完成起播并且有源数据时，低并发异步补测尚未测速的源
  useEffect(() => {
    let cancelled = false;

    const fetchVideoInfosInBatches = async () => {
      if (
        !optimizationEnabled || // 若关闭测速则直接退出
        isVideoLoading || // 主视频尚未 canplay，禁止后台测速抢占带宽
        activeTab !== 'sources' ||
        availableSources.length === 0
      ) {
        return;
      }

      // 筛选出尚未测速的播放源
      const pendingSources = availableSources.filter((source) => {
        const sourceKey = `${source.source}-${source.id}`;
        return !attemptedSourcesRef.current.has(sourceKey);
      });

      if (pendingSources.length === 0) return;

      // 固定低并发（2），避免后台补测挤占正在播放的视频流带宽
      const MAX_CONCURRENT_BACKGROUND_PROBE = 2;
      let cursor = 0;
      const workers = Array.from(
        {
          length: Math.min(
            MAX_CONCURRENT_BACKGROUND_PROBE,
            pendingSources.length
          ),
        },
        async () => {
          while (!cancelled && cursor < pendingSources.length) {
            const current = cursor++;
            await getVideoInfo(pendingSources[current]);
          }
        }
      );

      await Promise.all(workers);
    };

    fetchVideoInfosInBatches();

    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    availableSources,
    getVideoInfo,
    isVideoLoading,
    optimizationEnabled,
  ]);

  // 升序分页标签
  const categoriesAsc = useMemo(() => {
    return Array.from({ length: pageCount }, (_, i) => {
      const start = i * episodesPerPage + 1;
      const end = Math.min(start + episodesPerPage - 1, totalEpisodes);
      return { start, end };
    });
  }, [pageCount, episodesPerPage, totalEpisodes]);

  // 根据 descending 状态决定分页标签的排序和内容
  const categories = useMemo(() => {
    if (descending) {
      // 倒序时，label 也倒序显示
      return [...categoriesAsc]
        .reverse()
        .map(({ start, end }) => `${end}-${start}`);
    }
    return categoriesAsc.map(({ start, end }) => `${start}-${end}`);
  }, [categoriesAsc, descending]);

  const categoryContainerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // 添加鼠标悬停状态管理
  const [isCategoryHovered, setIsCategoryHovered] = useState(false);

  // 阻止页面竖向滚动
  const preventPageScroll = useCallback((e: WheelEvent) => {
    if (isCategoryHovered) {
      e.preventDefault();
    }
  }, [isCategoryHovered]);

  // 处理滚轮事件，实现横向滚动
  const handleWheel = useCallback((e: WheelEvent) => {
    if (isCategoryHovered && categoryContainerRef.current) {
      e.preventDefault(); // 阻止默认的竖向滚动

      const container = categoryContainerRef.current;
      const scrollAmount = e.deltaY * 2; // 调整滚动速度

      // 根据滚轮方向进行横向滚动
      container.scrollBy({
        left: scrollAmount,
        behavior: 'smooth'
      });
    }
  }, [isCategoryHovered]);

  // 添加全局wheel事件监听器
  useEffect(() => {
    if (isCategoryHovered) {
      // 鼠标悬停时阻止页面滚动
      document.addEventListener('wheel', preventPageScroll, { passive: false });
      document.addEventListener('wheel', handleWheel, { passive: false });
    } else {
      // 鼠标离开时恢复页面滚动
      document.removeEventListener('wheel', preventPageScroll);
      document.removeEventListener('wheel', handleWheel);
    }

    return () => {
      document.removeEventListener('wheel', preventPageScroll);
      document.removeEventListener('wheel', handleWheel);
    };
  }, [isCategoryHovered, preventPageScroll, handleWheel]);

  // 当分页切换时，将激活的分页标签滚动到视口中间
  useEffect(() => {
    const btn = buttonRefs.current[displayPage];
    const container = categoryContainerRef.current;
    if (btn && container) {
      // 手动计算滚动位置，只滚动分页标签容器
      const containerRect = container.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const scrollLeft = container.scrollLeft;

      // 计算按钮相对于容器的位置
      const btnLeft = btnRect.left - containerRect.left + scrollLeft;
      const btnWidth = btnRect.width;
      const containerWidth = containerRect.width;

      // 计算目标滚动位置，使按钮居中
      const targetScrollLeft = btnLeft - (containerWidth - btnWidth) / 2;

      // 平滑滚动到目标位置
      container.scrollTo({
        left: targetScrollLeft,
        behavior: 'smooth',
      });
    }
  }, [displayPage, pageCount]);

  // 处理换源tab点击，只在点击时才搜索
  const handleSourceTabClick = () => {
    setActiveTab('sources');
  };

  const handleCategoryClick = useCallback(
    (index: number) => {
      if (descending) {
        // 在倒序时，需要将显示索引转换为实际索引
        setCurrentPage(pageCount - 1 - index);
      } else {
        setCurrentPage(index);
      }
    },
    [descending, pageCount]
  );

  const handleEpisodeClick = useCallback(
    (episodeNumber: number) => {
      onChange?.(episodeNumber);
    },
    [onChange]
  );

  const handleSourceClick = useCallback(
    (source: SearchResult) => {
      onSourceChange?.(source.source, source.id, source.title);
    },
    [onSourceChange]
  );

  const sortedAvailableSources = useMemo(
    () =>
      sortAvailableSourcesForDisplay(
        availableSources,
        videoInfoMap,
        currentSource,
        currentId
      ),
    [availableSources, videoInfoMap, currentSource, currentId]
  );

  const currentStart = currentPage * episodesPerPage + 1;
  const currentEnd = Math.min(
    currentStart + episodesPerPage - 1,
    totalEpisodes
  );

  // 当前分页里的集数（按正序/倒序）
  const pageEpisodes = Array.from(
    { length: currentEnd - currentStart + 1 },
    (_, i) => (descending ? currentEnd - i : currentStart + i)
  );

  // 集数按钮上的文字：「第X集」「X话」只取数字，其他标题原样显示
  const getEpisodeLabel = (episodeNumber: number) => {
    const title = episodes_titles?.[episodeNumber - 1];
    if (!title) return String(episodeNumber);
    const match = title.match(/(?:第)?(\d+)(?:集|话)/);
    return match ? match[1] : title;
  };
  const episodeLabels = pageEpisodes.map(getEpisodeLabel);
  // 标题都很短时用整齐的网格，否则按文字长度换行排列
  const useEpisodeGrid = episodeLabels.every((label) => label.length <= 4);

  // 延迟：快的标绿，慢的标红，中间不加颜色
  const getPingClass = (ms: number) =>
    ms <= 120 ? 'text-green-400' : ms <= 300 ? 'text-white/70' : 'text-red-400';

  const tabClass = (active: boolean) =>
    `relative h-11 shrink-0 text-[15px] transition-colors ${
      active
        ? 'font-semibold text-white after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent'
        : 'text-white/60 hover:text-white'
    }`;

  return (
    <div className='flex h-full min-h-0 flex-col'>
      {/* 标签：选集 / 线路 */}
      <div
        className='flex shrink-0 items-center gap-6 border-b border-white/[0.08]'
        role='tablist'
        aria-label='选集与线路'
      >
        {totalEpisodes > 1 && (
          <button
            type='button'
            role='tab'
            aria-selected={activeTab === 'episodes'}
            onClick={() => setActiveTab('episodes')}
            className={tabClass(activeTab === 'episodes')}
          >
            选集
            <span className='ml-1 font-normal text-white/50'>
              {totalEpisodes}
            </span>
          </button>
        )}
        <button
          type='button'
          role='tab'
          aria-selected={activeTab === 'sources'}
          onClick={handleSourceTabClick}
          className={tabClass(activeTab === 'sources')}
        >
          线路
          {availableSources.length > 0 && (
            <span className='ml-1 font-normal text-white/50'>
              {availableSources.length}
            </span>
          )}
        </button>
        <div className='flex-1' />
        {activeTab === 'episodes' && (
          <button
            type='button'
            onClick={() => setDescending((prev) => !prev)}
            aria-label={descending ? '改为正序' : '改为倒序'}
            title={descending ? '当前倒序' : '当前正序'}
            className='grid h-8 w-8 place-items-center rounded-lg text-white/70 transition-colors hover:bg-white/10 hover:text-white'
          >
            <ArrowDownUp className='h-4 w-4' aria-hidden='true' />
          </button>
        )}
      </div>

      {/* 选集 */}
      {activeTab === 'episodes' && (
        <div className='flex min-h-0 flex-1 flex-col pt-4'>
          {/* 分页：每页 50 集 */}
          {pageCount > 1 && (
            <div
              className='mb-3 shrink-0 overflow-x-auto scrollbar-hide'
              ref={categoryContainerRef}
              onMouseEnter={() => setIsCategoryHovered(true)}
              onMouseLeave={() => setIsCategoryHovered(false)}
            >
              <div className='flex min-w-max gap-1'>
                {categories.map((label, idx) => {
                  const isActive = idx === displayPage;
                  return (
                    <button
                      key={label}
                      type='button'
                      ref={(el) => {
                        buttonRefs.current[idx] = el;
                      }}
                      onClick={() => handleCategoryClick(idx)}
                      className={`h-8 shrink-0 rounded-md px-3 text-[13px] tabular-nums transition-colors ${
                        isActive
                          ? 'bg-white/[0.14] font-medium text-white'
                          : 'text-white/60 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className='min-h-0 flex-1 overflow-y-auto pb-4'>
            <div
              className={
                useEpisodeGrid
                  ? 'grid grid-cols-5 gap-2 sm:grid-cols-6'
                  : 'flex flex-wrap gap-2'
              }
            >
              {pageEpisodes.map((episodeNumber, i) => {
                const isActive = episodeNumber === value;
                return (
                  <button
                    key={episodeNumber}
                    type='button'
                    onClick={() => handleEpisodeClick(episodeNumber - 1)}
                    aria-current={isActive ? 'true' : undefined}
                    title={
                      episodes_titles?.[episodeNumber - 1] ||
                      `第 ${episodeNumber} 集`
                    }
                    className={`h-11 rounded-lg text-sm tabular-nums transition-colors ${
                      useEpisodeGrid ? '' : 'min-w-[3rem] px-3'
                    } ${
                      isActive
                        ? 'bg-accent font-semibold text-accent-fg'
                        : episodeNumber < value
                          ? 'bg-white/[0.05] text-white/50 hover:bg-white/10 hover:text-white'
                          : 'bg-white/10 text-white/90 hover:bg-white/[0.16]'
                    }`}
                  >
                    {episodeLabels[i]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 线路 */}
      {activeTab === 'sources' && (
        <div className='flex min-h-0 flex-1 flex-col pt-3'>
          {sourceSearchLoading && sortedAvailableSources.length === 0 && (
            <div className='flex items-center justify-center gap-2 py-10 text-sm text-white/60'>
              <span
                className='h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-white'
                aria-hidden='true'
              />
              正在搜索线路…
            </div>
          )}

          {sourceSearchError && sortedAvailableSources.length === 0 && (
            <p className='py-10 text-center text-sm text-red-400'>
              {sourceSearchError}
            </p>
          )}

          {!sourceSearchLoading &&
            !sourceSearchError &&
            sortedAvailableSources.length === 0 && (
              <p className='py-10 text-center text-sm text-white/50'>
                暂时没有其他线路
              </p>
            )}

          {sortedAvailableSources.length > 0 && (
            <>
              <div className='min-h-0 flex-1 space-y-1 overflow-y-auto pb-4'>
                {sourceSearchLoading && (
                  <div className='flex items-center justify-center gap-2 py-1.5 text-xs text-white/50'>
                    <span
                      className='h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/20 border-t-white'
                      aria-hidden='true'
                    />
                    还在继续找更多线路…
                  </div>
                )}
                {sortedAvailableSources.map((source) => {
                  const isCurrentSource =
                    source.source?.toString() === currentSource?.toString() &&
                    source.id?.toString() === currentId?.toString();
                  const sourceKey = `${source.source}-${source.id}`;
                  const videoInfo = videoInfoMap.get(sourceKey);
                  const isFailedSource = Boolean(
                    videoInfo?.hasError ||
                      !source.episodes ||
                      source.episodes.length === 0
                  );

                  return (
                    <button
                      key={sourceKey}
                      type='button'
                      aria-current={isCurrentSource ? 'true' : undefined}
                      onClick={() =>
                        !isCurrentSource && handleSourceClick(source)
                      }
                      className={`flex w-full select-none items-start gap-3 rounded-lg p-2.5 text-left transition-colors ${
                        isCurrentSource
                          ? 'cursor-default bg-white/[0.08] ring-1 ring-inset ring-white/25'
                          : isFailedSource
                            ? 'opacity-55 hover:bg-white/5 hover:opacity-90'
                            : 'hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className='h-[72px] w-12 shrink-0 overflow-hidden rounded-md bg-white/[0.06]'>
                        {source.episodes && source.episodes.length > 0 && (
                          <img
                            src={processImageUrl(source.poster)}
                            alt=''
                            className='h-full w-full object-cover'
                            onError={(e) => {
                              const target = e.target as HTMLImageElement;
                              target.style.display = 'none';
                            }}
                          />
                        )}
                      </div>

                      <div className='flex min-w-0 flex-1 flex-col gap-1'>
                        <div className='flex items-start justify-between gap-2'>
                          <span
                            className='truncate text-[15px] font-medium text-white'
                            title={source.title}
                          >
                            {source.title}
                          </span>
                          {videoInfo &&
                            !videoInfo.hasError &&
                            videoInfo.quality !== '未知' && (
                              <span className='shrink-0 rounded bg-white/10 px-1.5 py-1 text-[11px] font-medium leading-none text-white/80'>
                                {videoInfo.quality}
                              </span>
                            )}
                        </div>
                        <div className='flex items-center justify-between gap-2 text-xs text-white/55'>
                          <span className='truncate'>{source.source_name}</span>
                          {source.episodes.length > 1 && (
                            <span className='shrink-0'>
                              {source.episodes.length} 集
                            </span>
                          )}
                        </div>
                        <div className='flex items-center gap-3 text-xs tabular-nums'>
                          {isCurrentSource && (
                            <span className='font-medium text-white'>
                              正在播放
                            </span>
                          )}
                          {videoInfo && !videoInfo.hasError && (
                            <>
                              <span className='text-white/70'>
                                {videoInfo.loadSpeed}
                              </span>
                              <span className={getPingClass(videoInfo.pingTime)}>
                                {videoInfo.pingTime} ms
                              </span>
                            </>
                          )}
                          {videoInfo?.hasError && (
                            <span className='text-red-400'>测速失败</span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className='shrink-0 border-t border-white/[0.08] pt-2'>
                <button
                  type='button'
                  onClick={() => {
                    if (videoTitle) {
                      router.push(`/search?q=${encodeURIComponent(videoTitle)}`);
                    }
                  }}
                  className='w-full py-2 text-center text-xs text-white/50 transition-colors hover:text-white'
                >
                  影片对不上？去搜索换一个
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default EpisodeSelector;
