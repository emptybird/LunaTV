/**
 * 受控并发执行器，避免在 Cloudflare Workers 中触碰单请求最多 6 个同时出站连接的硬限制。
 */
export async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency = 4
): Promise<T[]> {
  if (tasks.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, tasks.length));
  const results = new Array<T>(tasks.length);
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < tasks.length) {
      const current = nextIndex++;
      results[current] = await tasks[current]();
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
