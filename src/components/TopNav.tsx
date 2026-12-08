'use client';

import { ArrowLeft, Search } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';

import { isNavActive } from '@/lib/nav';
import { useNavLinks } from '@/hooks/useNavLinks';

import Logo from './Logo';
import { UserMenu } from './UserMenu';

interface TopNavProps {
  activePath: string;
  /** 首页大图模式：页面在顶部时导航透明，压在大图上 */
  overlay?: boolean;
  /** 播放页：手机顶栏左侧显示返回按钮 */
  showBack?: boolean;
}

export default function TopNav({
  activePath,
  overlay = false,
  showBack = false,
}: TopNavProps) {
  const router = useRouter();
  const links = useNavLinks();
  const [scrolled, setScrolled] = useState(false);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const onSearchPage = activePath.startsWith('/search');

  // 页面在 body 上滚动（见 globals.css），window 的滚动也一并监听
  useEffect(() => {
    const getScrollTop = () =>
      Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0
      );
    const onScroll = () => setScrolled(getScrollTop() > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    document.body.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.body.removeEventListener('scroll', onScroll);
    };
  }, []);

  // 按 / 聚焦搜索框
  useEffect(() => {
    if (onSearchPage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSearchPage]);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim().replace(/\s+/g, ' ');
    if (!trimmed) return;
    router.push(`/search?q=${encodeURIComponent(trimmed)}`);
    setQuery('');
    inputRef.current?.blur();
  };

  const handleBack = () => {
    if (window.history.length > 1) {
      router.back();
    } else {
      router.push('/');
    }
  };

  const solid = !overlay || scrolled;

  return (
    <header
      className={`fixed inset-x-0 top-0 z-[900] pt-[env(safe-area-inset-top)] transition-colors duration-200 ${
        solid
          ? 'border-b border-white/[0.06] bg-canvas/85 backdrop-blur-xl'
          : 'border-b border-transparent bg-gradient-to-b from-black/60 to-transparent bg-origin-border'
      }`}
    >
      {/* 桌面 */}
      <div className='hidden h-16 items-center gap-10 px-8 md:flex lg:px-12'>
        <Logo />
        <nav
          aria-label='主导航'
          className='flex min-w-0 items-center gap-6 overflow-x-auto text-[15px] scrollbar-hide lg:gap-7'
        >
          {links.map((link) => {
            const active = isNavActive(link.href, activePath);
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? 'page' : undefined}
                className={`relative shrink-0 py-2 transition-colors ${
                  active
                    ? 'font-semibold text-white after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent'
                    : 'text-white/65 hover:text-white'
                }`}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
        <div className='flex-1' />
        {!onSearchPage && (
          <form
            role='search'
            onSubmit={handleSearch}
            className='w-full max-w-[300px] shrink'
          >
            <label className='flex h-10 items-center gap-2.5 rounded-lg border border-white/10 bg-white/[0.08] px-3.5 transition-colors focus-within:border-white/30 focus-within:bg-white/[0.12]'>
              <Search
                className='h-4 w-4 shrink-0 text-white/60'
                aria-hidden='true'
              />
              <input
                ref={inputRef}
                type='search'
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder='搜索影片、剧集、动漫'
                aria-label='搜索'
                className='min-w-0 flex-1 border-0 bg-transparent p-0 text-sm text-white outline-none placeholder:text-white/45 focus:ring-0 [&::-webkit-search-cancel-button]:hidden'
              />
              <kbd className='hidden rounded border border-white/15 px-1.5 font-sans text-[11px] leading-5 text-white/55 lg:inline'>
                /
              </kbd>
            </label>
          </form>
        )}
        <UserMenu />
      </div>

      {/* 手机 */}
      <div className='flex h-12 items-center justify-between px-3 md:hidden'>
        {showBack ? (
          <button
            type='button'
            onClick={handleBack}
            aria-label='返回'
            className='grid h-10 w-10 place-items-center rounded-full text-white transition-colors hover:bg-white/10'
          >
            <ArrowLeft className='h-5 w-5' />
          </button>
        ) : (
          <Logo className='pl-1' />
        )}
        <UserMenu />
      </div>
    </header>
  );
}
