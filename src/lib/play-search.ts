import type { SearchResult } from '@/lib/types';
import { isYellowSource } from '@/lib/yellow';

export const PLAY_SEARCH_DEFAULTS = {
  /** 播放页精准查源最大翻页数：只拉第 1 页，控制延迟与 Workers 子请求数 */
  MAX_PAGES: 1,
  /** 播放模式单页超时（ms） */
  PAGE_TIMEOUT_MS: 3500,
  /** 播放模式单源总超时（ms） */
  SOURCE_TIMEOUT_MS: 6000,
  /** 普通聚合搜索单源总超时（ms） */
  DEFAULT_SOURCE_TIMEOUT_MS: 15000,
  /** 流式查源早停阈值：凑齐前 N 个精确匹配源立即进入起播/优选 */
  EARLY_START_TARGET_SOURCES: 3,
  /** 流式查源短宽限窗口：收到首个精确匹配源后再等待的毫秒数 */
  EARLY_START_GRACE_MS: 700,
  /** 优选测速单源超时（ms）：覆盖 1~2MB 首片 1080p 下载时间，避免健康源误超时 */
  PREFER_TEST_TIMEOUT_MS: 4500,
  /** 优选测速出现高质量快源后的快速定标窗口（ms），避免苦等慢源超时 */
  PREFER_FAST_WIN_SETTLE_MS: 350,
  /** 播放查源默认分片数：通过 2 条并发 SSE 突破单 Worker 6 并发出站连接上限（4 -> 8 并发） */
  PLAY_SSE_SHARDS: 2,
} as const;

export interface PlaySourceMatchCriteria {
  title: string;
  altTitle?: string;
  year?: string;
  searchType?: string;
  /** 允许年份 ±1 容错（跨年番剧或地区首播年份差异时作为降级匹配使用） */
  allowYearTolerance?: boolean;
}

export interface LinkedAbortController {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

export interface CanonicalTitleInfo {
  base: string;
  seq: number | null;
  isNonFeature: boolean;
}

const CN_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseSeasonNumber(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return n >= 1 && n <= 20 ? n : null;
  }
  if (trimmed in CN_NUM_MAP) {
    return CN_NUM_MAP[trimmed];
  }
  if (trimmed.startsWith('十') && trimmed.length === 2) {
    const unit = CN_NUM_MAP[trimmed[1]];
    return unit ? 10 + unit : null;
  }
  return null;
}

const NON_FEATURE_PATTERN =
  /(?:电影解说|影视解说|解说版?|预告片?|花絮|彩蛋|抢先版)$|\[[^\]]*(?:解说|预告|花絮)[^\]]*\]|【[^】]*(?:解说|预告|花絮)[^】]*】/i;

