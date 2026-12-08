/* eslint-disable no-console */

import { isYellowSource } from '@/lib/yellow';

export interface SourceHealthMetrics {
  /** 指数滑动平均响应耗时（ms） */
  ewmaLatencyMs: number;
  /** 累计成功次数 */
  successCount: number;
  /** 累计失败/超时次数 */
  failCount: number;
  /** 连续失败次数（成功后立即清零） */
  consecutiveFailures: number;
  /** 熔断冷却截止时间戳（ms，0 表示未熔断） */
  cooldownUntil: number;
  /** 最后更新时间（ms） */
  lastUpdatedAt: number;
}

export type SourceFailureReason = 'timeout' | 'http_error' | 'network_error';

export const SOURCE_HEALTH_DEFAULTS = {
  /** EWMA 平滑系数：偏重近期响应速度 */
  EWMA_ALPHA: 0.35,
  /** 触发熔断所需的连续失败次数 */
  CIRCUIT_BREAKER_THRESHOLD: 3,
  /** 熔断冷却时长：10 分钟 */
  COOLDOWN_MS: 10 * 60 * 1000,
  /** 尚无观测记录源的中性基准延迟（ms）：已验证快源排其前，慢源排其后 */
  UNKNOWN_BASELINE_MS: 1500,
  /** 单次失败对有效延迟的惩罚（ms） */
  FAILURE_PENALTY_MS: 1500,
  /** 从 D1 拉取健康基线快照的内存 TTL（5 分钟） */
  SNAPSHOT_LOAD_TTL_MS: 5 * 60 * 1000,
  /** 运行期将健康度变更回写 D1 的最小节流间隔（5 分钟） */
  SNAPSHOT_PERSIST_INTERVAL_MS: 5 * 60 * 1000,
  /** 保存在 D1 live_cache 表中的键名（无需新增表结构迁移） */
  SNAPSHOT_STORAGE_KEY: '__source_health_v1',
} as const;

const HEALTH_MAP = new Map<string, SourceHealthMetrics>();
let lastSnapshotLoadedAt = 0;
let pendingSnapshotLoad: Promise<void> | null = null;
let lastSnapshotPersistedAt = 0;
let snapshotDirty = false;

function clampLatency(latencyMs: number): number {
  if (!Number.isFinite(latencyMs) || latencyMs < 1) return 1;
  return Math.min(Math.round(latencyMs), 15000);
}

/**
 * 记录一次真实上游请求成功（缓存命中不计入）
 */
export function recordSourceSuccess(
  sourceKey: string,
  latencyMs: number,
  now = Date.now()
): SourceHealthMetrics {
  const clamped = clampLatency(latencyMs);
  const prev = HEALTH_MAP.get(sourceKey);

  const next: SourceHealthMetrics = prev
    ? {
        ewmaLatencyMs: Math.round(
          prev.ewmaLatencyMs * (1 - SOURCE_HEALTH_DEFAULTS.EWMA_ALPHA) +
            clamped * SOURCE_HEALTH_DEFAULTS.EWMA_ALPHA
        ),
        successCount: prev.successCount + 1,
        failCount: prev.failCount,
        consecutiveFailures: 0,
        cooldownUntil: 0,
        lastUpdatedAt: now,
      }
    : {
        ewmaLatencyMs: clamped,
        successCount: 1,
        failCount: 0,
        consecutiveFailures: 0,
        cooldownUntil: 0,
        lastUpdatedAt: now,
      };

  HEALTH_MAP.set(sourceKey, next);
  snapshotDirty = true;
  return next;
}

/**
 * 记录一次真实上游请求失败或超时，达到连续失败阈值时进入短期熔断冷却
 */
