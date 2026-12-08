# 首页点击影片到开始播放全链路性能优化规划

## 1. 背景与现状诊断

### 1.1 当前串行瀑布流耗时拆解

用户从首页（[src/app/page.tsx](../src/app/page.tsx)）点击影片卡片（[src/components/VideoCard.tsx](../src/components/VideoCard.tsx)）进入播放页（[src/app/play/page.tsx](../src/app/play/page.tsx)）后，当前链路是一条**强串行瀑布流**，每个阶段都必须完全结束才能进入下一阶段：

```text
点击首页卡片
  └─▶ 阶段 1：同步全源聚合搜索 /api/search（最慢源 + 多页串行翻页拖死）        [10 ~ 25+ 秒]
        └─▶ 阶段 2：前端全量匹配源真实拉流测速 preferBestSource（每源 4s 超时）   [4 ~ 16 秒]
              └─▶ 阶段 3：硬编码 setTimeout 1000ms 空等（播放器尚未挂载）         [固定 1 秒]
                    └─▶ 阶段 4：挂载 ArtPlayer + HLS 重拉 m3u8/TS + 二次测速抢带宽 [1 ~ 4 秒]
                          └─▶ 触发 video:canplay 撤掉蒙层，开始播放
```

### 1.2 结合实际订阅配置（`jingjian.txt`）的实测瓶颈画像

对当前使用的订阅配置（`https://raw.githubusercontent.com/hafrey1/LunaTV-config/refs/heads/main/jingjian.txt`）进行解码分析，发现 4 个会成倍放大耗时的现实特征：

| 配置维度 | 实际情况 | 对当前代码的直接影响 |
| :--- | :--- | :--- |
| **总采集源数** | **47 个源**（`cache_time: 7200`） | Workers 受限于单请求 6 出站连接，后端搜索池并发仅 `4`，47 源需排 **12 轮串行队列** |
| **成人源占比** | **28 个常规影视源 (`🎬`) + 19 个成人源 (`🔞`)**（占比 **40.4%**） | 默认 `DisableYellowFilter=false` 时，`/api/search` 依然先发完这 19 个 `🔞` 源的网络请求、等完超时后再过滤结果，白白增加 5 轮队列 |
| **多页翻页上限** | `SearchDownstreamMaxPage` 默认 **5 页** | 短片名在 47 源中最多触发 `47 × 5 = 235` 次上游请求，不仅极慢，且远超 Cloudflare Workers 免费版单次调用 50 子请求上限 |
| **全源含 `detail` 字段** | **47 个源全部配置了 `detail` 站点首页 URL**（另有 2 个源为 `?url=` 代理格式） | `getDetailFromApi()` 遇到 `apiSite.detail` 时直接跳过 JSON API 去抓详情页 HTML，导致直连 `/api/detail` 既慢又易失真 |

### 1.3 四个核心问题清单

1. **后端搜索瓶颈（最大瓶颈）**：
   - `/play` 复用了面向搜索页的同步接口 `/api/search`，必须等全部 47 源完成或超时（单页 8s、单源 20s）才返回，且外层 `Promise.race` 超时不会中止底层 `fetch`，慢源持续霸占 Workers 并发连接槽。
   - 即使从「继续观看 / 收藏夹」点击（已带 `source` 和 `id`），也强制先同步搜完所有源，未命中再串行补调 `/api/detail`。
   - 现有搜索缓存（[src/lib/search-cache.ts](../src/lib/search-cache.ts)）仅存在于单 isolate 内存 `Map`，Workers 冷启动或跨边缘节点即失效，且空结果不缓存。
2. **前端优选测速瓶颈**：
   - 默认开启 `enableOptimization`，对所有匹配源并发 4 逐个创建 `<video>` + `new Hls()`，真实拉取 m3u8、下载完整首个 `.ts` 分片并等待解码元数据（单源超时 4s），必须全部测完才起播。
   - 测完立即销毁 `hls` 实例，且剧集测的是第 2 集（`episodes[1]`）而非默认起播的第 1 集（`episodes[0]`），已下载内容完全无法复用。
