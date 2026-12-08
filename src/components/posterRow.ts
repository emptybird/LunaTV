/** 横向海报行的滚动容器样式，和页面左右留白对齐 */
export const POSTER_ROW_CLASS =
  'flex gap-3 overflow-x-auto scrollbar-hide px-4 pb-2 pt-1 sm:gap-5 md:px-12';

/** 横向海报行里每张海报的宽度 */
export const POSTER_ITEM_CLASS = 'w-[7.5rem] shrink-0 sm:w-[10.5rem]';

/** 海报网格（片库、搜索、收藏） */
export const POSTER_GRID_CLASS =
  'grid grid-cols-3 gap-x-3 gap-y-8 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:gap-x-5 sm:gap-y-10';
