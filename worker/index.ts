/* eslint-disable no-console */

import handler from "vinext/server/fetch-handler";

export * from "vinext/server/fetch-handler";

const workerEntry = {
  ...handler,
  async fetch(
    request: Request,
    env: unknown,
    ctx: ExecutionContext
  ): Promise<Response> {
    return handler.fetch(request, env, ctx);
  },

  async scheduled(
    controller: ScheduledController,
    env: unknown,
    ctx: ExecutionContext
  ): Promise<void> {
    const cronRequest = new Request(
      "https://cron.internal/api/cron?sync=1",
      {
        method: "GET",
        headers: {
          "x-cloudflare-cron": controller.cron || "scheduled",
        },
      }
    );

    ctx.waitUntil(
      handler
        .fetch(cronRequest, env, ctx)
        .then(async (res: Response) => {
          const text = await res.text();
          if (!res.ok) {
            console.error(
              `[cron] Scheduled job failed (${res.status}):`,
              text
            );
          } else {
            console.log(`[cron] Scheduled job completed:`, text);
          }
        })
        .catch((err: unknown) => {
          console.error("[cron] Scheduled job error:", err);
        })
    );
  },
};

export default workerEntry;
