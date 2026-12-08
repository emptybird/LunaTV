import type { SearchResult } from '@/lib/types';

export interface SourceVideoInfo {
  quality: string;
  loadSpeed: string;
  pingTime: number;
  hasError?: boolean;
}

/**
 * 解析测速速度字符串为统一单位 KB/s（无法解析时返回 0）
 */
export function parseSpeedKBps(loadSpeed?: string): number {
  if (!loadSpeed || loadSpeed === '未知' || loadSpeed === '测量中...') {
    return 0;
  }
  const match = loadSpeed.trim().match(/^([\d.]+)\s*(KB\/s|MB\/s)$/i);
  if (!match) return 0;

  const value = parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) return 0;

  const unit = match[2].toUpperCase();
  return unit === 'MB/S' ? value * 1024 : value;
}

/**
 * 将分辨率标签映射为可比较的等级分（0 ~ 100）
 */
export function getQualityRank(quality?: string): number {
  switch (quality) {
    case '4K':
      return 100;
    case '2K':
      return 85;
    case '1080p':
      return 75;
    case '720p':
      return 60;
    case '480p':
      return 40;
    case 'SD':
      return 20;
    default:
      return 0;
  }
}

/**
 * 判断某候选源是否达到“高质量且够快”的早退定标门槛，
 * 用于 preferBestSource 避免等待慢/坏源超时。
 */
export function isFastHighQualityResult(info: SourceVideoInfo): boolean {
  if (info.hasError) return false;
  const qualityRank = getQualityRank(info.quality);
  const speedKBps = parseSpeedKBps(info.loadSpeed);
  if (qualityRank < 75) return false; // 至少 1080p
  if (speedKBps >= 1536) return true; // >= 1.5 MB/s
  return speedKBps >= 800 && info.pingTime > 0 && info.pingTime <= 600;
}

/**
 * 计算播放源综合评分（供 preferBestSource 与换源列表排序共用）：
 * - 分辨率权重 40%
 * - 下载速度权重 45%
 * - 网络延迟权重 15%
 */
export function calculateSourceCompositeScore(
  info: SourceVideoInfo,
  maxSpeedKBps: number,
  minPing: number,
  maxPing: number
): number {
  const qualityScore = getQualityRank(info.quality);

  const speedKBps = parseSpeedKBps(info.loadSpeed);
  const speedScore =
    speedKBps > 0
      ? Math.min(100, Math.max(0, (speedKBps / Math.max(maxSpeedKBps, 1)) * 100))
      : 30;

  const pingScore = (() => {
    const ping = info.pingTime;
    if (ping <= 0) return 0;
    if (maxPing === minPing) return 100;
    const ratio = (maxPing - ping) / (maxPing - minPing);
    return Math.min(100, Math.max(0, ratio * 100));
  })();

  const score = qualityScore * 0.4 + speedScore * 0.45 + pingScore * 0.15;
  return Math.round(score * 100) / 100;
}

/**
 * 对换源列表进行智能排序：
 * 0. 当前正在播放的源固定置顶（避免列表动态重排时当前源跳走）；
 * 1. 有效源（有可用剧集且测速成功）：按综合评分（速度 + 分辨率 + 延迟）降序，
 *    同分按速度降序 -> 分辨率降序 -> 延迟升序 -> 原始顺序稳定排序；
 * 2. 待测速 / 测速中源（有可用剧集但尚无测速结果）：保持到达顺序；
 * 3. 无效 / 测速失败源（hasError=true 或无可用剧集）：统一沉底。
 */
export function sortAvailableSourcesForDisplay(
  sources: SearchResult[],
  videoInfoMap: Map<string, SourceVideoInfo>,
  currentSource?: string,
  currentId?: string
): SearchResult[] {
  if (sources.length <= 1) {
    return [...sources];
  }

  // 先统计所有有效源的速度最大值与延迟范围，作为归一化基准
  let maxSpeedKBps = 0;
  let minPing = Infinity;
  let maxPing = 0;

  for (const source of sources) {
    if (!source.episodes || source.episodes.length === 0) continue;
    const info = videoInfoMap.get(`${source.source}-${source.id}`);
    if (!info || info.hasError) continue;

    const speed = parseSpeedKBps(info.loadSpeed);
    if (speed > maxSpeedKBps) maxSpeedKBps = speed;
    if (info.pingTime > 0) {
      if (info.pingTime < minPing) minPing = info.pingTime;
      if (info.pingTime > maxPing) maxPing = info.pingTime;
    }
  }

  const effectiveMaxSpeed = maxSpeedKBps > 0 ? maxSpeedKBps : 1024;
  const effectiveMinPing = Number.isFinite(minPing) ? minPing : 50;
  const effectiveMaxPing = maxPing > 0 ? maxPing : 1000;

  const currentSourceStr = currentSource?.toString();
  const currentIdStr = currentId?.toString();

  const decorated = sources.map((source, originalIndex) => {
    const isCurrent =
      Boolean(currentSourceStr && currentIdStr) &&
      source.source?.toString() === currentSourceStr &&
      source.id?.toString() === currentIdStr;

    const hasEpisodes = Boolean(source.episodes && source.episodes.length > 0);
    const info = videoInfoMap.get(`${source.source}-${source.id}`);

    // 0: 当前源, 1: 有效源, 2: 待测速源, 3: 无效/失败源
    let tier = 2;
    if (isCurrent) {
      tier = 0;
    } else if (!hasEpisodes || info?.hasError) {
      tier = 3;
    } else if (info && !info.hasError) {
      tier = 1;
    }

    const speedKBps = info && !info.hasError ? parseSpeedKBps(info.loadSpeed) : 0;
    const qualityRank = info && !info.hasError ? getQualityRank(info.quality) : 0;
    const pingTime =
      info && !info.hasError && info.pingTime > 0 ? info.pingTime : Infinity;
    const score =
      tier === 1 && info
        ? calculateSourceCompositeScore(
            info,
            effectiveMaxSpeed,
            effectiveMinPing,
            effectiveMaxPing
          )
        : -1;

    return {
      source,
      originalIndex,
      tier,
      score,
      speedKBps,
      qualityRank,
      pingTime,
    };
  });

  decorated.sort((a, b) => {
    if (a.tier !== b.tier) {
      return a.tier - b.tier;
    }
    if (a.tier === 1) {
      if (a.score !== b.score) return b.score - a.score;
      if (a.speedKBps !== b.speedKBps) return b.speedKBps - a.speedKBps;
      if (a.qualityRank !== b.qualityRank) return b.qualityRank - a.qualityRank;
      if (a.pingTime !== b.pingTime) return a.pingTime - b.pingTime;
    }
    return a.originalIndex - b.originalIndex;
  });

  return decorated.map((item) => item.source);
}
