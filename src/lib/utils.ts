/* eslint-disable @typescript-eslint/no-explicit-any,no-console */
import he from 'he';
import Hls from 'hls.js';

import {
  cacheProbedManifest,
  cacheProbedSegment,
} from '@/lib/hls-probe-cache';

function getDoubanImageProxyConfig(): {
  proxyType:
  | 'server'
  | 'cmliussss-cdn-tencent'
  | 'cmliussss-cdn-ali'
  | 'custom';
  proxyUrl: string;
} {
  let doubanImageProxyType =
    localStorage.getItem('doubanImageProxyType') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY_TYPE ||
    'cmliussss-cdn-tencent';
  // 兼容历史数据：直连和豆瓣官方精品 CDN 统一使用服务器代理
  if (doubanImageProxyType === 'direct' || doubanImageProxyType === 'img3') {
    doubanImageProxyType = 'server';
  }
  const doubanImageProxy =
    localStorage.getItem('doubanImageProxyUrl') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY ||
    '';
  return {
    proxyType: doubanImageProxyType,
    proxyUrl: doubanImageProxy,
  };
}

/**
 * 处理图片 URL，如果设置了图片代理则使用代理
 */
export function processImageUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;

  // 仅处理豆瓣图片代理
  if (!originalUrl.includes('doubanio.com')) {
    return originalUrl;
  }

  const { proxyType, proxyUrl } = getDoubanImageProxyConfig();
  switch (proxyType) {
    case 'server':
      return `/api/image-proxy?url=${encodeURIComponent(originalUrl)}`;
    case 'cmliussss-cdn-tencent':
      return originalUrl.replace(
        /img\d+\.doubanio\.com/g,
        'img.doubanio.cmliussss.net'
      );
    case 'cmliussss-cdn-ali':
      return originalUrl.replace(
        /img\d+\.doubanio\.com/g,
        'img.doubanio.cmliussss.com'
      );
    case 'custom':
      return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
    default:
      return `/api/image-proxy?url=${encodeURIComponent(originalUrl)}`;
  }
}

/**
 * 从m3u8地址获取视频质量等级和网络信息
 * @param m3u8Url m3u8播放列表的URL
 * @returns Promise<{quality: string, loadSpeed: string, pingTime: number}> 视频质量等级和网络信息
 */
