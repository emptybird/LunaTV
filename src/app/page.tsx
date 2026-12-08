/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

import { ArrowUpRight, ChevronRight, Heart, Play, Search } from 'lucide-react';
import Link from 'next/link';
import { ReactNode, Suspense, useEffect, useState } from 'react';

import {
  BangumiCalendarData,
  GetBangumiCalendarData,
} from '@/lib/bangumi.client';
import type { PlayRecord } from '@/lib/db.client';
import {
  deleteFavorite,
  generateStorageKey,
  getAllPlayRecords,
  isFavorited,
  saveFavorite,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import { DoubanItem } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import ContinueWatching from '@/components/ContinueWatching';
import PageLayout from '@/components/PageLayout';
import { POSTER_ITEM_CLASS, POSTER_ROW_CLASS } from '@/components/posterRow';
import PosterSkeleton from '@/components/PosterSkeleton';
import ScrollableRow from '@/components/ScrollableRow';
import VideoCard from '@/components/VideoCard';

type RecordWithKey = PlayRecord & { key: string };

const WEEKDAYS = [
  { en: 'Mon', short: '一', label: '周一' },
  { en: 'Tue', short: '二', label: '周二' },
  { en: 'Wed', short: '三', label: '周三' },
  { en: 'Thu', short: '四', label: '周四' },
  { en: 'Fri', short: '五', label: '周五' },
  { en: 'Sat', short: '六', label: '周六' },
  { en: 'Sun', short: '日', label: '周日' },
];

const getTodayWeekday = () =>
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date().getDay()];

const isValidYear = (year?: string) =>
  Boolean(year && year !== 'unknown' && year.trim() !== '');

// 桌面端：左侧压暗放文字，右侧露出画面，底部融进页面底色，顶部给导航留一层暗边
const HERO_SHADE_DESKTOP =
  'linear-gradient(90deg, rgba(10,10,11,0.94) 0%, rgba(10,10,11,0.72) 32%, rgba(10,10,11,0.12) 64%, rgba(10,10,11,0) 80%), linear-gradient(0deg, #0A0A0B 0%, rgba(10,10,11,0) 38%), linear-gradient(180deg, rgba(10,10,11,0.55) 0%, rgba(10,10,11,0) 18%)';
// 手机端：文字在下半部分，从底部往上压暗
const HERO_SHADE_MOBILE =
  'linear-gradient(0deg, #0A0A0B 0%, rgba(10,10,11,0.9) 34%, rgba(10,10,11,0.5) 56%, rgba(10,10,11,0) 80%), linear-gradient(180deg, rgba(10,10,11,0.6) 0%, rgba(10,10,11,0) 20%)';

const PRIMARY_BUTTON =
  'inline-flex h-12 items-center gap-2.5 rounded-lg bg-accent px-6 text-base font-semibold text-accent-fg transition-colors hover:bg-white';
const SECONDARY_BUTTON =
  'inline-flex h-12 items-center gap-2 rounded-lg bg-white/[0.14] px-5 text-base font-medium text-white backdrop-blur transition-colors hover:bg-white/20';

/** 大图框架：海报居中裁切铺满整块，高斯模糊后做背景 */
function HeroFrame({
  cover,
  children,
}: {
  cover?: string;
  children: ReactNode;
}) {
  const image = cover ? processImageUrl(cover) : '';

  return (
    <section className='relative isolate overflow-hidden'>
      {image && (
        // 图片四周多出 3rem 再模糊，模糊后发虚的边缘落在可视区外
        <div aria-hidden='true' className='absolute -inset-12 -z-20'>
          <img
            src={image}
            alt=''
            referrerPolicy='no-referrer'
            className='h-full w-full object-cover object-center blur-[10px] md:blur-[20px]'
          />
        </div>
      )}
      <div
        aria-hidden='true'
        className='absolute inset-0 -z-10 md:hidden'
        style={{ background: HERO_SHADE_MOBILE }}
      />
      <div
        aria-hidden='true'
        className='absolute inset-0 -z-10 hidden md:block'
        style={{ background: HERO_SHADE_DESKTOP }}
      />
      <div className='flex min-h-[460px] items-end px-4 pb-10 pt-[calc(4.5rem_+_env(safe-area-inset-top))] md:min-h-[600px] md:px-12 md:pb-14 md:pt-28'>
        <div className='flex min-w-0 max-w-[620px] flex-1 flex-col gap-4'>
          {children}
        </div>
      </div>
    </section>
  );
}

