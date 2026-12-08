/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import {
  normalizePinyinQuery,
  parseResultLimit,
  TITLE_INDEX_LIMITS,
} from '@/lib/title-index/normalize';
import { getTitleIndexDb } from '@/lib/title-index/runtime';
import { searchTitlesByPinyin } from '@/lib/title-index/store';

export const runtime = 'nodejs';

/**
 * 拼音首字母搜片名，供 TV 端首字母键盘使用。
 *
 * GET /api/search/pinyin?q=xyj&limit=20
 * - q：首字母或全拼，只认字母和数字（大小写、空格、符号会被忽略），1-32 个字符
 * - limit：返回条数，默认 20，最多 50
 *
 * 返回 { q, results: [{ title, initials, heat, match }] }。
 * match 为 exact（某套首字母或全拼与 q 完全一致）、prefix（以 q 开头）或 contains（首字母里包含 q）；
 * 先按 match 分档，同档按 heat 从高到低。
 */
export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = normalizePinyinQuery(searchParams.get('q'));
  if (!query) {
    return NextResponse.json(
      {
        error: `q 需要包含字母或数字，最长 ${TITLE_INDEX_LIMITS.MAX_QUERY_LENGTH} 个字符`,
      },
      { status: 400 }
    );
  }
  const limit = parseResultLimit(searchParams.get('limit'));

  const db = getTitleIndexDb();
  if (!db) {
    return NextResponse.json({ error: '片名索引不可用' }, { status: 503 });
  }

  try {
    const results = await searchTitlesByPinyin(db, query, limit);
    return NextResponse.json(
      { q: query, results },
      {
        headers: {
          // 词典变化慢，客户端短时间缓存即可；按用户鉴权，不走共享缓存
          'Cache-Control': 'private, max-age=30',
        },
      }
    );
  } catch (error) {
    console.error('[title-index] 拼音搜索失败:', error);
    return NextResponse.json({ error: '拼音搜索失败' }, { status: 500 });
  }
}