3. **硬编码的 1 秒纯空等**：
   - [src/app/play/page.tsx](../src/app/play/page.tsx) 在找到源后固定 `setTimeout(() => setLoading(false), 1000)`；而 `loading === true` 时播放器 DOM 未挂载、初始化 `useEffect` 直接跳过，白白浪费 1000ms。
4. **起播阶段重新拉流与电影「二次测速抢带宽」Bug**：
   - `loading` 结束后才开始初始化播放器重新拉取 m3u8 和首片 TS。
   - `preferBestSource` 只把**成功**测速的源写入 `precomputedVideoInfo`，失败/超时的源被遗漏。
   - 单集电影挂载 [src/components/EpisodeSelector.tsx](../src/components/EpisodeSelector.tsx) 时默认处于 `'sources'`（换源）Tab，组件会立即把所有未记录在 `attemptedSources` 中的源（包含刚超时失败的源，或从「继续观看」进入时的全部源）以 `Math.ceil(len / 2)` 的高并发再次发起 HLS 拉流测速，直接与正在起播的正片抢占浏览器连接与带宽。

---

## 2. 总体优化路线图（V1 → V2）

设计总原则：**区分「搜索页（求全）」与「播放页（首帧优先 TTFP）」**，把“拿到全部候选源”和“全量换源测速”彻底移出起播阻塞主链路。

| 阶段 | 核心目标 | 预期首播搜索 + 起播前等待耗时 |
| :--- | :--- | :--- |
| **现状** | 同步全源 5 页搜索 + 全源 4s 测速 + 1s 空等 + 抢带宽 | **15 ~ 35+ 秒** |
| **V1（本期实施）** | 快速闭环：路由分流 + 黄源前置过滤 + 精准单页可中止 SSE 早停 + 清除 1s 空等 + 修复二次测速抢带宽 | **已知源 < 0.8s；豆瓣推荐片 1.5 ~ 3.5s** |
| **V2（进阶演进）** | 极致稳定与热点秒开：源健康度排序/熔断 + Workers 分片并发 + 边缘共享二级缓存 + Probe-to-Play 流复用 & 悬停预热 | **冷启动 0.8 ~ 1.5s；热门片 < 0.5s** |

---

## 3. V1 详细设计（本期落地）

### V1-1：已知 `source + id` 直通 `/api/detail` 快车道 + JSON API 优先

1. **优化 `getDetailFromApi()`（[src/lib/downstream.ts](../src/lib/downstream.ts)）**：
   - 改为 **标准 JSON API（`?ac=videolist&ids={id}`）优先**，超时收紧至 `5000ms`，并正确兼容 `?url=https://...` 反向代理格式。
   - 仅当 JSON 接口请求失败或未解析出有效 `.m3u8` 剧集，且源配置了 `apiSite.detail` 时，再回退到 `handleSpecialSourceDetail` 抓取详情页 HTML。
   - 效果：`jingjian.txt` 全部 47 个源走结构化 JSON 详情，既快又能保留真实剧集标题、分类、豆瓣 ID 等元信息。
2. **播放页主/旁路分离（[src/app/play/page.tsx](../src/app/play/page.tsx)）**：
   - 当 URL 已携带 `source` 与 `id` 且无需强制优选（`!needPrefer`）时：
     - **主链路**：直接调用 `/api/detail?source=...&id=...`，拿到后立即渲染播放器起播；
     - **旁路**：在后台异步发起流式换源搜索，静默补充 `availableSources`（不阻塞起播）。
   - 若 `/api/detail` 失败，自动平滑降级到流式查源流程兜底。

### V1-2：黄源前置裁剪 + 播放精准模式 + 真中止超时

