/**
 * Probe-to-Play 轻量内存缓存：
 * 测速阶段（getVideoResolutionFromM3u8）拉取的原始 m3u8 播放列表与首个视频分片字节
 * 会短时暂存于此；正式起播（Artplayer + CustomHlsJsLoader）优先从这里 0ms 命中，
 * 避免“测速刚下完就销毁、起播再从零重拉”造成的首帧二次网络延迟。
 */

interface CachedManifestEntry {
  url: string;
  data: string;
  expiresAt: number;
}

interface CachedSegmentEntry {
  url: string;
  data: ArrayBuffer;
  expiresAt: number;
}

const MANIFEST_TTL_MS = 60 * 1000;
const MAX_MANIFEST_ENTRIES = 32;

const SEGMENT_TTL_MS = 45 * 1000;
const MAX_SEGMENT_ENTRIES = 4;
const MAX_SEGMENT_BYTES = 5 * 1024 * 1024; // 单分片上限 5MB，严格控制内存占用

const MANIFEST_CACHE = new Map<string, CachedManifestEntry>();
const SEGMENT_CACHE = new Map<string, CachedSegmentEntry>();

function pruneMap<T extends { expiresAt: number }>(
  map: Map<string, T>,
  maxEntries: number,
  now: number
): void {
  map.forEach((entry, key) => {
    if (entry.expiresAt <= now) {
      map.delete(key);
    }
  });

  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function cacheProbedManifest(
  requestUrl: string,
  finalUrl: string,
  content: string,
  now = Date.now()
): void {
  if (!requestUrl || !content) return;
  // 仅缓存合法的 M3U8 播放列表，防止 200 状态码的 HTML 错误页/拦截页污染缓存
  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  if (!trimmed.startsWith('#EXTM3U')) return;
  pruneMap(MANIFEST_CACHE, MAX_MANIFEST_ENTRIES - 1, now);
  MANIFEST_CACHE.set(requestUrl, {
    url: finalUrl || requestUrl,
    data: content,
    expiresAt: now + MANIFEST_TTL_MS,
  });
}

export function getProbedManifest(
  requestUrl: string,
  now = Date.now()
): { url: string; data: string } | null {
  const entry = MANIFEST_CACHE.get(requestUrl);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    MANIFEST_CACHE.delete(requestUrl);
    return null;
  }
  return { url: entry.url, data: entry.data };
}

/**
 * 缓存探测阶段下载的首个 TS/fMP4 分片（深拷贝一份 ArrayBuffer，防止 WebWorker transfer 分离原缓冲区）
 */
export function cacheProbedSegment(
  requestUrl: string,
  finalUrl: string,
  buffer: ArrayBuffer,
  now = Date.now()
): void {
  if (
    !requestUrl ||
    !buffer ||
    buffer.byteLength <= 0 ||
    buffer.byteLength > MAX_SEGMENT_BYTES
  ) {
    return;
  }
  pruneMap(SEGMENT_CACHE, MAX_SEGMENT_ENTRIES - 1, now);
  SEGMENT_CACHE.set(requestUrl, {
    url: finalUrl || requestUrl,
    data: buffer.slice(0),
    expiresAt: now + SEGMENT_TTL_MS,
  });
}

/**
 * 一次性消费缓存的首个视频分片并立刻释放内存
 */
export function consumeProbedSegment(
  requestUrl: string,
  now = Date.now()
): { url: string; data: ArrayBuffer } | null {
  const entry = SEGMENT_CACHE.get(requestUrl);
  if (!entry) return null;
  SEGMENT_CACHE.delete(requestUrl);
  if (entry.expiresAt <= now || entry.data.byteLength === 0) {
    return null;
  }
  return { url: entry.url, data: entry.data };
}

export function clearHlsProbeCacheForTests(): void {
  MANIFEST_CACHE.clear();
  SEGMENT_CACHE.clear();
}