const PUNCT_AND_SPACE_PATTERN =
  /[\s\-—–·‧・•:：,，.。!！?？~～()（）[\]【】《》「」『』'"`/\\|｜+＋_]+/g;

/**
 * 标准化片名用于精确匹配（去除所有空白并转小写）
 */
export function normalizeVideoTitle(title: string): string {
  return (title || '').replace(/\s+/g, '').toLowerCase();
}

/**
 * 规范化片名用于容错匹配：
 * - NFKC 统一全角/半角标点与数字；
 * - 统一常见季/部/Part/Season 编号表示（如「第2部分」=「Part 2」，「 2」=「第二季」=「Season 2」）；
 * - 忽略标点/括号/间隔号差异（如「战斗之魂[Re] 绝界之空」=「战斗之魂Re绝界之空」，「PSYREN -决战游戏-」=「PSYREN 决战游戏」）；
 * - 标记解说/预告类非正片条目避免误匹配。
 */
export function parseCanonicalTitle(title: string): CanonicalTitleInfo {
  const raw = (title || '').normalize('NFKC').trim();
  const isNonFeature = NON_FEATURE_PATTERN.test(raw);
  let text = raw.toLowerCase().replace(/[。！？!?]+$/g, '').trim();
  let seq: number | null = null;

  const extractors: Array<{
    regex: RegExp;
    parse: (match: RegExpMatchArray) => { nextText: string; num: number | null };
  }> = [
    {
      // 第2季 / 第二季 / 第2部分 / 第3期 / 第2部 / 第2弹 / 第2章
      regex:
        /^(.*?)[\s:：\-—–·‧・]*第\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(?:季|部分|部|期|弹|章)$/i,
      parse: (m) => ({ nextText: m[1], num: parseSeasonNumber(m[2]) }),
    },
    {
      // Season 2 / Part 2 / Cour 2
      regex:
        /^(.*?)[\s:：\-—–·‧・]*(?:season|part|cour)\s*([0-9]{1,2})$/i,
      parse: (m) => ({ nextText: m[1], num: parseSeasonNumber(m[2]) }),
    },
    {
      // 2nd Season / 3rd Season / 2nd Part
      regex:
        /^(.*?)[\s:：\-—–·‧・]*([0-9]{1,2})(?:st|nd|rd|th)\s*(?:season|part|cour)$/i,
      parse: (m) => ({ nextText: m[1], num: parseSeasonNumber(m[2]) }),
    },
    {
      // S2 / S3（需由空白/标点或中日韩字符分隔）
      regex: /^(.*?)(?:[\s:：\-—–·‧・]+|([\u4e00-\u9fff\u3040-\u30ff]))s([0-9]{1,2})$/i,
      parse: (m) => ({
        nextText: `${m[1]}${m[2] || ''}`,
        num: parseSeasonNumber(m[3]),
      }),
    },
    {
      // 空格分隔的罗马数字续作（II / III / IV / V）
      regex: /^(.*?)\s+(ii|iii|iv|v)$/i,
      parse: (m) => {
        const map: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5 };
        return { nextText: m[1], num: map[m[2].toLowerCase()] ?? null };
      },
    },
    {
      // 空格/标点分隔的尾部小序号（2~15，排除 2077/1984 等年份数字）
      regex: /^(.*?)[\s:：\-—–·‧・]+([2-9]|1[0-5])$/,
      parse: (m) => ({ nextText: m[1], num: Number(m[2]) }),
    },
    {
      // 紧跟中日韩字符后的尾部小序号（如「流浪地球2」「庆余年2」）
      regex: /^(.*[\u4e00-\u9fff\u3040-\u30ff])([2-9]|1[0-5])$/,
      parse: (m) => ({ nextText: m[1], num: Number(m[2]) }),
    },
  ];

  for (const { regex, parse } of extractors) {
    const match = text.match(regex);
    if (match) {
      const { nextText, num } = parse(match);
      const cleanedNext = nextText.replace(PUNCT_AND_SPACE_PATTERN, '');
      if (num !== null && cleanedNext.length >= 2) {
        seq = num;
        text = nextText.trim();
        break;
      }
    }
  }

  const base = text.replace(PUNCT_AND_SPACE_PATTERN, '');
  return { base, seq, isNonFeature };
}

function isSequenceCompatible(
  targetSeq: number | null,
  candidateSeq: number | null
): boolean {
  if (targetSeq === candidateSeq) return true;
  if (
    (targetSeq === null && candidateSeq === 1) ||
    (targetSeq === 1 && candidateSeq === null)
  ) {
    return true;
  }
  return false;
}

/**
 * 判断两个片名是否指向同一部作品（支持精确匹配与标点/季数规范化匹配）
 */
export function isEquivalentVideoTitle(
  candidateTitle: string,
  targetTitle: string
): boolean {
  const normCandidate = normalizeVideoTitle(candidateTitle);
  const normTarget = normalizeVideoTitle(targetTitle);
  if (!normCandidate || !normTarget) return false;
  if (normCandidate === normTarget) return true;

  const parsedCandidate = parseCanonicalTitle(candidateTitle);
  const parsedTarget = parseCanonicalTitle(targetTitle);
  if (!parsedTarget.isNonFeature && parsedCandidate.isNonFeature) {
    return false;
  }
  if (!parsedCandidate.base || !parsedTarget.base) return false;

  return (
    parsedCandidate.base === parsedTarget.base &&
    isSequenceCompatible(parsedTarget.seq, parsedCandidate.seq)
  );
}