1. **请求前过滤与排序（[src/lib/play-search.ts](../src/lib/play-search.ts)）**：
   - 在 `/api/search` 和 `/api/search/ws` 中，当 `!config.SiteConfig.DisableYellowFilter` 时，在发起网络请求**之前**先用 `isYellowSource(site.name)` 剔除成人源（对 `jingjian.txt` 直接从 47 源降至 28 源，砍掉 40% 无效请求）。
   - 当 `DisableYellowFilter === true` 时保留全部源，但将非 `🔞` 源稳定排在前面，确保常规影片首波优先命中 `🎬` 源。
2. **精准搜索选项（[src/lib/downstream.ts](../src/lib/downstream.ts)）**：
   - `searchFromApi(apiSite, query, options)` 支持 `maxPages`、`exactTitle`、`pageTimeoutMs`、`signal`。
   - 新增播放模式参数 `mode=play`（`/api/search/ws` 与 `/api/search` 均支持）：
     - `maxPages = 1`（精准查源只查第 1 页；28 源 × 1 页 = 28 次子请求，安全控制在 Cloudflare Workers 50 子请求上限内）；
     - 若配置为多页且提供 `exactTitle`，当前页一旦精确命中目标标题立即 `break` 早停；
     - 单页超时收紧至 `3500ms`，单源总超时收紧至 `6000ms`。
3. **联动 `AbortController` 真中止**：
   - 外层单源超时、客户端断开 SSE（`cancel()` 或 `request.signal`）时，真正触发底层 `fetch` 的 `abort()`，立即释放 Workers 并发出站连接槽。
   - 区分“超时中止”与“客户端主动取消”：仅真实超时写入负缓存，避免误伤健康源。

### V1-3：播放页接入 SSE 流式查源 + 「短窗口早停起播」

1. **接入 `/api/search/ws`**：
   - 豆瓣/Bangumi 推荐片或 `prefer=true` 聚合源进入 `/play` 后，通过 `EventSource('/api/search/ws?q=...&mode=play&exactTitle=...')` 实时消费各源结果（SSE 异常且尚未命中时自动降级到 `/api/search?mode=play`）。
2. **早停触发策略（First-Match + Grace Window）**：
   - **未开启测速优选（`!optimizationEnabled`）**：收到**第 1 个**精确匹配源即 **0 等待直接起播**。
   - **开启测速优选（默认）**：
     - 收到**前 3 个**精确匹配源立刻停止等待、进入优选；或
     - 收到**第 1 个**精确匹配源后开启 **700ms 宽限窗口**，窗口结束即拿已到达的快源进入优选；或
     - 所有源搜索完成（`complete`）时结束等待。
   - 起播后保持 SSE 在后台安静收完剩余源，增量合并到 `availableSources` 供用户换源，页面卸载时自动关闭 `EventSource`。

### V1-4：移除 1000ms 空等、优选轻量化与修复「二次测速抢带宽」Bug

1. **移除硬编码 1000ms 延迟**：
   - 删除 [src/app/play/page.tsx](../src/app/play/page.tsx) 中 `setTimeout(() => setLoading(false), 1000)`，同时同步写入初始 `videoUrl`，拿到播放源后立即挂载播放器进入拉流。
2. **优选测速轻量化**：
   - 配合 V1-3 早停，优选集合从 10～20 个源缩减到最快的 1～3 个源；仅 1 个候选源时直接免测速起播。
   - 测速目标改为即将播放的当前集（如 `episodes[0]`，而非硬编码 `episodes[1]`），有利于复用 DNS/TLS 连接与边缘缓存。
   - 单源测速超时收紧为 `3000ms`（[src/lib/utils.ts](../src/lib/utils.ts) `getVideoResolutionFromM3u8` 支持自定义 `timeoutMs`）。
3. **彻底修复电影「二次测速抢带宽」Bug**：
   - `preferBestSource` 将**失败/超时源也写入 `precomputedVideoInfo`**（标记 `hasError: true`），[src/components/EpisodeSelector.tsx](../src/components/EpisodeSelector.tsx) 同步将所有预计算结果（含失败项）记入 `attemptedSources`，避免挂载后立刻重测已失败源。
   - 向 `EpisodeSelector` 传入 `isVideoLoading` 状态：**主播放器尚未触发 `video:canplay`/`video:playing` 前，暂停换源面板的自动测速**；待正片开播后再以低并发（上限 `2`，替代原先 `Math.ceil(len / 2)` 的并发风暴）在后台补测剩余未测源，并在组件卸载时中止未开始的任务。

