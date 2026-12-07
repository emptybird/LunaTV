'use client';

import React, { useCallback, useEffect, useRef } from 'react';

import type { SourceCategory } from '@/lib/downstream';
import type { SourceSummary } from '@/lib/source-browse';

interface SourceSelectorProps {
  sources: SourceSummary[];
  selectedSource: string;
  categories: SourceCategory[];
  selectedCategory: string;
  categoriesLoading?: boolean;
  onSourceChange: (sourceKey: string) => void;
  onCategoryChange: (categoryId: string) => void;
}

const SourceSelector: React.FC<SourceSelectorProps> = ({
  sources,
  selectedSource,
  categories,
  selectedCategory,
  categoriesLoading = false,
  onSourceChange,
  onCategoryChange,
}) => {
  const sourceScrollRef = useRef<HTMLDivElement>(null);
  const categoryScrollRef = useRef<HTMLDivElement>(null);

  const attachHorizontalWheel = useCallback(
    (container: HTMLDivElement | null) => {
      if (!container) return undefined;

      const handleWheel = (e: WheelEvent) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        if (container.scrollWidth <= container.clientWidth) return;
        e.preventDefault();
        e.stopPropagation();
        container.scrollLeft += e.deltaY * 1.8;
      };

      container.addEventListener('wheel', handleWheel, { passive: false });
      return () => {
        container.removeEventListener('wheel', handleWheel);
      };
    },
    []
  );

  useEffect(() => {
    return attachHorizontalWheel(sourceScrollRef.current);
  }, [attachHorizontalWheel, sources.length]);

  useEffect(() => {
    return attachHorizontalWheel(categoryScrollRef.current);
  }, [attachHorizontalWheel, categories.length]);

  const categoryOptions = [
    { id: 'all', name: '全部' },
    ...categories,
  ];

  return (
    <div className='space-y-3 sm:space-y-4'>
      {/* 一级选择器：视频源 */}
      <div className='flex flex-col sm:flex-row sm:items-center gap-2'>
        <span className='text-xs sm:text-sm font-medium text-gray-600 dark:text-gray-400 min-w-[48px] flex-shrink-0'>
          片源
        </span>
        <div
          ref={sourceScrollRef}
          className='overflow-x-auto scrollbar-hide max-w-full'
        >
          <div className='inline-flex bg-gray-200/60 rounded-full p-0.5 sm:p-1 dark:bg-gray-700/60 backdrop-blur-sm gap-0.5'>
            {sources.map((source) => {
              const isActive = selectedSource === source.key;
              return (
                <button
                  key={source.key}
                  type='button'
                  onClick={() => onSourceChange(source.key)}
                  className={`px-2.5 py-1 sm:px-4 sm:py-1.5 text-xs sm:text-sm font-medium rounded-full transition-all duration-200 whitespace-nowrap ${
                    isActive
                      ? 'bg-white dark:bg-gray-500 text-gray-900 dark:text-gray-100 shadow-sm cursor-default'
                      : 'text-gray-700 hover:text-gray-900 dark:text-gray-300 dark:hover:text-gray-100 cursor-pointer'
                  }`}
                >
                  {source.name}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 二级选择器：源站分类 */}
      <div className='flex flex-col sm:flex-row sm:items-center gap-2'>
        <span className='text-xs sm:text-sm font-medium text-gray-600 dark:text-gray-400 min-w-[48px] flex-shrink-0'>
          分类
        </span>
        {categoriesLoading ? (
          <div className='flex items-center gap-2 py-1'>
            <div className='h-7 w-14 rounded-full bg-gray-200/80 dark:bg-gray-700/80 animate-pulse' />
            <div className='h-7 w-16 rounded-full bg-gray-200/80 dark:bg-gray-700/80 animate-pulse' />
            <div className='h-7 w-16 rounded-full bg-gray-200/80 dark:bg-gray-700/80 animate-pulse' />
          </div>
        ) : (
          <div
            ref={categoryScrollRef}
            className='overflow-x-auto scrollbar-hide max-w-full'
          >
            <div className='inline-flex bg-gray-200/60 rounded-full p-0.5 sm:p-1 dark:bg-gray-700/60 backdrop-blur-sm gap-0.5'>
              {categoryOptions.map((category) => {
                const isActive = selectedCategory === category.id;
                return (
                  <button
                    key={category.id}
                    type='button'
                    onClick={() => onCategoryChange(category.id)}
                    className={`px-2.5 py-1 sm:px-4 sm:py-1.5 text-xs sm:text-sm font-medium rounded-full transition-all duration-200 whitespace-nowrap ${
                      isActive
                        ? 'bg-white dark:bg-gray-500 text-gray-900 dark:text-gray-100 shadow-sm cursor-default'
                        : 'text-gray-700 hover:text-gray-900 dark:text-gray-300 dark:hover:text-gray-100 cursor-pointer'
                    }`}
                  >
                    {category.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default SourceSelector;
