/* eslint-disable no-console */
'use client';

import { useEffect, useState } from 'react';

import type { PlayRecord } from '@/lib/db.client';
import {
  clearAllPlayRecords,
  getAllPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';

import { POSTER_ITEM_CLASS, POSTER_ROW_CLASS } from '@/components/posterRow';
import PosterSkeleton from '@/components/PosterSkeleton';
import ScrollableRow from '@/components/ScrollableRow';
import VideoCard from '@/components/VideoCard';

interface ContinueWatchingProps {
  className?: string;
  /** 区块标题 */
  title?: string;
  /** 跳过最近的几条（首页大图已经展示了最近一条） */
  skip?: number;
  /** 没有记录时显示空状态，而不是隐藏整个区块 */
  showEmpty?: boolean;
  /** 是否显示清空按钮 */
  allowClear?: boolean;
}

export default function ContinueWatching({
  className = '',
  title = '继续观看',
  skip = 0,
  showEmpty = false,
  allowClear = true,
}: ContinueWatchingProps) {
  const [playRecords, setPlayRecords] = useState<
    (PlayRecord & { key: string })[]
  >([]);
  const [loading, setLoading] = useState(true);

  // 处理播放记录数据更新的函数
  const updatePlayRecords = (allRecords: Record<string, PlayRecord>) => {
    // 将记录转换为数组并根据 save_time 由近到远排序
    const recordsArray = Object.entries(allRecords).map(([key, record]) => ({
      ...record,
      key,
    }));

    // 按 save_time 降序排序（最新的在前面）
    const sortedRecords = recordsArray.sort(
      (a, b) => b.save_time - a.save_time
    );

    setPlayRecords(sortedRecords);
  };

  useEffect(() => {
    const fetchPlayRecords = async () => {
      try {
        setLoading(true);

        // 从缓存或API获取所有播放记录
        const allRecords = await getAllPlayRecords();
        updatePlayRecords(allRecords);
      } catch (error) {
        console.error('获取播放记录失败:', error);
        setPlayRecords([]);
      } finally {
        setLoading(false);
      }
    };

    fetchPlayRecords();

    // 监听播放记录更新事件
    const unsubscribe = subscribeToDataUpdates(
      'playRecordsUpdated',
      (newRecords: Record<string, PlayRecord>) => {
        updatePlayRecords(newRecords);
      }
    );

    return unsubscribe;
  }, []);

  const visibleRecords = playRecords.slice(skip);

  // 没有记录时默认不渲染
  if (!loading && visibleRecords.length === 0 && !showEmpty) {
    return null;
  }

  // 计算播放进度百分比
  const getProgress = (record: PlayRecord) => {
    if (record.total_time === 0) return 0;
    return (record.play_time / record.total_time) * 100;
  };

  // 从 key 中解析 source 和 id
  const parseKey = (key: string) => {
    const [source, id] = key.split('+');
    return { source, id };
  };

  const handleClear = async () => {
    if (!window.confirm('清空全部观看记录？清空后无法恢复。')) return;
    await clearAllPlayRecords();
    setPlayRecords([]);
  };

  return (
    <section className={className}>
      <div className='mb-4 flex items-baseline justify-between gap-4 px-4 md:px-12'>
        <h2 className='text-xl font-semibold text-white md:text-[22px]'>
          {title}
        </h2>
        {allowClear && !loading && playRecords.length > 0 && (
          <button
            type='button'
            className='text-sm text-white/55 transition-colors hover:text-white'
            onClick={handleClear}
          >
            清空
          </button>
        )}
      </div>
      {!loading && visibleRecords.length === 0 ? (
        <p className='px-4 text-sm text-white/50 md:px-12'>还没有观看记录。</p>
      ) : (
        <ScrollableRow className={POSTER_ROW_CLASS}>
          {loading
            ? Array.from({ length: 6 }).map((_, index) => (
                <PosterSkeleton key={index} className={POSTER_ITEM_CLASS} />
              ))
            : visibleRecords.map((record) => {
                const { source, id } = parseKey(record.key);
                return (
                  <div key={record.key} className={POSTER_ITEM_CLASS}>
                    <VideoCard
                      id={id}
                      title={record.title}
                      poster={record.cover}
                      year={record.year}
                      source={source}
                      source_name={record.source_name}
                      progress={getProgress(record)}
                      episodes={record.total_episodes}
                      currentEpisode={record.index}
                      query={record.search_title}
                      from='playrecord'
                      onDelete={() =>
                        setPlayRecords((prev) =>
                          prev.filter((r) => r.key !== record.key)
                        )
                      }
                      type={record.total_episodes > 1 ? 'tv' : ''}
                    />
                  </div>
                );
              })}
        </ScrollableRow>
      )}
    </section>
  );
}
