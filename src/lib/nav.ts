export interface NavLink {
  label: string;
  href: string;
}

/** 片库分类：顶部导航和手机片库分类条共用 */
export const LIBRARY_LINKS: NavLink[] = [
  { label: '电影', href: '/douban?type=movie' },
  { label: '剧集', href: '/douban?type=tv' },
  { label: '动漫', href: '/douban?type=anime' },
  { label: '综艺', href: '/douban?type=show' },
  { label: '片源', href: '/sources' },
];

/** 属于「片库」的页面路径前缀 */
export const LIBRARY_PREFIXES = ['/douban', '/sources', '/live'];

export function isLibraryPath(path: string): boolean {
  return LIBRARY_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 判断导航项是否对应当前页面 */
export function isNavActive(href: string, activePath: string): boolean {
  const active = safeDecode(activePath);
  const target = safeDecode(href);

  if (target === '/') return active === '/';
  if (
    active === target ||
    active.startsWith(`${target}?`) ||
    active.startsWith(`${target}/`)
  ) {
    return true;
  }

  const type = target.match(/type=([^&]+)/)?.[1];
  return (
    Boolean(type) &&
    active.startsWith('/douban') &&
    active.includes(`type=${type}`)
  );
}