---

## 4. V2 演进规划（下一阶段实施）

在 V1 验证稳定后，V2 聚焦于**消除 Workers 冷启动波动、突破 4 并发上限、实现热门片毫秒级缓存命中与消除测速/起播二次拉流**：

### V2-1：源健康度画像 + 动态排序 + 自动熔断
- **指标模型**：按 `sourceKey` 维护 `ewmaLatencyMs`（指数滑动平均耗时）、`successCount`、`failCount`、`consecutiveFailures`、`cooldownUntil`。
- **队头阻塞治理**：每次搜索前按健康分动态排序 `apiSites`，确保响应最快、命中率最高的 Top 4 源永远占据第 1 波并发槽；连续超时 3 次以上的源自动进入 10 分钟冷却熔断（跳过或沉底）。
- **持久化方式**：利用现有 6 小时 Cron（[worker/index.ts](../worker/index.ts)）定期轻探测更新基线快照至 D1（单行 JSON + 内存 5 分钟缓存），叠加运行期内存实时降权，几乎零 D1 读成本。

### V2-2：Workers 分片并发（Sharded SSE / 突破 6 出站连接上限）
- 针对 `jingjian.txt` 剩余的 28 个常规源，前端可按优先级交替拆分为 2 个分片（如 `shard=0/2`、`shard=1/2`）通过 HTTP/2 并发发起 2 条 SSE：
  - 每个 Worker 调用各自拥有独立的 6 并发出站配额，服务端有效并发从 `4` 提升至 `8`；
  - 仅在单分片冷门片首波未命中时按需追发第二分片，兼顾速度与 Workers 调用成本。

### V2-3：跨请求共享二级缓存（Cloudflare Cache API + D1 兜底）
- **缓存粒度（防权限串权）**：严格按 `(sourceKey, normalizedQuery, page)` 缓存单源原始 JSON 结果，读取后再按当前用户的 `enabledApis` 与 `DisableYellowFilter` 过滤组合。
- **存储层级**：
  - L1：Worker isolate 内存 `Map`（微秒级）；
  - L2：Cloudflare Workers `caches.default` 边缘缓存（免费、同节点毫秒级，正常结果 TTL 30～60 分钟，空结果/超时负缓存 3～5 分钟）；
  - L3（可选）：D1 轻量 `search_cache` 表（参照现有 `live_cache`）用于跨节点热片兜底。
- **收益**：首页热门电影/剧集/新番/综艺合计约 60～80 部，热点影片二次点击查源阶段直接降至 **< 100ms**。

### V2-4：Probe-to-Play 无缝流复用 & 首页卡片悬停预热
- **消除测速后二次拉流（Probe-to-Play Handoff）**：
  - 轻量探测阶段优先仅拉取并校验 m3u8 + 首片（复用同一 `Hls` 实例或保留已解析的 manifest/首个分片缓存，而不是测完直接 `destroy()` 再让 ArtPlayer 从零重新请求）。
  - 或采用“先播再静默切优”策略：首个健康源直接交给主播放器起播，后台若测出明显更优源（如 4K 且速度高出阈值）仅在首几秒无缝切换或提示一键切换。
- **前端无感预热**：
  - PC 端首页 [VideoCard.tsx](../src/components/VideoCard.tsx) 鼠标悬停 > 200ms 时静默预取 `/play` 路由 chunk（或切换为 `<Link prefetch>`）并预热首波查源缓存，点击即出画。

