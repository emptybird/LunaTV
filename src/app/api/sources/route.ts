import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { filterSourcesByYellow } from '@/lib/source-browse';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || (storageType !== 'localstorage' && !authInfo.username)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [config, apiSites] = await Promise.all([
      getConfig(),
      getAvailableApiSites(authInfo.username),
    ]);

    const disableYellowFilter = Boolean(config.SiteConfig.DisableYellowFilter);
    const payload = filterSourcesByYellow(apiSites, disableYellowFilter);

    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: '获取片源列表失败',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}
