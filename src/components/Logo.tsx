'use client';

import Link from 'next/link';

import { useSite } from './SiteProvider';

/** 站点标志：月牙 + 站名，站名以 TV 结尾时 TV 用浅一级的字色 */
export default function Logo({ className = '' }: { className?: string }) {
  const { siteName } = useSite();
  const match = siteName.match(/^(.+?)(TV)$/i);

  return (
    <Link
      href='/'
      aria-label={`${siteName} 首页`}
      className={`flex shrink-0 select-none items-center gap-2 text-white ${className}`}
    >
      <svg
        width='20'
        height='20'
        viewBox='0 0 24 24'
        fill='currentColor'
        aria-hidden='true'
      >
        <path d='M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z' />
      </svg>
      <span className='text-lg font-semibold tracking-tight'>
        {match ? (
          <>
            {match[1]}
            <span className='font-normal text-white/60'>{match[2]}</span>
          </>
        ) : (
          siteName
        )}
      </span>
    </Link>
  );
}
