/* eslint-disable @typescript-eslint/no-explicit-any,react-hooks/exhaustive-deps,@typescript-eslint/no-empty-function */

import {
  ExternalLink,
  Heart,
  Link,
  Play,
  PlayCircleIcon,
  Radio,
  Trash2,
} from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  deleteFavorite,
  deletePlayRecord,
  generateStorageKey,
  isFavorited,
  saveFavorite,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { prefetchPlayCard } from '@/lib/play-prefetch';
import { processImageUrl } from '@/lib/utils';
import { useLongPress } from '@/hooks/useLongPress';

import { ImagePlaceholder } from '@/components/ImagePlaceholder';
import MobileActionSheet from '@/components/MobileActionSheet';

export interface VideoCardProps {
  id?: string;
  source?: string;
  title?: string;
  altTitle?: string;
  query?: string;
  poster?: string;
  episodes?: number;
  source_name?: string;
  source_names?: string[];
  progress?: number;
  year?: string;
  from: 'playrecord' | 'favorite' | 'search' | 'douban';
  currentEpisode?: number;
  douban_id?: number;
  onDelete?: () => void;
  rate?: string;
  type?: string;
  isBangumi?: boolean;
  isAggregate?: boolean;
  origin?: 'vod' | 'live';
}

export type VideoCardHandle = {
  setEpisodes: (episodes?: number) => void;
  setSourceNames: (names?: string[]) => void;
  setDoubanId: (id?: number) => void;
};

