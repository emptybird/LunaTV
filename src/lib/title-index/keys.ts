/**
 * 片名 → 拼音检索键。依赖 pinyin-pro（字典约 300KB），
 * 只由 store.ts 动态引入，避免拖慢其他接口的冷启动。
 */

import { customPinyin, pinyin } from 'pinyin-pro';

import { TITLE_INDEX_LIMITS } from './normalize';

export const TITLE_KEY_KIND = {
  INITIALS: 0,
  FULL_PINYIN: 1,
} as const;

export type TitleKeyKind = (typeof TITLE_KEY_KIND)[keyof typeof TITLE_KEY_KIND];

export interface TitleKey {
  key: string;
  kind: TitleKeyKind;
}

export interface TitleKeys {
  /** pinyin-pro 按词判断出的主首字母 */
  initials: string;
  /** 按词判断出的全拼，无声调，ü 写作 v */
  fullPinyin: string;
  /** 全部检索键：主首字母在最前，然后是备选首字母和全拼 */
  keys: TitleKey[];
}

/**
 * 片名里常见、几个读音首字母不同的多音字。
 * pinyin-pro 判断错时，用户按另一个读音输入也能搜到。
 * 只收两个读音都常用的字，生僻读音（如 区 ou、广 an）不收，免得结果里混进无关片名。
 */
const POLYPHONE_FIRST_LETTERS: Readonly<Record<string, readonly string[]>> = {
  长: ['c', 'z'],
  行: ['x', 'h'],
  重: ['z', 'c'],
  传: ['c', 'z'],
  朝: ['c', 'z'],
  乐: ['l', 'y'],
  藏: ['c', 'z'],
  曾: ['c', 'z'],
  单: ['d', 's', 'c'],
  奇: ['q', 'j'],
  会: ['h', 'k'],
  便: ['b', 'p'],
  校: ['x', 'j'],
  参: ['c', 's'],
  解: ['j', 'x'],
  降: ['j', 'x'],
  系: ['x', 'j'],
  省: ['s', 'x'],
  宿: ['s', 'x'],
  调: ['t', 'd'],
  弹: ['t', 'd'],
  仇: ['c', 'q'],
  卡: ['k', 'q'],
  率: ['l', 's'],
};

/**
 * pinyin-pro 按词也读错、而且片名里常见的词，直接指定读音。
 * 例如「甄嬛」会被读成 zhen qiong，用户按 zhc 搜「甄嬛传」就搜不到。
 */
const CUSTOM_WORD_PINYIN: Readonly<Record<string, string>> = {
  甄嬛: 'zhēn huán',
};

// 全局词典只在本模块里用到，本模块又只在写索引时才动态加载
customPinyin(CUSTOM_WORD_PINYIN);

interface Segment {
  char: string;
  isZh: boolean;
  initial: string;
  full: string;
}

const ASCII_KEY_CHAR = /^[a-z0-9]$/;

/** 把片名拆成逐字的拼音片段；非汉字只保留字母和数字 */
function toSegments(title: string): Segment[] {
  const items = pinyin(title, { type: 'all', toneType: 'none', v: true });
  const segments: Segment[] = [];

  for (const item of items) {
    if (item.isZh) {
      const full = (item.pinyin || '').toLowerCase();
      const initial = (item.first || full.charAt(0)).toLowerCase();
      if (ASCII_KEY_CHAR.test(initial)) {
        segments.push({ char: item.origin, isZh: true, initial, full });
      }
      continue;
    }
    const ascii = item.origin.normalize('NFKC').toLowerCase();
    if (ASCII_KEY_CHAR.test(ascii)) {
      segments.push({
        char: item.origin,
        isZh: false,
        initial: ascii,
        full: ascii,
      });
    }
  }
  return segments;
}

/** 单字的默认读音首字母（不看上下文） */
function standaloneInitial(segment: Segment): string {
  if (!segment.isZh) return segment.initial;
  const first = pinyin(segment.char, {
    pattern: 'first',
    toneType: 'none',
    v: true,
  }).toLowerCase();
  return ASCII_KEY_CHAR.test(first) ? first : segment.initial;
}

function replaceAt(
  letters: readonly string[],
  index: number,
  letter: string
): string {
  return letters.map((value, i) => (i === index ? letter : value)).join('');
}

/**
 * 生成首字母的几套写法：
 * 1. 主首字母（按词判断）
 * 2. 逐字默认读音（按词判断改了读音时才会不同）
 * 3. 多音字表里的字逐个换成另一个读音
 */
function buildInitialVariants(segments: readonly Segment[]): string[] {
  const letters = segments.map((segment) => segment.initial);
  const variants = new Set<string>([letters.join('')]);
  variants.add(segments.map(standaloneInitial).join(''));

  segments.forEach((segment, index) => {
    const alternatives = POLYPHONE_FIRST_LETTERS[segment.char];
    if (!alternatives) return;
    alternatives
      .filter((letter) => letter !== segment.initial)
      .forEach((letter) => variants.add(replaceAt(letters, index, letter)));
  });

  return Array.from(variants).slice(0, TITLE_INDEX_LIMITS.MAX_INITIAL_VARIANTS);
}

function truncateKey(key: string): string {
  return key.slice(0, TITLE_INDEX_LIMITS.MAX_KEY_LENGTH);
}

/**
 * 计算片名的拼音检索键。片名里没有可检索的字（全是符号、日文假名等）时返回 null。
 */
export function buildTitleKeys(title: string): TitleKeys | null {
  const segments = toSegments(title);
  if (segments.length === 0) return null;

  const initialVariants = buildInitialVariants(segments).map(truncateKey);
  const fullPinyin = truncateKey(
    segments.map((segment) => segment.full).join('')
  );

  const keys: TitleKey[] = initialVariants.map((key) => ({
    key,
    kind: TITLE_KEY_KIND.INITIALS,
  }));
  if (!initialVariants.includes(fullPinyin)) {
    keys.push({ key: fullPinyin, kind: TITLE_KEY_KIND.FULL_PINYIN });
  }

  return {
    initials: initialVariants[0],
    fullPinyin,
    keys,
  };
}