function HeroTitle({ label, title }: { label: string; title: string }) {
  return (
    <>
      <div className='text-[13px] tracking-[0.08em] text-white/65'>{label}</div>
      <h1 className='line-clamp-2 text-4xl font-bold leading-[1.1] tracking-wide text-white md:text-6xl'>
        {title}
      </h1>
    </>
  );
}

/** 有观看记录：继续看最近的一部 */
function ContinueHero({ record }: { record: RecordWithKey }) {
  const plusIndex = record.key.indexOf('+');
  const source = record.key.slice(0, plusIndex);
  const id = record.key.slice(plusIndex + 1);
  const [favorited, setFavorited] = useState(false);

  useEffect(() => {
    let cancelled = false;
    isFavorited(source, id)
      .then((fav) => {
        if (!cancelled) setFavorited(fav);
      })
      .catch(() => undefined);

    const storageKey = generateStorageKey(source, id);
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (favorites: Record<string, any>) => {
        setFavorited(Boolean(favorites[storageKey]));
      }
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [source, id]);

  const toggleFavorite = async () => {
    try {
      if (favorited) {
        await deleteFavorite(source, id);
        setFavorited(false);
      } else {
        await saveFavorite(source, id, {
          title: record.title,
          source_name: record.source_name,
          year: record.year,
          cover: record.cover,
          total_episodes: record.total_episodes,
          save_time: Date.now(),
          search_title: record.search_title,
        });
        setFavorited(true);
      }
    } catch (err) {
      console.error('切换收藏状态失败:', err);
    }
  };

  const isSeries = record.total_episodes > 1;
  const query = record.search_title?.trim() || '';
  const playUrl = `/play?source=${source}&id=${id}&title=${encodeURIComponent(
    record.title
  )}${record.year ? `&year=${record.year}` : ''}${
    query ? `&stitle=${encodeURIComponent(query)}` : ''
  }${isSeries ? '&stype=tv' : ''}`;

  const percent =
    record.total_time > 0
      ? Math.min(100, (record.play_time / record.total_time) * 100)
      : 0;
  const remainMinutes =
    record.total_time > 0
      ? Math.max(1, Math.round((record.total_time - record.play_time) / 60))
      : 0;

  const meta = [
    isValidYear(record.year) ? record.year : '',
    isSeries ? `共 ${record.total_episodes} 集` : '电影',
    record.source_name,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <HeroFrame cover={record.cover}>
      <HeroTitle label='继续观看' title={record.title} />
      <div className='text-sm text-white/65'>{meta}</div>
      {record.total_time > 0 && (
        <div className='flex flex-wrap items-center gap-x-3 gap-y-2 text-sm'>
          {isSeries && (
            <span className='text-white/90'>第 {record.index} 集</span>
          )}
          <div className='h-[3px] w-40 overflow-hidden rounded-full bg-white/20 md:w-52'>
            <div
              className='h-full rounded-full bg-accent'
              style={{ width: `${percent}%` }}
            />
          </div>
          <span className='text-white/60'>剩余 {remainMinutes} 分钟</span>
        </div>
      )}
      <div className='mt-2 flex flex-wrap gap-3'>
        <Link href={playUrl} className={PRIMARY_BUTTON}>
          <Play className='h-4 w-4' fill='currentColor' aria-hidden='true' />
          继续播放
        </Link>
        <button
          type='button'
          onClick={toggleFavorite}
          aria-label={favorited ? '取消收藏' : '收藏'}
          aria-pressed={favorited}
          className='grid h-12 w-12 place-items-center rounded-lg bg-white/[0.14] text-white backdrop-blur transition-colors hover:bg-white/20'
        >
          <Heart
            className={`h-5 w-5 ${favorited ? 'fill-white' : ''}`}
            aria-hidden='true'
          />
        </button>
      </div>
    </HeroFrame>
  );
}

/** 没有观看记录：推荐豆瓣热门第一名 */
function FeaturedHero({
  item,
  label,
  type,
}: {
  item: DoubanItem;
  label: string;
  type: 'tv' | 'movie';
}) {
  const playUrl = `/play?title=${encodeURIComponent(item.title.trim())}${
    item.year ? `&year=${item.year}` : ''
  }${type === 'movie' ? '&stype=movie' : ''}`;
  const meta = [
    isValidYear(item.year) ? item.year : '',
    item.rate ? `豆瓣 ${item.rate}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <HeroFrame cover={item.poster}>
      <HeroTitle label={label} title={item.title} />
      {meta && <div className='text-sm text-white/65'>{meta}</div>}
      <div className='mt-2 flex flex-wrap gap-3'>
        <Link href={playUrl} className={PRIMARY_BUTTON}>
          <Play className='h-4 w-4' fill='currentColor' aria-hidden='true' />
          播放
        </Link>
        {item.id && (
          <a
            href={`https://movie.douban.com/subject/${item.id}`}
            target='_blank'
            rel='noopener noreferrer'
            className={SECONDARY_BUTTON}
          >
            豆瓣详情
            <ArrowUpRight className='h-4 w-4' aria-hidden='true' />
          </a>
        )}
      </div>
    </HeroFrame>
  );
}