### V2-5：换源列表按「源是否有效 + 速度 + 分辨率」智能排序
- **现状问题**：当前 [EpisodeSelector.tsx](../src/components/EpisodeSelector.tsx) 的换源列表仅将当前正在播放的源置顶，其余源按搜索到达顺序混排，测速失败/无效源会夹杂在高速高清源之前；此外后台流式搜源进行中（`sourceSearchLoading=true`）时会暂时隐藏已搜到的源。
- **排序规则（由高到低）**：
  1. **当前播放源固定置顶**：始终保留在第 1 位，方便用户识别当前源，避免测速更新时当前项跳走。
  2. **按「是否有效」硬分 3 档**：
     - **有效源**：存在可用剧集且测速成功（`!hasError`）；
     - **待测速 / 测速中源**：存在可用剧集、尚未完成测速；
     - **无效 / 失败源**：测速失败或超时（`hasError === true`）或无可用剧集，统一沉底。
  3. **有效源内部按「速度 + 分辨率」综合排序**：
     - 将 `loadSpeed` 统一换算为 `KB/s`，分辨率映射等级（`4K > 2K > 1080p > 720p > 480p > SD > 未知`），与 `preferBestSource` 共享同一套评分/解析工具（同分时依次比较下载速度降序 → 分辨率降序 → 延迟 `pingTime` 升序 → 原始顺序稳定兜底）。
- **配套体验优化**：后台流式搜源期间，只要 `availableSources.length > 0` 即实时展示已到达的源并随测速结果动态重排，仅在列表边缘显示轻量「正在继续搜寻更多源...」提示，不再整块遮挡列表。

---

## 5. V1 验收标准

- [x] 首页点击「继续观看 / 收藏夹」影片时，不再阻塞等待 `/api/search`，直连 `/api/detail`（JSON API 优先）起播，同时后台异步补全换源列表。
- [x] 首页点击豆瓣/Bangumi 影片时，播放页通过 `/api/search/ws?mode=play` 流式获取源，满足早停条件后立即进入优选/起播，不再等待慢源/死源。
- [x] `DisableYellowFilter=false` 时，搜索后端在请求上游前跳过所有 `🔞` 成人源；超时与客户端断连能真实中止上游 `fetch`。
- [x] 播放页彻底移除 1000ms 硬编码等待。
- [x] 优选测速失败源正确记录至 `precomputedVideoInfo`，单集电影在 `video:canplay` 前不触发 `EpisodeSelector` 自动测速，正片起播后后台测速并发受控为 2。
- [x] 变更文件 TypeScript 类型检查（0 错误）、ESLint 严格检查（0 警告）、Jest 单元测试（27/27）与 `pnpm build:vinext` 生产构建全部通过。

## 6. V2 验收标准

- [x] V2-1：新增 `source-health.ts`，记录真实上游 EWMA 延迟与成功率、连续失败 3 次触发 10 分钟熔断冷却（播放模式自动跳过）、Cron 定时探测并将基线快照持久化至 D1 `live_cache`（零新增迁移）。
- [x] V2-2：`/api/search/ws` 与 `/api/search` 支持 `shard`/`shards` 轮询交错分片；播放页对未知源默认发起 2 分片并发 SSE（有效出站并发 4 → 8），客户端卸载时同步中止全部分片。
- [x] V2-3：`search-cache.ts` 升级为 L1 内存 + L2 Cloudflare Cache API（`caches.default`）按单源粒度共享二级缓存（正常 30 分钟、空结果/超时/403 负缓存 5 分钟），读取后按用户权限与黄反开关过滤。
- [x] V2-4：探测与播放通过 `hls-probe-cache.ts` 实现 m3u8 播放列表与首个视频分片零二次拉流接管；`preferBestSource` 支持高速高清源 350ms 早退定标；`VideoCard` 支持 PC 悬停 220ms 轻量路由预取与 Shard 0 边缘预热。
- [x] V2-5：换源列表按「当前源置顶 → 有效源（按速度与分辨率综合排序）→ 待测速源 → 无效/失败源沉底」智能排序，并在后台流式搜源期间实时增量展示。
- [x] 全量测试（36/36）、严格 ESLint（0 警告）、变更文件 TypeScript 检查（0 错误）与 `pnpm build:vinext` 生产构建全部通过。