const VideoCard = forwardRef<VideoCardHandle, VideoCardProps>(function VideoCard(
  {
    id,
    title = '',
    altTitle = '',
    query = '',
    poster = '',
    episodes,
    source,
    source_name,
    source_names,
    progress = 0,
    year,
    from,
    currentEpisode,
    douban_id,
    onDelete,
    rate,
    type = '',
    isBangumi = false,
    isAggregate = false,
    origin = 'vod',
  }: VideoCardProps,
  ref
) {
  const router = useRouter();
  const [favorited, setFavorited] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [showMobileActions, setShowMobileActions] = useState(false);
  const [searchFavorited, setSearchFavorited] = useState<boolean | null>(null); // 搜索结果的收藏状态

  // 可外部修改的可控字段
  const [dynamicEpisodes, setDynamicEpisodes] = useState<number | undefined>(
    episodes
  );
  const [dynamicSourceNames, setDynamicSourceNames] = useState<string[] | undefined>(
    source_names
  );
  const [dynamicDoubanId, setDynamicDoubanId] = useState<number | undefined>(
    douban_id
  );

  useEffect(() => {
    setDynamicEpisodes(episodes);
  }, [episodes]);

  useEffect(() => {
    setDynamicSourceNames(source_names);
  }, [source_names]);

  useEffect(() => {
    setDynamicDoubanId(douban_id);
  }, [douban_id]);

  useImperativeHandle(ref, () => ({
    setEpisodes: (eps?: number) => setDynamicEpisodes(eps),
    setSourceNames: (names?: string[]) => setDynamicSourceNames(names),
    setDoubanId: (id?: number) => setDynamicDoubanId(id),
  }));

  const actualTitle = title;
  const actualPoster = poster;
  const actualSource = source;
  const actualId = id;
  const actualDoubanId = dynamicDoubanId;
  const actualEpisodes = dynamicEpisodes;
  const actualYear = year;
  const actualQuery = query || '';
  const actualSearchType = isAggregate
    ? (actualEpisodes && actualEpisodes === 1 ? 'movie' : 'tv')
    : type;

  // 获取收藏状态（搜索结果页面不检查）
  useEffect(() => {
    if (from === 'douban' || from === 'search' || !actualSource || !actualId) return;

    const fetchFavoriteStatus = async () => {
      try {
        const fav = await isFavorited(actualSource, actualId);
        setFavorited(fav);
      } catch (err) {
        throw new Error('检查收藏状态失败');
      }
    };

    fetchFavoriteStatus();

    // 监听收藏状态更新事件
    const storageKey = generateStorageKey(actualSource, actualId);
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, any>) => {
        // 检查当前项目是否在新的收藏列表中
        const isNowFavorited = !!newFavorites[storageKey];
        setFavorited(isNowFavorited);
      }
    );

    return unsubscribe;
  }, [from, actualSource, actualId]);

  const handleToggleFavorite = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from === 'douban' || !actualSource || !actualId) return;

      try {
        // 确定当前收藏状态
        const currentFavorited = from === 'search' ? searchFavorited : favorited;

        if (currentFavorited) {
          // 如果已收藏，删除收藏
          await deleteFavorite(actualSource, actualId);
          if (from === 'search') {
            setSearchFavorited(false);
          } else {
            setFavorited(false);
          }
        } else {
          // 如果未收藏，添加收藏
          await saveFavorite(actualSource, actualId, {
            title: actualTitle,
            source_name: source_name || '',
            year: actualYear || '',
            cover: actualPoster,
            total_episodes: actualEpisodes ?? 1,
            save_time: Date.now(),
          });
          if (from === 'search') {
            setSearchFavorited(true);
          } else {
            setFavorited(true);
          }
        }
      } catch (err) {
        throw new Error('切换收藏状态失败');
      }
    },
    [
      from,
      actualSource,
      actualId,
      actualTitle,
      source_name,
      actualYear,
      actualPoster,
      actualEpisodes,
      favorited,
      searchFavorited,
    ]
  );

  const handleDeleteRecord = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from !== 'playrecord' || !actualSource || !actualId) return;
      try {
        await deletePlayRecord(actualSource, actualId);
        onDelete?.();
      } catch (err) {
        throw new Error('删除播放记录失败');
      }
    },
    [from, actualSource, actualId, onDelete]
  );

  const targetUrl = useMemo(() => {
    const trimmedAltTitle = altTitle.trim();
    const altParam =
      trimmedAltTitle && trimmedAltTitle !== actualTitle.trim()
        ? `&atitle=${encodeURIComponent(trimmedAltTitle)}`
        : '';

    if (origin === 'live' && actualSource && actualId) {
      return `/live?source=${actualSource.replace('live_', '')}&id=${actualId.replace('live_', '')}`;
    }
    if (from === 'douban' || (isAggregate && !actualSource && !actualId)) {
      return `/play?title=${encodeURIComponent(actualTitle.trim())}${
        actualYear ? `&year=${actualYear}` : ''
      }${actualSearchType ? `&stype=${actualSearchType}` : ''}${
        isAggregate ? '&prefer=true' : ''
      }${actualQuery ? `&stitle=${encodeURIComponent(actualQuery.trim())}` : ''}${altParam}`;
    }
    if (actualSource && actualId) {
      return `/play?source=${actualSource}&id=${actualId}&title=${encodeURIComponent(
        actualTitle
      )}${actualYear ? `&year=${actualYear}` : ''}${
        isAggregate ? '&prefer=true' : ''
      }${actualQuery ? `&stitle=${encodeURIComponent(actualQuery.trim())}` : ''}${
        actualSearchType ? `&stype=${actualSearchType}` : ''
      }${altParam}`;
    }
    return '';
  }, [
    origin,
    from,
    actualSource,
    actualId,
    actualTitle,
    altTitle,
    actualYear,
    isAggregate,
    actualQuery,
    actualSearchType,
  ]);

  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const clearHoverPrefetchTimer = useCallback(() => {
    if (hoverPrefetchTimerRef.current !== null) {
      clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearHoverPrefetchTimer, [clearHoverPrefetchTimer]);

  const handleMouseEnter = useCallback(() => {
    if (!targetUrl || origin === 'live') return;
    clearHoverPrefetchTimer();
    hoverPrefetchTimerRef.current = setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      const shouldWarmSearch =
        from === 'douban' || (isAggregate && !actualSource && !actualId);
      prefetchPlayCard({
        playUrl: targetUrl,
        warmQuery: shouldWarmSearch
          ? (actualQuery || actualTitle).trim()
          : undefined,
        exactTitle: actualTitle.trim(),
        routerPrefetch: (url) => router.prefetch(url),
      });
    }, 220);
  }, [
    targetUrl,
    origin,
    clearHoverPrefetchTimer,
    from,
    isAggregate,
    actualSource,
    actualId,
    actualQuery,
    actualTitle,
    router,
  ]);

  const handleClick = useCallback(() => {
    clearHoverPrefetchTimer();
    if (targetUrl) {
      router.push(targetUrl);
    }
  }, [clearHoverPrefetchTimer, targetUrl, router]);

  // 新标签页播放处理函数
  const handlePlayInNewTab = useCallback(() => {
    if (targetUrl) {
      window.open(targetUrl, '_blank');
    }
  }, [targetUrl]);

  // 检查搜索结果的收藏状态
  const checkSearchFavoriteStatus = useCallback(async () => {
    if (from === 'search' && !isAggregate && actualSource && actualId && searchFavorited === null) {
      try {
        const fav = await isFavorited(actualSource, actualId);
        setSearchFavorited(fav);
      } catch (err) {
        setSearchFavorited(false);
      }
    }
  }, [from, isAggregate, actualSource, actualId, searchFavorited]);

  // 长按操作
  const handleLongPress = useCallback(() => {
    if (!showMobileActions) { // 防止重复触发
      // 立即显示菜单，避免等待数据加载导致动画卡顿
      setShowMobileActions(true);

      // 异步检查收藏状态，不阻塞菜单显示
      if (from === 'search' && !isAggregate && actualSource && actualId && searchFavorited === null) {
        checkSearchFavoriteStatus();
      }
    }
  }, [showMobileActions, from, isAggregate, actualSource, actualId, searchFavorited, checkSearchFavoriteStatus]);

  // 长按手势hook
  const longPressProps = useLongPress({
    onLongPress: handleLongPress,
    onClick: handleClick, // 保持点击播放功能
    longPressDelay: 500,
  });

  const config = useMemo(() => {
    const configs = {
      playrecord: {
        showSourceName: true,
        showProgress: true,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: true,
        showDoubanLink: false,
        showRating: false,
        showYear: false,
      },
      favorite: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: false,
        showDoubanLink: false,
        showRating: false,
        showYear: false,
      },
      search: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: true, // 移动端菜单中需要显示收藏选项
        showCheckCircle: false,
        showDoubanLink: true, // 移动端菜单中显示豆瓣链接
        showRating: false,
        showYear: true,
      },
      douban: {
        showSourceName: false,
        showProgress: false,
        showPlayButton: true,
        showHeart: false,
        showCheckCircle: false,
        showDoubanLink: true,
        showRating: !!rate,
        showYear: false,
      },
    };
    return configs[from] || configs.search;
  }, [from, isAggregate, douban_id, rate]);

  // 移动端操作菜单配置
  const mobileActions = useMemo(() => {
    const actions = [];

    // 播放操作
    if (config.showPlayButton) {
      actions.push({
        id: 'play',
        label: origin === 'live' ? '观看直播' : '播放',
        icon: <PlayCircleIcon size={20} />,
        onClick: handleClick,
        color: 'primary' as const,
      });

      // 新标签页播放
      actions.push({
        id: 'play-new-tab',
        label: origin === 'live' ? '新标签页观看' : '新标签页播放',
        icon: <ExternalLink size={20} />,
        onClick: handlePlayInNewTab,
        color: 'default' as const,
      });
    }

    // 聚合源信息 - 直接在菜单中展示，不需要单独的操作项

    // 收藏/取消收藏操作
    if (config.showHeart && from !== 'douban' && actualSource && actualId) {
      const currentFavorited = from === 'search' ? searchFavorited : favorited;

      if (from === 'search') {
        // 搜索结果：根据加载状态显示不同的选项
        if (searchFavorited !== null) {
          // 已加载完成，显示实际的收藏状态
          actions.push({
            id: 'favorite',
            label: currentFavorited ? '取消收藏' : '添加收藏',
            icon: currentFavorited ? (
              <Heart size={20} className="fill-red-600 stroke-red-600" />
            ) : (
              <Heart size={20} className="fill-transparent stroke-red-500" />
            ),
            onClick: () => {
              const mockEvent = {
                preventDefault: () => { },
                stopPropagation: () => { },
              } as React.MouseEvent;
              handleToggleFavorite(mockEvent);
            },
            color: currentFavorited ? ('danger' as const) : ('default' as const),
          });
        } else {
          // 正在加载中，显示占位项
          actions.push({
            id: 'favorite-loading',
            label: '收藏加载中...',
            icon: <Heart size={20} />,
            onClick: () => { }, // 加载中时不响应点击
            disabled: true,
          });
        }
      } else {
        // 非搜索结果：直接显示收藏选项
        actions.push({
          id: 'favorite',
          label: currentFavorited ? '取消收藏' : '添加收藏',
          icon: currentFavorited ? (
            <Heart size={20} className="fill-red-600 stroke-red-600" />
          ) : (
            <Heart size={20} className="fill-transparent stroke-red-500" />
          ),
          onClick: () => {
            const mockEvent = {
              preventDefault: () => { },
              stopPropagation: () => { },
            } as React.MouseEvent;
            handleToggleFavorite(mockEvent);
          },
          color: currentFavorited ? ('danger' as const) : ('default' as const),
        });
      }
    }

    // 删除播放记录操作
    if (config.showCheckCircle && from === 'playrecord' && actualSource && actualId) {
      actions.push({
        id: 'delete',
        label: '删除记录',
        icon: <Trash2 size={20} />,
        onClick: () => {
          const mockEvent = {
            preventDefault: () => { },
            stopPropagation: () => { },
          } as React.MouseEvent;
          handleDeleteRecord(mockEvent);
        },
        color: 'danger' as const,
      });
    }

    // 豆瓣链接操作
    if (config.showDoubanLink && actualDoubanId && actualDoubanId !== 0) {
      actions.push({
        id: 'douban',
        label: isBangumi ? 'Bangumi 详情' : '豆瓣详情',
        icon: <Link size={20} />,
        onClick: () => {
          const url = isBangumi
            ? `https://bgm.tv/subject/${actualDoubanId.toString()}`
            : `https://movie.douban.com/subject/${actualDoubanId.toString()}`;
          window.open(url, '_blank', 'noopener,noreferrer');
        },
        color: 'default' as const,
      });
    }

    return actions;
  }, [
    config,
    from,
    actualSource,
    actualId,
    favorited,
    searchFavorited,
    actualDoubanId,
    isBangumi,
    isAggregate,
    dynamicSourceNames,
    handleClick,
    handleToggleFavorite,
    handleDeleteRecord,
  ]);

  // 海报下方的信息行：年份、集数、评分、来源，按卡片场景取用
  const metaParts = useMemo(() => {
    const parts: string[] = [];
    const hasYear = Boolean(
      actualYear && actualYear !== 'unknown' && actualYear.trim() !== ''
    );
    const isSeries = Boolean(actualEpisodes && actualEpisodes > 1);
    const sourceCount = dynamicSourceNames
      ? new Set(dynamicSourceNames).size
      : 0;

    if (from === 'douban') {
      if (hasYear) parts.push(actualYear as string);
      if (rate) parts.push(rate);
    } else if (from === 'playrecord') {
      if (isSeries && currentEpisode) parts.push(`第 ${currentEpisode} 集`);
      if (source_name) parts.push(source_name);
    } else if (from === 'favorite') {
      if (isSeries) {
        parts.push(
          currentEpisode ? `看到第 ${currentEpisode} 集` : `${actualEpisodes} 集`
        );
      }
      if (source_name) parts.push(source_name);
    } else {
      if (hasYear) parts.push(actualYear as string);
      if (isSeries) parts.push(`${actualEpisodes} 集`);
      if (isAggregate) {
        if (sourceCount > 0) parts.push(`${sourceCount} 个源`);
      } else if (source_name) {
        parts.push(source_name);
      }
    }
    return parts;
  }, [
    from,
    actualYear,
    rate,
    actualEpisodes,
    currentEpisode,
    source_name,
    isAggregate,
    dynamicSourceNames,
  ]);

  return (
    <>
      <div
        className='group relative w-full cursor-pointer select-none rounded-lg outline-none'
        role='link'
        tabIndex={0}
        aria-label={actualTitle}
        onClick={handleClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleClick();
          }
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={clearHoverPrefetchTimer}
        {...longPressProps}
        style={{
          // 禁用所有默认的长按和选择效果
          WebkitUserSelect: 'none',
          userSelect: 'none',
          WebkitTouchCallout: 'none',
          WebkitTapHighlightColor: 'transparent',
          touchAction: 'manipulation',
        } as React.CSSProperties}
        onContextMenu={(e) => {
          // 阻止默认右键菜单，改为弹出操作菜单
          e.preventDefault();
          e.stopPropagation();
          setShowMobileActions(true);

          // 异步检查收藏状态，不阻塞菜单显示
          if (
            from === 'search' &&
            !isAggregate &&
            actualSource &&
            actualId &&
            searchFavorited === null
          ) {
            checkSearchFavoriteStatus();
          }
        }}
        onDragStart={(e) => e.preventDefault()}
      >
        {/* 海报 */}
        <div className='relative aspect-[2/3] overflow-hidden rounded-lg bg-white/[0.04] ring-1 ring-white/[0.06] transition-shadow duration-200 group-focus-visible:ring-2 group-focus-visible:ring-white/90 sm:group-hover:ring-2 sm:group-hover:ring-white/90'>
          {/* 加载占位 */}
          {!isLoading && <ImagePlaceholder aspectRatio='aspect-[2/3]' />}
          {/* 图片 */}
          <Image
            src={processImageUrl(actualPoster)}
            alt={actualTitle}
            fill
            className={origin === 'live' ? 'object-contain p-4' : 'object-cover'}
            referrerPolicy='no-referrer'
            loading='lazy'
            draggable={false}
            onLoadingComplete={() => setIsLoading(true)}
            onError={(e) => {
              // 图片加载失败时的重试机制
              const img = e.target as HTMLImageElement;
              if (!img.dataset.retried) {
                img.dataset.retried = 'true';
                setTimeout(() => {
                  img.src = processImageUrl(actualPoster);
                }, 2000);
              }
            }}
            style={{
              WebkitUserSelect: 'none',
              userSelect: 'none',
              WebkitTouchCallout: 'none',
              pointerEvents: 'none', // 图片不响应任何指针事件
            } as React.CSSProperties}
          />

          {/* 观看进度 */}
          {config.showProgress && progress > 0 && (
            <div className='absolute inset-x-0 bottom-0 h-1 bg-white/20'>
              <div
                className='h-full bg-accent'
                style={{ width: `${Math.min(100, progress)}%` }}
              />
            </div>
          )}

          {/* 悬停操作（桌面端） */}
          {config.showPlayButton && (
            <div className='pointer-events-none absolute inset-x-0 bottom-0 hidden items-center justify-between gap-2 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-2.5 pt-14 opacity-0 transition-all duration-200 sm:flex sm:translate-y-1 sm:group-hover:pointer-events-auto sm:group-hover:translate-y-0 sm:group-hover:opacity-100'>
              {/* 按钮不参与压缩，文字不换行；三个按钮在 10.5rem 宽的卡片里刚好放下 */}
              <span className='inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-2.5 text-[13px] font-semibold text-accent-fg'>
                <Play className='h-3 w-3' fill='currentColor' aria-hidden='true' />
                {origin === 'live' ? '观看' : '播放'}
              </span>
              <div className='flex shrink-0 items-center gap-1.5'>
                {config.showHeart && from !== 'search' && (
                  <button
                    type='button'
                    data-button='true'
                    aria-label={favorited ? '取消收藏' : '收藏'}
                    onClick={handleToggleFavorite}
                    className='grid h-8 w-8 place-items-center rounded-lg bg-white/15 text-white backdrop-blur transition-colors hover:bg-white/25'
                  >
                    <Heart
                      className={`h-4 w-4 ${favorited ? 'fill-white' : ''}`}
                      aria-hidden='true'
                    />
                  </button>
                )}
                {config.showCheckCircle && (
                  <button
                    type='button'
                    data-button='true'
                    aria-label='删除观看记录'
                    onClick={handleDeleteRecord}
                    className='grid h-8 w-8 place-items-center rounded-lg bg-white/15 text-white backdrop-blur transition-colors hover:bg-red-500/80'
                  >
                    <Trash2 className='h-4 w-4' aria-hidden='true' />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 标题与信息 */}
        <div className='mt-2.5 min-w-0'>
          <div
            className='truncate text-sm font-medium leading-snug text-white/95 sm:text-[15px]'
            title={actualTitle}
          >
            {actualTitle}
          </div>
          {metaParts.length > 0 && (
            <div className='mt-1 flex min-w-0 items-center gap-1 text-xs leading-snug text-white/55 sm:text-[13px]'>
              {origin === 'live' && (
                <Radio className='h-3 w-3 shrink-0' aria-hidden='true' />
              )}
              <span className='truncate'>{metaParts.join(' · ')}</span>
            </div>
          )}
        </div>
      </div>

      {/* 操作菜单 - 支持右键和长按触发 */}
      <MobileActionSheet
        isOpen={showMobileActions}
        onClose={() => setShowMobileActions(false)}
        title={actualTitle}
        poster={processImageUrl(actualPoster)}
        actions={mobileActions}
        sources={isAggregate && dynamicSourceNames ? Array.from(new Set(dynamicSourceNames)) : undefined}
        isAggregate={isAggregate}
        sourceName={source_name}
        currentEpisode={currentEpisode}
        totalEpisodes={actualEpisodes}
        origin={origin}
      />
    </>
  );
}

);

export default memo(VideoCard);