function HeroSkeleton() {
  return (
    <section aria-hidden='true'>
      <div className='flex min-h-[460px] items-end px-4 pb-10 pt-[calc(4.5rem_+_env(safe-area-inset-top))] md:min-h-[600px] md:px-12 md:pb-14 md:pt-28'>
        <div className='w-full max-w-[560px] space-y-4'>
          <div className='h-4 w-20 animate-pulse rounded bg-white/[0.06]' />
          <div className='h-14 w-3/4 animate-pulse rounded-lg bg-white/[0.06]' />
          <div className='h-4 w-1/2 animate-pulse rounded bg-white/[0.05]' />
          <div className='flex gap-3 pt-2'>
            <div className='h-12 w-36 animate-pulse rounded-lg bg-white/[0.08]' />
            <div className='h-12 w-12 animate-pulse rounded-lg bg-white/[0.06]' />
          </div>
        </div>
      </div>
    </section>
  );
}

/** 数据都没取到时的兜底：引导去搜索或片库 */
function EmptyHero() {
  return (
    <section className='px-4 pb-10 pt-[calc(4.5rem_+_env(safe-area-inset-top))] md:px-12 md:pb-14 md:pt-28'>
      <h1 className='text-3xl font-bold text-white md:text-5xl'>
        想看点什么？
      </h1>
      <p className='mt-3 text-white/60'>搜索片名，或者去片库逛逛。</p>
      <div className='mt-6 flex flex-wrap gap-3'>
        <Link href='/search' className={PRIMARY_BUTTON}>
          <Search className='h-4 w-4' aria-hidden='true' />
          搜索
        </Link>
        <Link href='/douban?type=movie' className={SECONDARY_BUTTON}>
          片库
        </Link>
      </div>
    </section>
  );
}

function SectionHeader({
  title,
  href,
  children,
}: {
  title: string;
  href?: string;
  children?: ReactNode;
}) {
  return (
    <div className='mb-4 flex items-center justify-between gap-4 px-4 md:px-12'>
      <div className='flex min-w-0 items-center gap-5'>
        <h2 className='shrink-0 text-xl font-semibold text-white md:text-[22px]'>
          {title}
        </h2>
        {children}
      </div>
      {href && (
        <Link
          href={href}
          className='flex shrink-0 items-center text-sm text-white/60 transition-colors hover:text-white'
        >
          全部
          <ChevronRight className='h-4 w-4' aria-hidden='true' />
        </Link>
      )}
    </div>
  );
}

function RowMessage({ children }: { children: ReactNode }) {
  return <p className='px-4 text-sm text-white/50 md:px-12'>{children}</p>;
}

