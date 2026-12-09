#!/usr/bin/env node
/* eslint-disable no-console */
// 生成拼音搜索的内置片名种子：src/lib/title-index/seed-titles.json（约 1 万个片名）
//
// 热榜只覆盖近期的片子，「西游记」「还珠格格」这类老片不在榜上就进不了索引。
// 这里按地区、年代、形式翻豆瓣的选片接口（按热度排序，每个组合最多 500 部），
// 留下评分人数够多的片名，按评分人数分档给一个热度下限。
//
// 用法：node scripts/build-title-seed.mjs（豆瓣每页要几秒，全部跑完约半小时）
// 需要 Node 23.6 以上（直接引入 normalize.ts 复用片名清洗规则）。
// 重新生成后 version 会变，部署后下一次 cron 会自动导入新种子。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeTitle } from '../src/lib/title-index/normalize.ts';

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const outputPath = path.join(
  projectRoot,
  'src/lib/title-index/seed-titles.json'
);

const PAGE_SIZE = 100;
/** 豆瓣选片接口每个筛选组合最多翻到 500 部 */
const MAX_PER_COMBO = 500;
const REQUEST_DELAY_MS = 400;
const MAX_RETRIES = 3;

/** 评分人数低于这个数的片子不进种子 */
const MIN_RATING_COUNT = 5000;

/** 评分人数到热度的分档，都低于热榜的 10，保证当下的热门排在前面 */
const HEAT_TIERS = [
  [1_000_000, 9],
  [300_000, 8],
  [100_000, 7],
  [30_000, 6],
  [10_000, 5],
  [MIN_RATING_COUNT, 4],
];

/**
 * 豆瓣片名和大家口头叫法不一样的，补一个常用名，热度跟原片名一样。
 * 例如「后宫·甄嬛传」，用户按 zhz 找，采集站也多叫「甄嬛传」。
 */
const ALIASES = {
  '后宫·甄嬛传': ['甄嬛传'],
};

const ERAS = ['2020年代', '2010年代', '2000年代', '90年代', '80年代'];

/** [kind, tags]，tags 用豆瓣选片页上的中文标签 */
const COMBOS = [
  // 电影：按地区，再按年代补华语老片
  ...[
    '华语',
    '中国大陆',
    '中国香港',
    '中国台湾',
    '美国',
    '日本',
    '韩国',
    '英国',
    '法国',
    '印度',
    '泰国',
  ].map((region) => ['movie', region]),
  ...[...ERAS, '70年代'].map((era) => ['movie', `华语,${era}`]),
  ...['2010年代', '2000年代', '90年代', '80年代'].map((era) => [
    'movie',
    `美国,${era}`,
  ]),
  ['movie', '动画'],
  ['movie', '日本,动画'],
  ['movie', '喜剧'],
  ['movie', '动作'],
  ['movie', '爱情'],
  ['movie', '科幻'],
  ['movie', '悬疑'],
  ['movie', '恐怖'],
  // 剧集：按地区，再按年代补国产、港剧老剧
  ...[
    '中国大陆',
    '中国香港',
    '中国台湾',
    '美国',
    '日本',
    '韩国',
    '英国',
    '泰国',
  ].map((region) => ['tv', region]),
  ...ERAS.map((era) => ['tv', `中国大陆,${era}`]),
  ...['2000年代', '90年代', '80年代'].map((era) => ['tv', `中国香港,${era}`]),
  // 动画、综艺、纪录片
  ['tv', '动画'],
  ['tv', '日本,动画'],
  ['tv', '中国大陆,动画'],
  ['tv', '美国,动画'],
  ['tv', '日本,动画,2000年代'],
  ['tv', '日本,动画,90年代'],
  ['tv', '综艺'],
  ['tv', '中国大陆,综艺'],
  ['tv', '韩国,综艺'],
  ['tv', '纪录片'],
];

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  Referer: 'https://movie.douban.com/',
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://movie.douban.com',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildUrl(kind, tags, start) {
  const params = new URLSearchParams({
    refresh: '0',
    start: String(start),
    count: String(PAGE_SIZE),
    selected_categories: '{}',
    uncollect: 'false',
    score_range: '0,10',
    tags,
    sort: 'T',
  });
  return `https://m.douban.com/rexxar/api/v2/${kind}/recommend?${params}`;
}

async function fetchPage(kind, tags, start) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(buildUrl(kind, tags, start), {
        headers: HEADERS,
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      return Array.isArray(data.items) ? data.items : [];
    } catch (error) {
      if (attempt === MAX_RETRIES) throw error;
      await sleep(REQUEST_DELAY_MS * 5 * attempt);
    }
  }
  return [];
}

function heatFor(ratingCount) {
  const tier = HEAT_TIERS.find(([min]) => ratingCount >= min);
  return tier ? tier[1] : 0;
}

async function collectCombo(kind, tags) {
  const items = [];
  for (let start = 0; start < MAX_PER_COMBO; start += PAGE_SIZE) {
    const page = await fetchPage(kind, tags, start);
    items.push(...page);
    await sleep(REQUEST_DELAY_MS);
    if (page.length < PAGE_SIZE) break;
  }
  return items;
}

/** 给 ALIASES 里的片名补上常用名，已经抓到的常用名不覆盖 */
function withAliases(ratingByTitle) {
  const aliasEntries = Object.entries(ALIASES).flatMap(([source, aliases]) => {
    const ratingCount = ratingByTitle.get(source);
    if (!ratingCount) return [];
    return aliases
      .filter((alias) => !ratingByTitle.has(alias))
      .map((alias) => [alias, ratingCount]);
  });
  return new Map([...ratingByTitle, ...aliasEntries]);
}

async function main() {
  /** 清洗后的片名 → 最大评分人数 */
  const ratingByTitle = new Map();
  let fetched = 0;

  for (const [kind, tags] of COMBOS) {
    const items = await collectCombo(kind, tags);
    fetched += items.length;
    let kept = 0;
    for (const item of items) {
      if (item.type !== 'movie' && item.type !== 'tv') continue;
      const ratingCount = Number(item.rating?.count) || 0;
      if (ratingCount < MIN_RATING_COUNT) continue;
      const title = normalizeTitle(item.title);
      if (!title) continue;
      kept += 1;
      ratingByTitle.set(
        title,
        Math.max(ratingByTitle.get(title) ?? 0, ratingCount)
      );
    }
    console.log(`${kind} [${tags}]: ${items.length} 部，留下 ${kept} 部`);
  }

  const titles = [...withAliases(ratingByTitle).entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .map(([title, ratingCount]) => [title, heatFor(ratingCount)]);

  // 版本带上片名数，手工增删条目后也要改这里，cron 才会重新导入
  const today = new Date().toISOString().slice(0, 10);
  const seed = {
    version: `${today}-${titles.length}`,
    source: 'douban recommend, sort=T',
    minRatingCount: MIN_RATING_COUNT,
    titles,
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(seed)}\n`);

  const byHeat = titles.reduce((acc, [, heat]) => {
    acc[heat] = (acc[heat] ?? 0) + 1;
    return acc;
  }, {});
  console.log(
    `共抓取 ${fetched} 条，去重后 ${titles.length} 个片名，按热度分布:`,
    byHeat
  );
  console.log(`已写入 ${path.relative(projectRoot, outputPath)}`);
}

main().catch((error) => {
  console.error('生成种子失败:', error);
  process.exit(1);
});
