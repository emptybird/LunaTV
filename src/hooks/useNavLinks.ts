'use client';

import { useEffect, useMemo, useState } from 'react';

import { LIBRARY_LINKS, NavLink } from '@/lib/nav';

interface RuntimeNavConfig {
  ENABLE_WEB_LIVE?: boolean;
  CUSTOM_CATEGORIES?: unknown[];
}

/**
 * 片库分类链接。直播和自定义分类取决于运行时配置，
 * 挂载后再加上，避免服务端和客户端渲染结果不一致。
 */
export function useLibraryLinks(): NavLink[] {
  const [extra, setExtra] = useState<NavLink[]>([]);

  useEffect(() => {
    const runtimeConfig = (
      window as unknown as { RUNTIME_CONFIG?: RuntimeNavConfig }
    ).RUNTIME_CONFIG;
    const links: NavLink[] = [];
    if (runtimeConfig?.ENABLE_WEB_LIVE) {
      links.push({ label: '直播', href: '/live' });
    }
    if ((runtimeConfig?.CUSTOM_CATEGORIES?.length ?? 0) > 0) {
      links.push({ label: '自定义', href: '/douban?type=custom' });
    }
    setExtra(links);
  }, []);

  return useMemo(() => [...LIBRARY_LINKS, ...extra], [extra]);
}

/** 桌面顶部导航：首页 + 片库分类 + 我的 */
export function useNavLinks(): NavLink[] {
  const libraryLinks = useLibraryLinks();
  return useMemo(
    () => [
      { label: '首页', href: '/' },
      ...libraryLinks,
      { label: '我的', href: '/me' },
    ],
    [libraryLinks]
  );
}