export async function getVideoResolutionFromM3u8(
  m3u8Url: string,
  timeoutMs = 4000
): Promise<{
  quality: string; // 如720p、1080p等
  loadSpeed: string; // 自动转换为KB/s或MB/s
  pingTime: number; // 网络延迟（毫秒）
}> {
  try {
    // 直接使用m3u8 URL作为视频源，避免CORS问题
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'metadata';

      // 测量网络延迟（ping时间） - 使用m3u8 URL而不是ts文件
      const pingStart = performance.now();
      let pingTime = 0;

      // 测量ping时间（使用m3u8 URL）
      fetch(m3u8Url, { method: 'HEAD', mode: 'no-cors' })
        .then(() => {
          pingTime = performance.now() - pingStart;
        })
        .catch(() => {
          pingTime = performance.now() - pingStart; // 记录到失败为止的时间
        });

      // 探测专用 loader：在拉取 m3u8 与首个分片时顺带写入 Probe-to-Play 缓存，
      // 供正式播放器 0ms 复用，避免测速销毁后再从零重新拉流；
      // 同时在 WebWorker transfer 分离 ArrayBuffer 前记录首个分片的字节数与耗时，
      // 避免 hls.js 1.6+ 在 FRAG_LOADED 中出现 data.payload.byteLength === 0 导致全部测速超时。
      let hasCachedFirstSegment = false;
      let firstFragBytes = 0;
      let firstFragLoadMs = 0;
      class ProbeCachingHlsLoader extends Hls.DefaultConfig.loader {
        constructor(config: any) {
          super(config);
          const originalLoad = this.load.bind(this);
          this.load = function (context: any, loadConfig: any, callbacks: any) {
            const onSuccess = callbacks.onSuccess;
            callbacks.onSuccess = function (
              response: any,
              stats: any,
              ctx: any,
              networkDetails: any
            ) {
              try {
                if (
                  (ctx?.type === 'manifest' || ctx?.type === 'level') &&
                  typeof response?.data === 'string' &&
                  ctx?.url
                ) {
                  cacheProbedManifest(
                    ctx.url,
                    response.url || ctx.url,
                    response.data
                  );
                } else if (
                  !hasCachedFirstSegment &&
                  !ctx?.keyInfo &&
                  ctx?.frag &&
                  ctx?.frag?.sn !== 'initSegment' &&
                  ctx?.url &&
                  response?.data instanceof ArrayBuffer
                ) {
                  hasCachedFirstSegment = true;
                  firstFragBytes = response.data.byteLength || 0;
                  if (
                    stats?.loading &&
                    stats.loading.end > stats.loading.start
                  ) {
                    firstFragLoadMs = stats.loading.end - stats.loading.start;
                  }
                  cacheProbedSegment(
                    ctx.url,
                    response.url || ctx.url,
                    response.data
                  );
                }
              } catch {
                // 缓存写入异常不影响测速流程
              }
              return onSuccess(response, stats, ctx, networkDetails);
            };
            originalLoad(context, loadConfig, callbacks);
          };
        }
      }

      // 固定使用 hls.js 轻量探测配置（缩小缓冲上限避免测速阶段多拉无关分片）
      const hls = new Hls({
        enableWorker: true,
        maxBufferLength: 6,
        maxMaxBufferLength: 10,
        loader: ProbeCachingHlsLoader,
      });

      // 统一的资源释放，重复调用安全
      let released = false;
      const cleanup = () => {
        if (released) return;
        released = true;
        try {
          hls.destroy();
        } catch (e) {
          // ignore
        }
        video.remove();
      };

      // 设置超时处理
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('Timeout loading video metadata'));
      }, timeoutMs);

      video.onerror = () => {
        clearTimeout(timeout);
        cleanup();
        reject(new Error('Failed to load video metadata'));
      };

      let actualLoadSpeed = '未知';
      let hasSpeedCalculated = false;
      let hasMetadataLoaded = false;

      let fragmentStartTime = 0;

      // 检查是否可以返回结果
      const checkAndResolve = () => {
        if (
          hasMetadataLoaded &&
          (hasSpeedCalculated || actualLoadSpeed !== '未知')
        ) {
          clearTimeout(timeout);
          const width = video.videoWidth;
          // 无论能否取到尺寸，都必须释放 hls 实例与 video 元素，
          // 否则测速结束后实例仍会在后台持续拉流，造成内存与带宽泄漏
          cleanup();
          if (width && width > 0) {
            // 根据视频宽度判断视频质量等级，使用经典分辨率的宽度作为分割点
            const quality =
              width >= 3840
                ? '4K' // 4K: 3840x2160
                : width >= 2560
                  ? '2K' // 2K: 2560x1440
                  : width >= 1920
                    ? '1080p' // 1080p: 1920x1080
                    : width >= 1280
                      ? '720p' // 720p: 1280x720
                      : width >= 854
                        ? '480p'
                        : 'SD'; // 480p: 854x480

            resolve({
              quality,
              loadSpeed: actualLoadSpeed,
              pingTime: Math.round(pingTime),
            });
          } else {
            // webkit 无法获取尺寸，直接返回
            resolve({
              quality: '未知',
              loadSpeed: actualLoadSpeed,
              pingTime: Math.round(pingTime),
            });
          }
        }
      };

      const recordSpeed = (size: number, loadTimeMs: number) => {
        if (hasSpeedCalculated || size <= 0 || loadTimeMs <= 0) return;
        const speedKBps = size / 1024 / (loadTimeMs / 1000);
        if (!Number.isFinite(speedKBps) || speedKBps <= 0) return;

        if (speedKBps >= 1024) {
          actualLoadSpeed = `${(speedKBps / 1024).toFixed(1)} MB/s`;
        } else {
          actualLoadSpeed = `${speedKBps.toFixed(1)} KB/s`;
        }
        hasSpeedCalculated = true;
      };

      // 监听片段加载开始
      hls.on(Hls.Events.FRAG_LOADING, () => {
        if (fragmentStartTime === 0) {
          fragmentStartTime = performance.now();
        }
      });

      // 监听片段加载完成，只需首个分片即可计算速度
      // 注意：hls.js 1.6+ 在 enableWorker=true 时会先通过 Transferable 将 payload 转移给 Worker，
      // 导致 data.payload.byteLength 为 0，必须优先读取 frag.stats.loaded 或 loader 预记录的字节数。
      hls.on(Hls.Events.FRAG_LOADED, (event: any, data: any) => {
        if (!hasSpeedCalculated && data) {
          const stats = data?.frag?.stats;
          const size =
            stats?.loaded ||
            stats?.total ||
            data?.payload?.byteLength ||
            firstFragBytes ||
            0;
          const loadTime =
            stats?.loading && stats.loading.end > stats.loading.start
              ? stats.loading.end - stats.loading.start
              : firstFragLoadMs > 0
                ? firstFragLoadMs
                : fragmentStartTime > 0
                  ? performance.now() - fragmentStartTime
                  : 0;

          if (size > 0 && loadTime > 0) {
            recordSpeed(size, loadTime);
            checkAndResolve();
          }
        }
      });

      hls.loadSource(m3u8Url);
      hls.attachMedia(video);

      // 监听 hls.js 错误：遇到致命错误或 manifest/level 拉取失败时快速失败，避免死等超时
      hls.on(Hls.Events.ERROR, (event: any, data: any) => {
        const isFastFailDetail =
          data?.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
          data?.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
          data?.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR;
        if (data?.fatal || isFastFailDetail) {
          console.error('HLS错误:', data);
          clearTimeout(timeout);
          cleanup();
          reject(new Error(`HLS播放失败: ${data?.details || data?.type}`));
        }
      });

      // 监听视频元数据加载完成
      video.onloadedmetadata = () => {
        hasMetadataLoaded = true;
        if (!hasSpeedCalculated && firstFragBytes > 0) {
          const fallbackLoadMs =
            firstFragLoadMs > 0
              ? firstFragLoadMs
              : Math.max(1, performance.now() - (fragmentStartTime || pingStart));
          recordSpeed(firstFragBytes, fallbackLoadMs);
        }
        checkAndResolve(); // 尝试返回结果
      };
    });
  } catch (error) {
    throw new Error(
      `Error getting video resolution: ${error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

export function cleanHtmlTags(text: string): string {
  if (!text) return '';

  const cleanedText = text
    .replace(/<[^>]+>/g, '\n') // 将 HTML 标签替换为换行
    .replace(/\n+/g, '\n') // 将多个连续换行合并为一个
    .replace(/[ \t]+/g, ' ') // 将多个连续空格和制表符合并为一个空格，但保留换行符
    .replace(/^\n+|\n+$/g, '') // 去掉首尾换行
    .trim(); // 去掉首尾空格

  // 使用 he 库解码 HTML 实体
  return he.decode(cleanedText);
}
