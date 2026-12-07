'use client';

import { RefreshCw, ShieldAlert } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';

import type { SourceCategory } from '@/lib/downstream';
import type {
  SourceBrowsePayload,
  SourceListResponse,
  SourceSummary,
} from '@/lib/source-browse';
import type { SearchResult } from '@/lib/types';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import PageLayout from '@/components/PageLayout';
import SourceSelector from '@/components/SourceSelector';
import VideoCard from '@/components/VideoCard';
import VirtualGrid from '@/components/VirtualGrid';

const SKELETON_ITEMS = Array.from({ length: 20 }, (_, index) => index);

function SourcesPageClient() {
  const searchParams = useSearchParams();
  const initialSourceParamRef = useRef(searchParams.get('source') || '');
  const initialCategoryParamRef = useRef(searchParams.get('t') || 'all');

  const [sources, setSources] = useState<SourceSummary[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [yellowFilterEnabled, setYellowFilterEnabled] = useState(true);
  const [filteredSourceCount, setFilteredSourceCount] = useState(0);

  const [selectedSource, setSelectedSource] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [categories, setCategories] = useState<SourceCategory[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);

  const [items, setItems] = useState<SearchResult[]>([]);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [filteredCategoryCount, setFilteredCategoryCount] = useState(0);
  const [filteredItemCount, setFilteredItemCount] = useState(0);
  const [filteredByYellowSource, setFilteredByYellowSource] = useState(false);
  const [allFilteredOnPage, setAllFilteredOnPage] = useState(false);

  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const loadedCategoriesForSourceRef = useRef<string>('');
  const observerRef = useRef<IntersectionObserver | null>(null);
  const loadingRef = useRef<HTMLDivElement | null>(null);

  // 同步当前选中的源和分类到地址栏，便于刷新和返回播放页后保留位置
  const syncUrlParams = useCallback((sourceKey: string, categoryId: string) => {
    if (typeof window === 'undefined' || !sourceKey) return;
    const url = new URL(window.location.href);
    url.searchParams.set('source', sourceKey);
    if (categoryId && categoryId !== 'all') {
      url.searchParams.set('t', categoryId);
    } else {
      url.searchParams.delete('t');
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  // 加载可用视频源列表
  const loadSources = useCallback(async () => {
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const resp = await fetch('/api/sources', { cache: 'no-store' });
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(errData.error || `获取片源失败 (${resp.status})`);
      }
      const data = (await resp.json()) as SourceListResponse;
      setSources(data.sources);
      setYellowFilterEnabled(data.yellowFilterEnabled);
      setFilteredSourceCount(data.filteredSourceCount);

      if (data.sources.length > 0) {
        const matchedSource = data.sources.find(
          (s) => s.key === initialSourceParamRef.current
        );
        const targetSource = matchedSource
          ? matchedSource.key
          : data.sources[0].key;
        const targetCategory = matchedSource
          ? initialCategoryParamRef.current || 'all'
          : 'all';
        setSelectedSource(targetSource);
        setSelectedCategory(targetCategory);
      } else {
        setSelectedSource('');
        setSelectedCategory('all');
      }
    } catch (err) {
      setSourcesError(
        err instanceof Error ? err.message : '获取可用视频源失败'
      );
    } finally {
      setSourcesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSources();
  }, [loadSources]);

  // 加载指定源 + 分类的影片列表（支持首页加载与翻页加载）
  const fetchBrowsePage = useCallback(
    async (options: {
      sourceKey: string;
      categoryId: string;
      targetPage: number;
      append: boolean;
      includeCategories: boolean;
    }) => {
      const { sourceKey, categoryId, targetPage, append, includeCategories } =
        options;
      if (!sourceKey) return;

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const currentRequestId = ++requestIdRef.current;

      if (append) {
        setIsLoadingMore(true);
      } else {
        setLoading(true);
        setItems([]);
        setPage(1);
        setPageCount(0);
        setHasMore(false);
        setFilteredItemCount(0);
        setFilteredByYellowSource(false);
        setAllFilteredOnPage(false);
        if (includeCategories) {
          setCategories([]);
          setFilteredCategoryCount(0);
          setCategoriesLoading(true);
        }
      }
      setError(null);

      try {
        const params = new URLSearchParams({
          source: sourceKey,
          pg: String(targetPage),
        });
        if (categoryId && categoryId !== 'all') {
          params.set('t', categoryId);
        }
        if (includeCategories) {
          params.set('includeCategories', '1');
        }

        const resp = await fetch(`/api/sources/browse?${params.toString()}`, {
          signal: controller.signal,
          cache: 'no-store',
        });

        if (!resp.ok) {
          const errData = (await resp.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(errData.error || `请求失败 (${resp.status})`);
        }

        const data = (await resp.json()) as SourceBrowsePayload;

        if (currentRequestId !== requestIdRef.current) {
          return;
        }

        if (includeCategories && data.categories !== undefined) {
          setCategories(data.categories);
          setFilteredCategoryCount(data.filteredCategoryCount);
          loadedCategoriesForSourceRef.current = sourceKey;
        }

        setYellowFilterEnabled(data.yellowFilterEnabled);
        setFilteredByYellowSource(data.filteredByYellowSource);
        setAllFilteredOnPage(data.allFilteredOnPage);
        setPage(data.page);
        setPageCount(data.pageCount);
        setHasMore(data.hasMore);

        if (append) {
          setFilteredItemCount((prev) => prev + data.filteredItemCount);
          setItems((prev) => {
            const seen = new Set(prev.map((item) => `${item.source}:${item.id}`));
            const merged = [...prev];
            for (const item of data.items) {
              const key = `${item.source}:${item.id}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(item);
              }
            }
            return merged;
          });
        } else {
          setFilteredItemCount(data.filteredItemCount);
          setItems(data.items);
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          currentRequestId !== requestIdRef.current
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : '加载源片库数据失败');
        if (!append) {
          setHasMore(false);
        }
      } finally {
        if (currentRequestId === requestIdRef.current) {
          setLoading(false);
          setIsLoadingMore(false);
          if (includeCategories) {
            setCategoriesLoading(false);
          }
        }
      }
    },
    []
  );

  // 选中片源或分类变化时拉取第一页
  useEffect(() => {
    if (!selectedSource) return;
    syncUrlParams(selectedSource, selectedCategory);
    const needCategories =
      loadedCategoriesForSourceRef.current !== selectedSource;
    fetchBrowsePage({
      sourceKey: selectedSource,
      categoryId: selectedCategory,
      targetPage: 1,
      append: false,
      includeCategories: needCategories,
    });
  }, [selectedSource, selectedCategory, fetchBrowsePage, syncUrlParams]);

  // 组件卸载时中止未完成请求
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const handleLoadMore = useCallback(() => {
    if (!selectedSource || !hasMore || loading || isLoadingMore) return;
    fetchBrowsePage({
      sourceKey: selectedSource,
      categoryId: selectedCategory,
      targetPage: page + 1,
      append: true,
      includeCategories: false,
    });
  }, [
    selectedSource,
    selectedCategory,
    hasMore,
    loading,
    isLoadingMore,
    page,
    fetchBrowsePage,
  ]);

  // 滚动触底自动加载下一页（仅在有可见数据且无报错、未整页被过滤时触发，避免死循环）
  useEffect(() => {
    if (
      !hasMore ||
      loading ||
      isLoadingMore ||
      Boolean(error) ||
      items.length === 0 ||
      allFilteredOnPage
    ) {
      return;
    }

    const sentinel = loadingRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          handleLoadMore();
        }
      },
      { threshold: 0.1 }
    );

    observer.observe(sentinel);
    observerRef.current = observer;

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [
    hasMore,
    loading,
    isLoadingMore,
    error,
    items.length,
    allFilteredOnPage,
    handleLoadMore,
  ]);

  const handleSourceChange = useCallback(
    (sourceKey: string) => {
      if (sourceKey === selectedSource) return;
      loadedCategoriesForSourceRef.current = '';
      setSelectedCategory('all');
      setSelectedSource(sourceKey);
    },
    [selectedSource]
  );

  const handleCategoryChange = useCallback(
    (categoryId: string) => {
      if (categoryId === selectedCategory) return;
      setSelectedCategory(categoryId);
    },
    [selectedCategory]
  );

  const handleRetry = useCallback(() => {
    if (!selectedSource) {
      loadSources();
      return;
    }
    const needCategories =
      loadedCategoriesForSourceRef.current !== selectedSource;
    fetchBrowsePage({
      sourceKey: selectedSource,
      categoryId: selectedCategory,
      targetPage: items.length > 0 ? page + 1 : 1,
      append: items.length > 0,
      includeCategories: items.length === 0 && needCategories,
    });
  }, [
    selectedSource,
    selectedCategory,
    items.length,
    page,
    loadSources,
    fetchBrowsePage,
  ]);

  const activeSourceName =
    sources.find((s) => s.key === selectedSource)?.name || '';

  const hasYellowFilterActivity =
    yellowFilterEnabled &&
    (filteredSourceCount > 0 ||
      filteredCategoryCount > 0 ||
      filteredItemCount > 0 ||
      filteredByYellowSource);

  return (
    <PageLayout activePath='/sources'>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible'>
        {/* 页面标题与过滤提示 */}
        <div className='mb-6 sm:mb-8 space-y-4 sm:space-y-6'>
          <div className='flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2'>
            <div>
              <h1 className='text-2xl sm:text-3xl font-bold text-gray-800 mb-1 sm:mb-2 dark:text-gray-200'>
                源片库
              </h1>
              <p className='text-sm sm:text-base text-gray-600 dark:text-gray-400'>
                直接按已导入的视频源和站内分类浏览片单，点击即可播放
              </p>
            </div>
            {hasYellowFilterActivity && (
              <div className='inline-flex items-center gap-1.5 self-start sm:self-auto px-3 py-1.5 rounded-full text-xs bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-700/40'>
                <ShieldAlert className='w-3.5 h-3.5 flex-shrink-0' />
                <span>
                  内容过滤已开启
                  {filteredSourceCount > 0
                    ? ` · 已隐藏 ${filteredSourceCount} 个片源`
                    : ''}
                  {filteredCategoryCount > 0
                    ? ` · 已隐藏 ${filteredCategoryCount} 个分类`
                    : ''}
                  {filteredItemCount > 0
                    ? ` · 已过滤 ${filteredItemCount} 条内容`
                    : ''}
                </span>
              </div>
            )}
          </div>

          {/* 片源 & 分类选择器 */}
          {sourcesLoading ? (
            <div className='bg-white/60 dark:bg-gray-800/40 rounded-2xl p-4 sm:p-6 border border-gray-200/30 dark:border-gray-700/30 backdrop-blur-sm space-y-3'>
              <div className='h-8 w-3/4 rounded-full bg-gray-200/70 dark:bg-gray-700/70 animate-pulse' />
              <div className='h-8 w-1/2 rounded-full bg-gray-200/70 dark:bg-gray-700/70 animate-pulse' />
            </div>
          ) : sources.length > 0 ? (
            <div className='bg-white/60 dark:bg-gray-800/40 rounded-2xl p-4 sm:p-6 border border-gray-200/30 dark:border-gray-700/30 backdrop-blur-sm'>
              <SourceSelector
                sources={sources}
                selectedSource={selectedSource}
                categories={categories}
                selectedCategory={selectedCategory}
                categoriesLoading={categoriesLoading}
                onSourceChange={handleSourceChange}
                onCategoryChange={handleCategoryChange}
              />
            </div>
          ) : null}
        </div>

        {/* 内容展示区域 */}
        <div className='max-w-[95%] mx-auto mt-8 overflow-visible'>
          {/* 片源列表加载失败 */}
          {sourcesError && (
            <div className='flex flex-col items-center justify-center py-16 text-center space-y-3'>
              <p className='text-sm sm:text-base text-red-500 dark:text-red-400'>
                {sourcesError}
              </p>
              <button
                type='button'
                onClick={loadSources}
                className='inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-700 transition-colors'
              >
                <RefreshCw className='w-4 h-4' />
                重新加载
              </button>
            </div>
          )}

          {/* 无可用片源 */}
          {!sourcesLoading && !sourcesError && sources.length === 0 && (
            <div className='flex flex-col items-center justify-center py-16 text-center space-y-2'>
              <p className='text-base font-medium text-gray-700 dark:text-gray-300'>
                暂无可浏览的视频源
              </p>
              <p className='text-sm text-gray-500 dark:text-gray-400 max-w-md'>
                {filteredSourceCount > 0 && yellowFilterEnabled
                  ? `已有 ${filteredSourceCount} 个片源被内容过滤开关隐藏，如需显示请在「管理面板 → 站点配置」中开启「禁用黄色过滤器」。`
                  : '请先在「管理面板 → 配置文件 / 视频源配置」中导入并启用苹果 CMS 视频源。'}
              </p>
            </div>
          )}

          {/* 首次加载骨架屏 */}
          {!sourcesLoading && !sourcesError && sources.length > 0 && loading && (
            <div className='justify-start grid grid-cols-3 gap-x-2 gap-y-12 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-x-8 sm:gap-y-20'>
              {SKELETON_ITEMS.map((index) => (
                <DoubanCardSkeleton key={index} />
              ))}
            </div>
          )}

          {/* 影片网格 */}
          {!loading && items.length > 0 && (
            <VirtualGrid
              items={items}
              className='grid-cols-3 gap-x-2 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-x-8'
              rowGapClass='pb-12 sm:pb-20'
              estimateRowHeight={320}
              renderItem={(item) => (
                <div key={`${item.source}-${item.id}`} className='w-full'>
                  <VideoCard
                    from='search'
                    id={item.id}
                    source={item.source}
                    source_name={item.source_name}
                    title={item.title}
                    poster={item.poster}
                    episodes={item.episodes.length}
                    year={item.year}
                    douban_id={item.douban_id}
                  />
                </div>
              )}
            />
          )}

          {/* 加载出错（首页或翻页） */}
          {!loading && error && (
            <div className='flex flex-col items-center justify-center py-10 text-center space-y-3'>
              <p className='text-sm sm:text-base text-red-500 dark:text-red-400'>
                {activeSourceName ? `${activeSourceName}：` : ''}
                {error}
              </p>
              <button
                type='button'
                onClick={handleRetry}
                className='inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-700 transition-colors'
              >
                <RefreshCw className='w-4 h-4' />
                重试
              </button>
            </div>
          )}

          {/* 整页结果被黄色过滤器隐藏时的提示 */}
          {!loading &&
            !error &&
            sources.length > 0 &&
            (filteredByYellowSource ||
              allFilteredOnPage ||
              (items.length === 0 && filteredItemCount > 0)) && (
              <div className='flex flex-col items-center justify-center py-10 text-center space-y-3'>
                <p className='text-sm sm:text-base text-gray-600 dark:text-gray-300 max-w-lg'>
                  {filteredByYellowSource
                    ? '当前片源已被内容过滤开关隐藏，如需查看请在「管理面板 → 站点配置」中开启「禁用黄色过滤器」。'
                    : `本页结果均已被内容过滤开关隐藏（累计过滤 ${filteredItemCount} 条），如需查看请在「管理面板 → 站点配置」中开启「禁用黄色过滤器」。`}
                </p>
                {hasMore && !filteredByYellowSource && (
                  <button
                    type='button'
                    onClick={handleLoadMore}
                    disabled={isLoadingMore}
                    className='px-4 py-2 rounded-lg text-sm font-medium bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 transition-colors disabled:opacity-50'
                  >
                    {isLoadingMore ? '加载中...' : '继续加载下一页'}
                  </button>
                )}
              </div>
            )}

          {/* 普通空状态 */}
          {!sourcesLoading &&
            !sourcesError &&
            sources.length > 0 &&
            !loading &&
            !error &&
            items.length === 0 &&
            !filteredByYellowSource &&
            filteredItemCount === 0 && (
              <div className='text-center text-gray-500 dark:text-gray-400 py-14'>
                当前分类暂无可播放内容
              </div>
            )}

          {/* 加载更多哨兵（自动触底翻页） */}
          {hasMore && !loading && !error && items.length > 0 && !allFilteredOnPage && (
            <div
              ref={(el) => {
                loadingRef.current = el;
              }}
              className='flex flex-col items-center justify-center mt-8 py-6 gap-2'
            >
              {isLoadingMore ? (
                <div className='flex items-center gap-2'>
                  <div className='animate-spin rounded-full h-5 w-5 border-b-2 border-green-500' />
                  <span className='text-sm text-gray-600 dark:text-gray-400'>
                    加载第 {page + 1} 页...
                  </span>
                </div>
              ) : (
                <button
                  type='button'
                  onClick={handleLoadMore}
                  className='text-xs sm:text-sm text-gray-500 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 transition-colors'
                >
                  已加载第 {page} / {pageCount} 页 · 点击或向下滚动加载更多
                </button>
              )}
            </div>
          )}

          {/* 没有更多数据提示 */}
          {!hasMore && !loading && !error && items.length > 0 && (
            <div className='text-center text-sm text-gray-500 dark:text-gray-400 py-8'>
              已加载全部内容（共 {items.length} 条）
            </div>
          )}
        </div>
      </div>
    </PageLayout>
  );
}

export default function SourcesPage() {
  return (
    <Suspense>
      <SourcesPageClient />
    </Suspense>
  );
}