function DoubanRow({
  items,
  loading,
  type,
}: {
  items: DoubanItem[];
  loading: boolean;
  type?: 'movie';
}) {
  if (!loading && items.length === 0) {
    return <RowMessage>暂时没有获取到内容，稍后再来看看。</RowMessage>;
  }

  return (
    <ScrollableRow className={POSTER_ROW_CLASS}>
      {loading
        ? Array.from({ length: 8 }).map((_, index) => (
            <PosterSkeleton key={index} className={POSTER_ITEM_CLASS} />
          ))
        : items.map((item, index) => (
            <div key={`${item.id}-${index}`} className={POSTER_ITEM_CLASS}>
              <VideoCard
                from='douban'
                title={item.title}
                poster={item.poster}
                douban_id={Number(item.id)}
                rate={item.rate}
                year={item.year}
                type={type}
              />
            </div>
          ))}
    </ScrollableRow>
  );
}

function HomeClient() {
  const [hotMovies, setHotMovies] = useState<DoubanItem[]>([]);
  const [hotTvShows, setHotTvShows] = useState<DoubanItem[]>([]);
  const [hotVarietyShows, setHotVarietyShows] = useState<DoubanItem[]>([]);
  const [bangumiCalendarData, setBangumiCalendarData] = useState<
    BangumiCalendarData[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [records, setRecords] = useState<RecordWithKey[]>([]);
  const [recordsLoaded, setRecordsLoaded] = useState(false);
  // 星期在客户端确定，避免服务端和浏览器时区不同导致不一致
  const [weekday, setWeekday] = useState('');

  useEffect(() => {
    setWeekday(getTodayWeekday());
  }, []);

  // 观看记录：大图展示最近一部
  useEffect(() => {
    const updateRecords = (allRecords: Record<string, PlayRecord>) => {
      setRecords(
        Object.entries(allRecords)
          .map(([key, record]) => ({ ...record, key }))
          .sort((a, b) => b.save_time - a.save_time)
      );
    };

    getAllPlayRecords()
      .then(updateRecords)
      .catch((error) => console.error('获取播放记录失败:', error))
      .finally(() => setRecordsLoaded(true));

    const unsubscribe = subscribeToDataUpdates(
      'playRecordsUpdated',
      (allRecords: Record<string, PlayRecord>) => updateRecords(allRecords)
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    const fetchRecommendData = async () => {
      try {
        setLoading(true);

        // 并行获取热门电影、热门剧集、热门综艺和番剧日历
        // 使用 allSettled 避免单个请求失败导致全部数据为空
        const [moviesRes, tvShowsRes, varietyShowsRes, bangumiRes] =
          await Promise.allSettled([
            getDoubanCategories({
              kind: 'movie',
              category: '热门',
              type: '全部',
            }),
            getDoubanCategories({ kind: 'tv', category: 'tv', type: 'tv' }),
            getDoubanCategories({ kind: 'tv', category: 'show', type: 'show' }),
            GetBangumiCalendarData(),
          ]);

        if (moviesRes.status === 'fulfilled' && moviesRes.value.code === 200) {
          setHotMovies(moviesRes.value.list);
        } else if (moviesRes.status === 'rejected') {
          console.error('获取热门电影失败:', moviesRes.reason);
        }

        if (
          tvShowsRes.status === 'fulfilled' &&
          tvShowsRes.value.code === 200
        ) {
          setHotTvShows(tvShowsRes.value.list);
        } else if (tvShowsRes.status === 'rejected') {
          console.error('获取热门剧集失败:', tvShowsRes.reason);
        }

        if (
          varietyShowsRes.status === 'fulfilled' &&
          varietyShowsRes.value.code === 200
        ) {
          setHotVarietyShows(varietyShowsRes.value.list);
        } else if (varietyShowsRes.status === 'rejected') {
          console.error('获取热门综艺失败:', varietyShowsRes.reason);
        }

        if (bangumiRes.status === 'fulfilled') {
          setBangumiCalendarData(bangumiRes.value);
        } else {
          console.error('获取番剧日历失败:', bangumiRes.reason);
        }
      } catch (error) {
        console.error('获取推荐数据失败:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchRecommendData();
  }, []);

  const latestRecord = records[0];
  const featured = hotTvShows[0] || hotMovies[0];
  const featuredIsTv = Boolean(hotTvShows[0]);

  let hero: ReactNode;
  if (latestRecord) {
    hero = <ContinueHero record={latestRecord} />;
  } else if (!recordsLoaded || (loading && !featured)) {
    hero = <HeroSkeleton />;
  } else if (featured) {
    hero = (
      <FeaturedHero
        item={featured}
        label={featuredIsTv ? '热门剧集' : '热门电影'}
        type={featuredIsTv ? 'tv' : 'movie'}
      />
    );
  } else {
    hero = <EmptyHero />;
  }

  const todayAnimes =
    bangumiCalendarData.find((item) => item.weekday.en === weekday)?.items ||
    [];

  const weekdayButtons = (labelKey: 'short' | 'label') =>
    WEEKDAYS.map((day) => {
      const active = weekday === day.en;
      return (
        <button
          key={day.en}
          type='button'
          role='tab'
          aria-selected={active}
          onClick={() => setWeekday(day.en)}
          className={`relative h-9 shrink-0 px-2 text-sm transition-colors ${
            active
              ? 'font-semibold text-white after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent'
              : 'text-white/55 hover:text-white'
          }`}
        >
          {day[labelKey]}
        </button>
      );
    });

  return (
    <PageLayout overlayHeader>
      {hero}

      <div className='flex flex-col gap-10 pt-2 md:gap-12'>
        {/* 其余观看记录，最近一部已经在大图里 */}
        <ContinueWatching title='还在看' skip={1} allowClear={false} />

        <section>
          <SectionHeader title='热门剧集' href='/douban?type=tv' />
          <DoubanRow items={hotTvShows} loading={loading} />
        </section>

        <section>
          <SectionHeader title='新番放送' href='/douban?type=anime'>
            <div
              role='tablist'
              aria-label='按星期查看新番'
              className='hidden items-center gap-1 sm:flex'
            >
              {weekdayButtons('short')}
            </div>
          </SectionHeader>
          <div
            role='tablist'
            aria-label='按星期查看新番'
            className='-mt-2 mb-3 flex gap-1 overflow-x-auto px-2 scrollbar-hide sm:hidden'
          >
            {weekdayButtons('label')}
          </div>
          {!loading && todayAnimes.length === 0 ? (
            <RowMessage>这一天没有新番更新。</RowMessage>
          ) : (
            <ScrollableRow className={POSTER_ROW_CLASS}>
              {loading
                ? Array.from({ length: 8 }).map((_, index) => (
                    <PosterSkeleton key={index} className={POSTER_ITEM_CLASS} />
                  ))
                : todayAnimes.map((anime, index) => (
                    <div
                      key={`${anime.id}-${index}`}
                      className={POSTER_ITEM_CLASS}
                    >
                      <VideoCard
                        from='douban'
                        title={anime.name_cn || anime.name}
                        altTitle={
                          anime.name &&
                          anime.name !== (anime.name_cn || anime.name)
                            ? anime.name
                            : undefined
                        }
                        poster={
                          anime.images.large ||
                          anime.images.common ||
                          anime.images.medium ||
                          anime.images.small ||
                          anime.images.grid
                        }
                        douban_id={anime.id}
                        rate={anime.rating?.score?.toFixed(1) || ''}
                        year={anime.air_date?.split('-')?.[0] || ''}
                        isBangumi={true}
                      />
                    </div>
                  ))}
            </ScrollableRow>
          )}
        </section>

        <section>
          <SectionHeader title='热门电影' href='/douban?type=movie' />
          <DoubanRow items={hotMovies} loading={loading} type='movie' />
        </section>

        <section>
          <SectionHeader title='热门综艺' href='/douban?type=show' />
          <DoubanRow items={hotVarietyShows} loading={loading} />
        </section>
      </div>
    </PageLayout>
  );
}

export default function Home() {
  return (
    <Suspense>
      <HomeClient />
    </Suspense>
  );
}