export function recordSourceFailure(
  sourceKey: string,
  reason: SourceFailureReason,
  latencyMs?: number,
  now = Date.now()
): SourceHealthMetrics {
  const penaltyLatency = clampLatency(
    Math.max(latencyMs ?? 4000, reason === 'timeout' ? 4500 : 3500)
  );
  const prev = HEALTH_MAP.get(sourceKey);
  const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
  const shouldTrip =
    consecutiveFailures >= SOURCE_HEALTH_DEFAULTS.CIRCUIT_BREAKER_THRESHOLD;

  const next: SourceHealthMetrics = {
    ewmaLatencyMs: prev
      ? Math.round(
          prev.ewmaLatencyMs * (1 - SOURCE_HEALTH_DEFAULTS.EWMA_ALPHA) +
            penaltyLatency * SOURCE_HEALTH_DEFAULTS.EWMA_ALPHA
        )
      : penaltyLatency,
    successCount: prev?.successCount ?? 0,
    failCount: (prev?.failCount ?? 0) + 1,
    consecutiveFailures,
    cooldownUntil: shouldTrip
      ? now + SOURCE_HEALTH_DEFAULTS.COOLDOWN_MS
      : prev?.cooldownUntil ?? 0,
    lastUpdatedAt: now,
  };

  HEALTH_MAP.set(sourceKey, next);
  snapshotDirty = true;
  return next;
}

export function getSourceHealthMetrics(
  sourceKey: string
): SourceHealthMetrics | undefined {
  return HEALTH_MAP.get(sourceKey);
}

export function isSourceInCooldown(
  sourceKey: string,
  now = Date.now()
): boolean {
  const metrics = HEALTH_MAP.get(sourceKey);
  return Boolean(metrics && metrics.cooldownUntil > now);
}

/**
 * 计算源的有效延迟分值（越小越优先）
 */
export function computeEffectiveLatencyScore(
  metrics: SourceHealthMetrics | undefined
): number {
  if (!metrics) {
    return SOURCE_HEALTH_DEFAULTS.UNKNOWN_BASELINE_MS;
  }
  const successRate =
    (metrics.successCount + 1) / (metrics.successCount + metrics.failCount + 2);
  const reliabilityFactor = Math.max(0.25, successRate);
  return (
    metrics.ewmaLatencyMs / reliabilityFactor +
    metrics.consecutiveFailures * SOURCE_HEALTH_DEFAULTS.FAILURE_PENALTY_MS
  );
}

export interface SortByHealthOptions {
  /** 是否跳过仍处于熔断冷却期的源（当健康替代源充足时） */
  skipCircuitBroken?: boolean;
  /** 至少保留多少健康源才允许跳过熔断源，防止全员熔断导致无源可用 */
  minHealthyToSkip?: number;
  now?: number;
}

/**
 * 在保持“常规源优先于成人源”分组不变的前提下，组内按健康度与响应速度排序：
 * - 已验证快源排在最前，确保占据 Workers 第 1 波并发槽；
 * - 尚无记录的新源居中；
 * - 慢源/近期失败源靠后；
 * - 熔断冷却源在播放模式下可跳过（健康源不足时自动回退保留并沉底）。
 */
export function sortSitesByHealth<T extends { key: string; name: string }>(
  sites: T[],
  options: SortByHealthOptions = {}
): { sites: T[]; skippedCooldownKeys: string[] } {
  const {
    skipCircuitBroken = false,
    minHealthyToSkip = 4,
    now = Date.now(),
  } = options;

  if (sites.length <= 1) {
    return { sites: [...sites], skippedCooldownKeys: [] };
  }

  const indexed = sites.map((site, originalIndex) => {
    const metrics = HEALTH_MAP.get(site.key);
    const inCooldown = Boolean(metrics && metrics.cooldownUntil > now);
    return {
      site,
      originalIndex,
      isYellow: isYellowSource(site.name),
      inCooldown,
      cooldownUntil: metrics?.cooldownUntil ?? 0,
      effectiveScore: computeEffectiveLatencyScore(metrics),
    };
  });

  const healthyCount = indexed.filter((item) => !item.inCooldown).length;
  const shouldSkip = skipCircuitBroken && healthyCount >= minHealthyToSkip;
  const skippedCooldownKeys: string[] = [];

  const kept = shouldSkip
    ? indexed.filter((item) => {
        if (item.inCooldown) {
          skippedCooldownKeys.push(item.site.key);
          return false;
        }
        return true;
      })
    : indexed;

  kept.sort((a, b) => {
    // 1. 常规源始终排在成人源之前
    if (a.isYellow !== b.isYellow) {
      return a.isYellow ? 1 : -1;
    }
    // 2. 熔断冷却中的源沉底
    if (a.inCooldown !== b.inCooldown) {
      return a.inCooldown ? 1 : -1;
    }
    if (a.inCooldown && b.inCooldown && a.cooldownUntil !== b.cooldownUntil) {
      return a.cooldownUntil - b.cooldownUntil;
    }
    // 3. 按综合有效延迟升序（越快越稳越靠前）
    if (a.effectiveScore !== b.effectiveScore) {
      return a.effectiveScore - b.effectiveScore;
    }
    // 4. 保持配置原始顺序稳定
    return a.originalIndex - b.originalIndex;
  });

  return {
    sites: kept.map((item) => item.site),
    skippedCooldownKeys,
  };
}

