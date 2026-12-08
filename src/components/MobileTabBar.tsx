'use client';

import { House, LayoutGrid, LucideIcon, Search, UserRound } from 'lucide-react';
import Link from 'next/link';

import { isLibraryPath } from '@/lib/nav';

interface Tab {
  label: string;
  href: string;
  icon: LucideIcon;
  match: (path: string) => boolean;
}

const TABS: Tab[] = [
  { label: '首页', href: '/', icon: House, match: (p) => p === '/' },
  {
    label: '片库',
    href: '/douban?type=movie',
    icon: LayoutGrid,
    match: isLibraryPath,
  },
  {
    label: '搜索',
    href: '/search',
    icon: Search,
    match: (p) => p.startsWith('/search'),
  },
  {
    label: '我的',
    href: '/me',
    icon: UserRound,
    match: (p) => p.startsWith('/me'),
  },
];

/** 手机底部导航：只保留四项，片库里的分类在页面顶部切换 */
export default function MobileTabBar({ activePath }: { activePath: string }) {
  return (
    <nav
      aria-label='底部导航'
      className='fixed inset-x-0 bottom-0 z-[800] border-t border-white/[0.06] bg-canvas/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden'
    >
      <ul className='grid h-14 grid-cols-4'>
        {TABS.map(({ label, href, icon: Icon, match }) => {
          const active = match(activePath);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`flex h-full flex-col items-center justify-center gap-1 text-[11px] transition-colors ${
                  active ? 'font-medium text-white' : 'text-white/50'
                }`}
              >
                <Icon
                  className='h-[22px] w-[22px]'
                  strokeWidth={active ? 2.2 : 1.8}
                  aria-hidden='true'
                />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