function splitAliases(subTitle?: string): string[] {
  if (!subTitle) return [];
  return subTitle
    .split(/[/,|｜;；]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * 判断候选源（主片名或 vod_sub 别名）是否匹配目标片名（含可选原名/别名）
 */
export function doesSearchResultMatchTitle(
  result: Pick<SearchResult, 'title' | 'sub_title'>,
  targetTitle: string,
  altTitle?: string
): boolean {
  const targets = [targetTitle, altTitle]
    .map((t) => (t || '').trim())
    .filter(Boolean);
  if (targets.length === 0) return true;

  // 若目标不是解说/预告，但候选主片名明确是解说/预告，直接排除
  const targetWantsNonFeature = targets.some(
    (t) => parseCanonicalTitle(t).isNonFeature
  );
  if (
    !targetWantsNonFeature &&
    parseCanonicalTitle(result.title).isNonFeature
  ) {
    return false;
  }

  const candidateNames = [result.title, ...splitAliases(result.sub_title)];
  for (const candidateName of candidateNames) {
    for (const target of targets) {
      if (isEquivalentVideoTitle(candidateName, target)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 为播放页主搜索返回 0 结果时生成最多 2 个轻量降级搜索关键词（用于解决 Bangumi/豆瓣片名含标点、
 * 季/部分后缀或中英双语拼接导致 MacCMS 上游 `wd=` 查无结果的问题）。
 */
export function buildFallbackSearchQueries(
  title: string,
  altTitle?: string
): string[] {
  const primary = (title || '').trim();
  const primaryNorm = normalizeVideoTitle(primary);
  const seen = new Set<string>(primaryNorm ? [primaryNorm] : []);
  const fallbacks: string[] = [];

  const pushCandidate = (raw: string) => {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    const norm = normalizeVideoTitle(cleaned);
    if (!cleaned || cleaned.length < 2 || seen.has(norm)) return;
    seen.add(norm);
    fallbacks.push(cleaned);
  };

  if (primary) {
    // 1. 保留原片名中文标点（不转半角，避免 MacCMS SQL LIKE 因全角冒号失配），仅去除尾部标点与季/部分后缀
    const withoutTailPunct = primary.replace(/[。！？!?]+$/g, '').trim();
    const strippedSeason = withoutTailPunct
      .replace(
        /[\s:：\-—–·‧・]*(?:第\s*(?:[0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(?:季|部分|部|期|弹|章)|(?:season|part|cour)\s*[0-9]{1,2}|[0-9]{1,2}(?:st|nd|rd|th)\s*(?:season|part|cour))$/i,
        ''
      )
      .replace(/[\s:：\-—–·‧・]+(?:[2-9]|1[0-5])$/, '')
      .replace(/([\u4e00-\u9fff\u3040-\u30ff])(?:[2-9]|1[0-5])$/, '$1')
      .trim();
    if (strippedSeason.length >= 2) {
      pushCandidate(strippedSeason);
    }

    // 2. 清理中括号/破折号（如「战斗之魂[Re] 绝界之空」→「战斗之魂Re 绝界之空」、「PSYREN -决战游戏-」→「PSYREN 决战游戏」）
    const deBracketed = withoutTailPunct
      .replace(/[[\]【】()（）]/g, '')
      .replace(/[-—–]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (deBracketed.length >= 2) {
      pushCandidate(deBracketed);
    }

    // 3. 中英双语拼接名取中文主体（如「暗机 DARK MACHINE」→「暗机」、「欢迎光临游之家！from Yu-hachi」→「欢迎光临游之家」）
    const cjkPrefixMatch = withoutTailPunct.match(
      /^([\u4e00-\u9fff][\u4e00-\u9fff0-9：:·‧・]{1,30}?)[！!？?。\s]+(?:from\s+)?[A-Za-z][A-Za-z0-9\s\-:：'.,!]+$/i
    );
    if (cjkPrefixMatch?.[1] && cjkPrefixMatch[1].trim().length >= 2) {
      pushCandidate(cjkPrefixMatch[1].trim());
    }
  }

  // 4. 若提供原名/别名（如 Bangumi 原名），去季数后作为最后兜底查询
  if (altTitle) {
    const cleanAlt = altTitle
      .replace(/[。！？!?]+$/g, '')
      .replace(
        /[\s:：\-—–]*(?:第\s*(?:[0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(?:季|部分|部|期|クール)|(?:season|part|cour)\s*[0-9]{1,2})$/i,
        ''
      )
      .replace(/[\s:：\-—–]+(?:[2-9]|1[0-5])$/, '')
      .trim();
    if (cleanAlt.length >= 3) {
      pushCandidate(cleanAlt);
    }
  }

  return fallbacks.slice(0, 2);
}

/**
 * 判断候选结果中是否已存在目标片名的精确/等价匹配
 */
export function hasExactTitleMatch(
  results: Array<Pick<SearchResult, 'title' | 'sub_title'>>,
  exactTitle?: string
): boolean {
  const trimmedTarget = (exactTitle || '').trim();
  if (!trimmedTarget) return false;
  return results.some((item) => doesSearchResultMatchTitle(item, trimmedTarget));
}

function isYearMatch(
  resultYearRaw: string | undefined,
  targetYearRaw: string | undefined,
  allowTolerance: boolean
): boolean {
  const targetYear = (targetYearRaw || '').trim().toLowerCase();
  if (!targetYear || targetYear === 'unknown') return true;

  const resultYear = (resultYearRaw || '').trim().toLowerCase();
  // 若资源站未填写年份，不因缺字段误杀标题匹配的片源
  if (!resultYear || resultYear === 'unknown') return true;

  if (resultYear === targetYear) return true;

  if (
    allowTolerance &&
    /^\d{4}$/.test(targetYear) &&
    /^\d{4}$/.test(resultYear)
  ) {
    return Math.abs(Number(resultYear) - Number(targetYear)) <= 1;
  }

  return false;
}

/**
 * 过滤符合当前播放页条件的候选源（支持标点/季数等价匹配、vod_sub 别名匹配、年份与类型过滤），并按 source+id 去重
 */
export function filterMatchingPlaySources(
  results: SearchResult[],
  criteria: PlaySourceMatchCriteria
): SearchResult[] {
  const targetType = (criteria.searchType || '').trim().toLowerCase();
  const allowYearTolerance = Boolean(criteria.allowYearTolerance);
  const seen = new Set<string>();
  const matched: SearchResult[] = [];

  for (const result of results) {
    if (!result || !result.episodes || result.episodes.length === 0) {
      continue;
    }

    if (
      (criteria.title || criteria.altTitle) &&
      !doesSearchResultMatchTitle(result, criteria.title, criteria.altTitle)
    ) {
      continue;
    }

    if (!isYearMatch(result.year, criteria.year, allowYearTolerance)) {
      continue;
    }

    if (targetType === 'tv' && result.episodes.length <= 1) {
      continue;
    }
    if (targetType === 'movie' && result.episodes.length !== 1) {
      continue;
    }

    const key = `${result.source}-${result.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(result);
  }

  return matched;
}

/**
 * 将新到达的候选源增量合并到已有列表中（保持原顺序并按 source+id 去重）
 */
export function mergeUniqueSources(
  existing: SearchResult[],
  incoming: SearchResult[]
): SearchResult[] {
  if (incoming.length === 0) return existing;

  const seen = new Set(existing.map((item) => `${item.source}-${item.id}`));
  let changed = false;
  const merged = [...existing];

  for (const item of incoming) {
    const key = `${item.source}-${item.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
      changed = true;
    }
  }

  return changed ? merged : existing;
}

/**
 * 请求上游前按黄反配置裁剪与排序站点：
 * - 开启黄反过滤（disableYellowFilter=false）：直接跳过 🔞 / 黄色名称站点，避免无效网络请求
 * - 关闭黄反过滤（disableYellowFilter=true）：保留全部站点，但稳定地将常规站点排在前面，
 *   保证正常影片搜索优先占满首波并发槽
 */
export function selectSearchSites<T extends { name: string }>(
  sites: T[],
  disableYellowFilter: boolean
): T[] {
  if (!disableYellowFilter) {
    return sites.filter((site) => !isYellowSource(site.name));
  }

  const regular: T[] = [];
  const yellow: T[] = [];
  for (const site of sites) {
    if (isYellowSource(site.name)) {
      yellow.push(site);
    } else {
      regular.push(site);
    }
  }
  return [...regular, ...yellow];
}

/**
 * 解析可选的分片查询参数（shard / shards），用于将采集源拆分为多个独立 Worker 并发执行
 */
export function parseShardParams(searchParams: URLSearchParams): {
  shardIndex: number;
  totalShards: number;
} {
  const rawTotal = Number(searchParams.get('shards'));
  const rawIndex = Number(searchParams.get('shard'));

  if (
    !Number.isInteger(rawTotal) ||
    rawTotal <= 1 ||
    !Number.isInteger(rawIndex) ||
    rawIndex < 0
  ) {
    return { shardIndex: 0, totalShards: 1 };
  }

  const totalShards = Math.min(4, rawTotal);
  if (rawIndex >= totalShards) {
    return { shardIndex: 0, totalShards: 1 };
  }

  return { shardIndex: rawIndex, totalShards };
}

/**
 * 轮询交错分片（Round-Robin）：
 * 配合按健康度降序排列的站点列表，可确保每个分片在第 1 波并发槽中均拿到高优先级快源。
 */
export function selectShardSites<T>(
  sites: T[],
  shardIndex: number,
  totalShards: number
): T[] {
  if (totalShards <= 1 || shardIndex < 0 || shardIndex >= totalShards) {
    return sites;
  }
  return sites.filter((_site, idx) => idx % totalShards === shardIndex);
}

/**
 * 检测带有 `?url=https://...` 代理前缀的基址并决定参数分隔符（? 或 &）
 */
export function getApiQuerySeparator(baseApi: string): '?' | '&' {
  const proxyMatch = baseApi.match(/[?&]url=(https?:\/\/.*)$/i);
  if (proxyMatch) {
    const innerTargetUrl = proxyMatch[1];
    return innerTargetUrl.includes('?') ? '&' : '?';
  }
  return baseApi.includes('?') ? '&' : '?';
}

/**
 * 创建与父级 AbortSignal 和超时时间联动的 AbortController，
 * 确保超时或客户端断开时真实中止底层 fetch，并能区分超时与外部取消。
 */
export function createLinkedAbortController(
  parentSignal?: AbortSignal,
  timeoutMs?: number
): LinkedAbortController {
  const controller = new AbortController();
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const onParentAbort = () => {
    controller.abort();
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  if (
    timeoutMs !== undefined &&
    timeoutMs > 0 &&
    !controller.signal.aborted
  ) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup,
  };
}
