'use client';

import Link from 'next/link';

import { isNavActive } from '@/lib/nav';
import { useLibraryLinks } from '@/hooks/useNavLinks';

/** 手机片库页顶部的分类条，桌面端由顶部导航承担 */
export default function LibraryTabs({ activePath }: { activePath: string }) {
  const links = useLibraryLinks();

  return (
    <nav
      aria-label='片库分类'
      className='sticky top-[calc(3rem_+_env(safe-area-inset-top))] z-[700] border-b border-white/[0.06] bg-canvas/85 backdrop-blur-xl md:hidden'
    >
      <ul className='flex gap-1 overflow-x-auto px-2 scrollbar-hide'>
        {links.map((link) => {
          const active = isNavActive(link.href, activePath);
          return (
            <li key={link.href} className='shrink-0'>
              <Link
                href={link.href}
                aria-current={active ? 'page' : undefined}
                className={`relative flex h-11 items-center px-3 text-[15px] transition-colors ${
                  active
                    ? 'font-semibold text-white after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent'
                    : 'text-white/60'
                }`}
              >
                {link.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
