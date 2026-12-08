/* eslint-disable no-console */

/**
 * 片名索引和 Workers 运行时的衔接：取 D1 绑定、用 waitUntil 在响应之后写索引。
 */

import { env, waitUntil } from 'cloudflare:workers';

import { TitleSignal } from './signals';
import { TitleIndexDb, upsertTitleSignals } from './store';

export function getTitleIndexDb(): TitleIndexDb | null {
  return (env as unknown as { DB?: D1Database }).DB ?? null;
}

function runInBackground(task: Promise<unknown>): void {
  try {
    waitUntil(task);
  } catch {
    // 不在请求上下文里（例如单测）时退化为普通的后台 Promise
    void task;
  }
}

async function writeSignals(
  db: TitleIndexDb,
  signals: readonly TitleSignal[],
  label: string
): Promise<void> {
  if (signals.length === 0) return;
  try {
    await upsertTitleSignals(db, signals, { mode: 'add' });
  } catch (error) {
    // 写索引失败不影响搜索本身
    console.warn(`[title-index] ${label} 写入片名索引失败:`, error);
  }
}

/** 搜索结果已经齐了：在响应之后把片名写进索引 */
export function recordTitleSignalsInBackground(
  signals: readonly TitleSignal[],
  label: string
): void {
  const db = getTitleIndexDb();
  if (!db || signals.length === 0) return;
  runInBackground(writeSignals(db, signals, label));
}

/**
 * 流式搜索用：请求一开始就占住 waitUntil，等搜索结束再交出片名。
 * 客户端可能中途断开，到那时再调用 waitUntil 可能已经来不及。
 * 返回的 submit 只生效一次，务必在 finally 里调用。
 */
export function deferTitleSignals(
  label: string
): (signals: readonly TitleSignal[]) => void {
  const db = getTitleIndexDb();
  if (!db) return () => undefined;

  let resolveSignals: (signals: readonly TitleSignal[]) => void = () =>
    undefined;
  const pending = new Promise<readonly TitleSignal[]>((resolve) => {
    resolveSignals = resolve;
  });
  runInBackground(pending.then((signals) => writeSignals(db, signals, label)));

  let submitted = false;
  return (signals) => {
    if (submitted) return;
    submitted = true;
    resolveSignals(signals);
  };
}