/**
 * 懒加载持久化健康基线快照（5 分钟内存 TTL + 在途去重），避免每次请求打 D1
 */
export async function ensureHealthSnapshotLoaded(
  now = Date.now()
): Promise<void> {
  if (
    lastSnapshotLoadedAt > 0 &&
    now - lastSnapshotLoadedAt < SOURCE_HEALTH_DEFAULTS.SNAPSHOT_LOAD_TTL_MS
  ) {
    return;
  }

  if (pendingSnapshotLoad) {
    await pendingSnapshotLoad;
    return;
  }

  pendingSnapshotLoad = (async () => {
    try {
      const { db } = await import('@/lib/db');
      const persisted = await db.getLiveCache<
        Record<string, SourceHealthMetrics>
      >(SOURCE_HEALTH_DEFAULTS.SNAPSHOT_STORAGE_KEY);
      if (persisted?.data && typeof persisted.data === 'object') {
        for (const [key, remote] of Object.entries(persisted.data)) {
          if (!remote || typeof remote.ewmaLatencyMs !== 'number') continue;
          const local = HEALTH_MAP.get(key);
          if (!local || remote.lastUpdatedAt > local.lastUpdatedAt) {
            HEALTH_MAP.set(key, remote);
          }
        }
      }
      lastSnapshotLoadedAt = Date.now();
    } catch (err) {
      // 读库失败不影响正常搜索，稍后可重试
      console.warn('[source-health] 读取健康基线快照失败:', err);
      lastSnapshotLoadedAt = Date.now();
    } finally {
      pendingSnapshotLoad = null;
    }
  })();

  await pendingSnapshotLoad;
}

/**
 * 将当前内存健康快照落库到 D1（供 Cron 探测或运行期节流持久化调用）
 */
export async function saveHealthSnapshotToDb(): Promise<void> {
  if (HEALTH_MAP.size === 0) return;
  try {
    const { db } = await import('@/lib/db');
    const payload: Record<string, SourceHealthMetrics> = {};
    HEALTH_MAP.forEach((metrics, key) => {
      payload[key] = metrics;
    });
    await db.setLiveCache(
      SOURCE_HEALTH_DEFAULTS.SNAPSHOT_STORAGE_KEY,
      payload
    );
    lastSnapshotPersistedAt = Date.now();
    snapshotDirty = false;
  } catch (err) {
    console.warn('[source-health] 写入健康基线快照失败:', err);
  }
}

/**
 * 运行期非阻塞节流回写（至少间隔 5 分钟且数据有变更时才触发一次写库）
 */
export function maybePersistHealthSnapshot(now = Date.now()): void {
  if (!snapshotDirty) return;
  if (
    now - lastSnapshotPersistedAt <
    SOURCE_HEALTH_DEFAULTS.SNAPSHOT_PERSIST_INTERVAL_MS
  ) {
    return;
  }
  lastSnapshotPersistedAt = now;
  void saveHealthSnapshotToDb();
}

export function getAllSourceHealthSnapshot(): Record<
  string,
  SourceHealthMetrics
> {
  const snapshot: Record<string, SourceHealthMetrics> = {};
  HEALTH_MAP.forEach((metrics, key) => {
    snapshot[key] = { ...metrics };
  });
  return snapshot;
}

export function resetSourceHealthForTests(): void {
  HEALTH_MAP.clear();
  lastSnapshotLoadedAt = 0;
  pendingSnapshotLoad = null;
  lastSnapshotPersistedAt = 0;
  snapshotDirty = false;
}
