/**
 * 片名索引的纯函数部分：片名清洗、查询词规整。
 * 不依赖 pinyin-pro 和 Workers 运行时，搜索接口可以放心静态引入。
 */

export const TITLE_INDEX_LIMITS = {
  /** 清洗后超过这个长度的片名不入库，多半是采集站的杂项标题 */
  MAX_TITLE_LENGTH: 40,
  /** 检索键截断长度，保证比查询词上限长 */
  MAX_KEY_LENGTH: 64,
  /** 查询词上限 */
  MAX_QUERY_LENGTH: 32,
  /** 每个片名最多存几套首字母（含主首字母） */
  MAX_INITIAL_VARIANTS: 4,
  /** 查询词达到这个长度才做包含匹配，单个字母只做前缀匹配 */
  MIN_CONTAINS_QUERY_LENGTH: 2,
  /** 接口默认和最大返回条数 */
  DEFAULT_RESULT_LIMIT: 20,
  MAX_RESULT_LIMIT: 50,
} as const;

/** 成对的括号注释，如 [国语]、【高清】、(1986)、（完结） */
const BRACKET_PATTERN = /\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）/g;

/** 片名末尾常见的版本、画质、语言标记 */
const TRAILING_ZH_TAG_PATTERN =
  /[\s·_-]*(国语|粤语|国粤双语|中字|中英双字|高清|超清|蓝光|抢先版|未删减版?|完整版)$/;
/** 英文标记前面必须是分隔符或汉字，避免把 BTS 剥成 B */
const TRAILING_LATIN_TAG_PATTERN =
  /(?:[\s·_-]+|([\u4e00-\u9fff]))(HD|BD|TC|TS|1080P|4K|DVD版?)$/i;

/**
 * 季数、部数后缀，如「庆余年 第二季」「还珠格格第二部」。
 * 豆瓣习惯在季数前加空格，采集站搜索按子串匹配，带空格的片名搜不到；
 * 剥成剧名后一条联想能搜出所有季。
 */
const TRAILING_SEASON_PATTERN =
  /[\s·_-]*第[0-9一二三四五六七八九十百零]+[季部]$/;

// JS 的 \s 已包含全角空格 U+3000
const WHITESPACE_PATTERN = /\s+/g;

/**
 * 清洗规则的版本。改了 normalizeTitle 的行为就加一，
 * cron 会据此把库里的旧片名按新规则重新整理一遍。
 */
export const TITLE_NORMALIZE_VERSION = 2;

/**
 * 清洗片名：去掉括号注释和末尾的版本标记，合并空白。
 * 返回 null 表示不适合入库。
 */
export function normalizeTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;

  const withoutBrackets = raw.replace(BRACKET_PATTERN, ' ');
  const collapsed = withoutBrackets.replace(WHITESPACE_PATTERN, ' ').trim();
  const stripped = stripTrailingTags(collapsed);

  if (!stripped || stripped.length > TITLE_INDEX_LIMITS.MAX_TITLE_LENGTH) {
    return null;
  }
  return stripped;
}

function stripTrailingTags(title: string): string {
  let current = title;
  // 最多剥三层，例如「长津湖 国语 HD」「庆余年 第二季 国语」
  for (let i = 0; i < 3; i += 1) {
    const next = stripSeason(
      current
        .replace(TRAILING_ZH_TAG_PATTERN, '')
        .replace(TRAILING_LATIN_TAG_PATTERN, '$1')
        .trim()
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

/** 片名只剩季数时（极少见）保留原样，免得剥成空串 */
function stripSeason(title: string): string {
  const stripped = title.replace(TRAILING_SEASON_PATTERN, '').trim();
  return stripped || title;
}

/**
 * 规整拼音查询词：全角转半角、转小写、只留字母和数字。
 * 返回 null 表示查询词为空或过长。
 */
export function normalizePinyinQuery(
  raw: string | null | undefined
): string | null {
  if (!raw) return null;
  const query = raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (!query || query.length > TITLE_INDEX_LIMITS.MAX_QUERY_LENGTH) {
    return null;
  }
  return query;
}

/** 解析 limit 参数，非法值回落到默认值 */
export function parseResultLimit(raw: string | null | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return TITLE_INDEX_LIMITS.DEFAULT_RESULT_LIMIT;
  }
  return Math.min(parsed, TITLE_INDEX_LIMITS.MAX_RESULT_LIMIT);
}
