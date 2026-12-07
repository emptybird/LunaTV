import { cloudflare } from "@cloudflare/vite-plugin";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vinext from "vinext";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const redisStubPath = path.resolve(__dirname, "src/lib/redis.workers-stub.ts");

export default defineConfig({
  resolve: {
    alias: [
      // 在 Cloudflare Workers 构建中替换掉基于 Node TCP socket 的原生 Redis/Kvrocks 客户端，
      // 减小 Worker 体积并避免打包无关的 Node 网络代码（D1 / Upstash 仍正常生效）
      { find: /^\.\/redis\.db$/, replacement: redisStubPath },
      { find: /^\.\/kvrocks\.db$/, replacement: redisStubPath },
      { find: /^@\/lib\/redis\.db$/, replacement: redisStubPath },
      { find: /^@\/lib\/kvrocks\.db$/, replacement: redisStubPath },
    ],
  },
  plugins: [
    vinext(),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
});
