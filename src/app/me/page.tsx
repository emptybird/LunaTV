/* eslint-disable @typescript-eslint/no-explicit-any */

'use client';

import { Suspense, useEffect, useState } from 'react';

import {
  clearAllFavorites,
  getAllFavorites,
  getAllPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';

import ContinueWatching from '@/components/ContinueWatching';
import PageLayout from '@/components/PageLayout';
import { POSTER_GRID_CLASS } from '@/components/posterRow';
import VideoCard from '@/components/VideoCard';

type FavoriteItem = {
  id: string;
  source: string;
  title: string;
  year?: string;
  poster: string;
  episodes: number;
  source_name: string;
  currentEpisode?: number;
  search_title?: string;
  origin?: 'vod' | 'live';
};

function MePageClient() {
  const [favoriteItems, setFavoriteItems] = useState<FavoriteItem[]>([]);
  const [loaded, setLoaded] = useState(false);

  // 收藏按保存时间从近到远排，并带上播放记录里的当前集数
  const updateFavoriteItems = async (allFavorites: Record<string, any>) => {
    const allPlayRecords = await getAllPlayRecords();
    const sorted = Object.entries(allFavorites)
      .sort(([, a], [, b]) => b.save_time - a.save_time)
      .map(([key, fav]) => {
        const plusIndex = key.indexOf('+');
        const source = key.slice(0, plusIndex);
        const id = key.slice(plusIndex + 1);
        const playRecord = allPlayRecords[key];

        return {
          id,
          source,
          title: fav.title,
          year: fav.year,
          poster: fav.cover,
          episodes: fav.total_episodes,
          source_name: fav.source_name,
          currentEpisode: playRecord?.index,
          search_title: fav?.search_title,
          origin: fav?.origin,
        } as FavoriteItem;
      });
    setFavoriteItems(sorted);
  };

  useEffect(() => {
    let cancelled = false;

    const loadFavorites = async () => {
      try {
        const allFavorites = await getAllFavorites();
        if (!cancelled) {
          await updateFavoriteItems(allFavorites);
        }
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };

    loadFavorites();

    // 监听收藏更新事件
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, any>) => {
        updateFavoriteItems(newFavorites);
      }
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const handleClear = async () => {
    if (!window.confirm('清空全部收藏？清空后无法恢复。')) return;
    await clearAllFavorites();
    setFavoriteItems([]);
  };

  return (
    <PageLayout activePath='/me'>
      <div className='px-4 pt-6 md:px-12 md:pt-10'>
        <h1 className='text-2xl font-bold text-white md:text-3xl'>我的</h1>
      </div>

      <ContinueWatching className='mt-8' showEmpty />

      <section className='mt-12 px-4 md:px-12'>
        <div className='mb-5 flex items-baseline justify-between gap-4'>
          <h2 className='text-xl font-semibold text-white md:text-[22px]'>
            收藏
            {favoriteItems.length > 0 && (
              <span className='ml-2 text-sm font-normal text-white/50'>
                {favoriteItems.length}
              </span>
            )}
          </h2>
          {favoriteItems.length > 0 && (
            <button
              type='button'
              onClick={handleClear}
              className='text-sm text-white/55 transition-colors hover:text-white'
            >
              清空
            </button>
          )}
        </div>

        {loaded && favoriteItems.length === 0 ? (
          <p className='text-sm text-white/50'>
            还没有收藏。播放时点「收藏」，影片就会出现在这里。
          </p>
        ) : (
          <div className={POSTER_GRID_CLASS}>
            {favoriteItems.map((item) => (
              <VideoCard
                key={item.id + item.source}
                query={item.search_title}
                {...item}
                from='favorite'
                type={item.episodes > 1 ? 'tv' : ''}
              />
            ))}
          </div>
        )}
      </section>
    </PageLayout>
  );
}

export default function MePage() {
  return (
    <Suspense>
      <MePageClient />
    </Suspense>
  );
}
