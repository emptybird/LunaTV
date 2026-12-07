import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { browseFromApi, getSourceCategoriesFromApi } from '@/lib/downstream';
import { applyYellowFilterToBrowseResult } from '@/lib/source-browse';
import { isYellowSource } from '@/lib/yellow';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || (storageType !== 'localstorage' && !authInfo.username)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const sourceKey = searchParams.get('source')?.trim();
  const rawTypeId = searchParams.get('t')?.trim();
  const typeId =
    rawTypeId && rawTypeId !== 'all' ? rawTypeId.slice(0, 64) : undefined;
  const rawPage = Number(searchParams.get('pg') || '1');
  const page =
    Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const includeCategories =
    searchParams.get('includeCategories') === '1' ||
    searchParams.get('includeCategories') === 'true';

  if (!sourceKey) {
    return NextResponse.json({ error: '缺少必要参数: source' }, { status: 400 });
  }

  try {
    const [config, apiSites] = await Promise.all([
      getConfig(),
      getAvailableApiSites(authInfo.username),
    ]);

    const apiSite = apiSites.find((site) => site.key === sourceKey);
    if (!apiSite) {
      return NextResponse.json(
        { error: '未找到对应的视频源或无访问权限' },
        { status: 404 }
      );
    }

    const disableYellowFilter = Boolean(config.SiteConfig.DisableYellowFilter);
    const sourceSummary = { key: apiSite.key, name: apiSite.name };

    // 过滤开关开启且源本身命中敏感规则时，不发起上游请求，直接返回空结果
    if (!disableYellowFilter && isYellowSource(apiSite.name)) {
      const blockedPayload = applyYellowFilterToBrowseResult({
        source: sourceSummary,
        rawCategories: includeCategories ? [] : undefined,
        rawItems: [],
        typeId,
        page,
        pageCount: 0,
        total: 0,
        disableYellowFilter,
      });

      return NextResponse.json(blockedPayload, {
        headers: {
          'Cache-Control': 'private, no-store',
        },
      });
    }

    const [categoriesFromListApi, browseResult] = includeCategories
      ? await Promise.all([
          getSourceCategoriesFromApi(apiSite),
          browseFromApi(apiSite, { typeId, page }),
        ])
      : [undefined, await browseFromApi(apiSite, { typeId, page })];

    const rawCategories = includeCategories
      ? categoriesFromListApi && categoriesFromListApi.length > 0
        ? categoriesFromListApi
        : browseResult.categories
      : undefined;

    const payload = applyYellowFilterToBrowseResult({
      source: sourceSummary,
      rawCategories,
      rawItems: browseResult.items,
      typeId,
      page: browseResult.page,
      pageCount: browseResult.pageCount,
      total: browseResult.total,
      disableYellowFilter,
    });

    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : '获取源片库数据失败',
      },
      { status: 502 }
    );
  }
}
