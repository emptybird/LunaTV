import { bindings, defineConfig, defineWorker, triggers } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "lunatv",
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-12-07",
    compatibilityFlags: ["nodejs_compat"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    observability: {
      enabled: true,
      logs: {
        enabled: true,
      },
      traces: {
        enabled: true,
      },
    },
    triggers: [
      triggers.scheduled({
        // 每 6 小时执行一次订阅、直播源和追剧更新
        schedule: "0 */6 * * *",
      }),
    ],
    env: {
      ASSETS: bindings.assets(),
      // D1 数据库：部署前运行 `npx cf d1 create --name lunatv-db` 获取数据库 UUID，
      // 然后可在此填入 id（或直接用 name 绑定）并执行 `npx cf d1 migrations apply <DATABASE_ID>`
      DB: bindings.d1({
        name: "lunatv-db",
      }),
      // 运行时配置（非敏感项）
      NEXT_PUBLIC_STORAGE_TYPE: bindings.text("d1"),
      NEXT_PUBLIC_SITE_NAME: bindings.text("LunaTV"),
      NEXT_PUBLIC_SEARCH_MAX_PAGE: bindings.text("5"),
      NEXT_PUBLIC_DOUBAN_PROXY_TYPE: bindings.text("cmliussss-cdn-tencent"),
      NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE: bindings.text(
        "cmliussss-cdn-tencent"
      ),
      NEXT_PUBLIC_DISABLE_YELLOW_FILTER: bindings.text("false"),
      NEXT_PUBLIC_FLUID_SEARCH: bindings.text("true"),
      // 站长凭据（通过 Secrets 或本地 .dev.vars 提供，切勿提交到代码库）
      USERNAME: bindings.secret(),
      PASSWORD: bindings.secret(),
    },
  }),
});
