import type { ApiSite } from '@/lib/config';
import type { SourceCategory } from '@/lib/downstream';
import type { SearchResult } from '@/lib/types';
import { isYellowSource, isYellowType } from '@/lib/yellow';

export interface SourceSummary {
  key: string;
  name: string;
}

export interface SourceListResponse {
  sources: SourceSummary[];
  yellowFilterEnabled: boolean;
  filteredSourceCount: number;
}

export interface SourceBrowsePayload {
  source: SourceSummary;
  categories?: SourceCategory[];
  items: SearchResult[];
  page: number;
  pageCount: number;
  total: number;
  hasMore: boolean;
  yellowFilterEnabled: boolean;
  filteredByYellowSource: boolean;
  filteredCategoryCount: number;
  filteredItemCount: number;
  allFilteredOnPage: boolean;
}

/**
 * 按是否禁用黄色过滤器筛选可见片源列表
 */
export function filterSourcesByYellow(
  sites: ApiSite[],
  disableYellowFilter: boolean
): SourceListResponse {
  const yellowFilterEnabled = !disableYellowFilter;

  if (!yellowFilterEnabled) {
    return {
      sources: sites.map(({ key, name }) => ({ key, name })),
      yellowFilterEnabled: false,
      filteredSourceCount: 0,
    };
  }

  const visibleSources: SourceSummary[] = [];
  let filteredSourceCount = 0;

  for (const site of sites) {
    if (isYellowSource(site.name)) {
      filteredSourceCount += 1;
    } else {
      visibleSources.push({ key: site.key, name: site.name });
    }
  }

  return {
    sources: visibleSources,
    yellowFilterEnabled: true,
    filteredSourceCount,
  };
}

/**
 * 对源片库浏览结果应用黄色内容过滤（同时作用于分类和影片列表）
 */
export function applyYellowFilterToBrowseResult(params: {
  source: SourceSummary;
  rawCategories?: SourceCategory[];
  rawItems: SearchResult[];
  typeId?: string;
  page: number;
  pageCount: number;
  total: number;
  disableYellowFilter: boolean;
}): SourceBrowsePayload {
  const {
    source,
    rawCategories,
    rawItems,
    typeId,
    page,
    pageCount,
    total,
    disableYellowFilter,
  } = params;

  const yellowFilterEnabled = !disableYellowFilter;

  if (yellowFilterEnabled && isYellowSource(source.name)) {
    return {
      source,
      categories: rawCategories !== undefined ? [] : undefined,
      items: [],
      page,
      pageCount: 0,
      total: 0,
      hasMore: false,
      yellowFilterEnabled: true,
      filteredByYellowSource: true,
      filteredCategoryCount: rawCategories?.length ?? 0,
      filteredItemCount: rawItems.length,
      allFilteredOnPage: false,
    };
  }

  let categories: SourceCategory[] | undefined = rawCategories;
  let filteredCategoryCount = 0;
  const blockedCategoryIds = new Set<string>();

  if (yellowFilterEnabled && rawCategories !== undefined) {
    categories = [];
    for (const cat of rawCategories) {
      if (isYellowType(cat.name)) {
        filteredCategoryCount += 1;
        blockedCategoryIds.add(cat.id);
      } else {
        categories.push(cat);
      }
    }
  }

  const isSelectedCategoryBlocked = Boolean(
    yellowFilterEnabled && typeId && blockedCategoryIds.has(typeId)
  );

  let items = rawItems;
  let filteredItemCount = 0;

  if (isSelectedCategoryBlocked) {
    items = [];
    filteredItemCount = rawItems.length;
  } else if (yellowFilterEnabled) {
    items = [];
    for (const item of rawItems) {
      if (isYellowType(item.type_name)) {
        filteredItemCount += 1;
      } else {
        items.push(item);
      }
    }
  }

  const allFilteredOnPage =
    rawItems.length > 0 && items.length === 0 && filteredItemCount > 0;

  const hasMore = !isSelectedCategoryBlocked && page < pageCount;

  return {
    source,
    categories,
    items,
    page,
    pageCount,
    total,
    hasMore,
    yellowFilterEnabled,
    filteredByYellowSource: false,
    filteredCategoryCount,
    filteredItemCount,
    allFilteredOnPage,
  };
}
