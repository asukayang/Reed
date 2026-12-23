import type { Locator } from './types';

/** 开发机上阅读引擎资产服务（/reader、/pdf 与版本号）的固定端口。 */
export const DEVELOPMENT_ASSET_PORT = 19090;
const DEVELOPMENT_PROJECT = 'pure-reader';

function httpOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * 开发构建下阅读引擎静态资源的来源：优先 EXPO_PUBLIC_READER_DEV_ORIGIN，否则取 Metro 所在主机
 * 换成固定端口。Release 一律 null；拿不到合法的 http(s) Metro 地址也不猜本机地址。
 */
export function resolveDevelopmentOrigin(dev: boolean, scriptUrl: unknown, override: unknown): string | null {
  if (!dev) return null;
  if (typeof override === 'string' && override.trim()) {
    const custom = httpOrigin(override.trim());
    if (custom) return custom;
    console.warn(`[reader-dev] EXPO_PUBLIC_READER_DEV_ORIGIN 不是合法的 http(s) 地址，已改用 Metro 主机：${override}`);
  }
  if (typeof scriptUrl !== 'string') return null;
  // 主机交给 URL 解析：localhost、IPv4、带方括号的 IPv6 都不会把端口当成主机。
  const metro = httpOrigin(scriptUrl);
  if (!metro) return null;
  const host = new URL(metro).hostname;
  return `${new URL(metro).protocol}//${host}:${DEVELOPMENT_ASSET_PORT}`;
}

/** GET /__reader_dev/version 的响应；不是本项目的版本号一律当作没取到。 */
export function parseDevelopmentVersion(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const body = value as { revision?: unknown; project?: unknown };
  return body.project === DEVELOPMENT_PROJECT && typeof body.revision === 'string' && body.revision ? body.revision : null;
}

/**
 * 原生模块配置开发资源来源，只在开发构建调用。原生服务在重新加载 JS 后仍开着，所以没有合法来源时
 * 传 null 让它回到应用内置的引擎，不沿用上一个 JS 会话留下的开发机代理。
 * 来源存在而模块缺少这项能力时给出明确错误。
 */
export async function configureDevelopmentAssets(origin: string | null, configure?: (origin: string | null) => Promise<boolean>): Promise<void> {
  if (!origin) {
    if (configure) await configure(null).catch(() => {});
    return;
  }
  if (!configure) throw new Error('当前开发构建的原生模块不支持从开发机加载阅读引擎（缺少 configureDevelopmentAssets），请重新构建开发客户端。');
  if (!(await configure(origin))) throw new Error(`原生模块没有启用开发资源加载：${origin}`);
}

interface RevisionPollerOptions {
  fetchRevision: () => Promise<string | null>;
  /** 版本变化后的处理；返回 Promise 时等它结束才排下一次请求，重载期间不会重复触发。 */
  onChange: () => void | Promise<void>;
  /** 返回 false 时这一轮不请求（例如应用在后台）。 */
  isActive?: () => boolean;
  intervalMs?: number;
  timers?: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
}

/**
 * 轮询开发资产版本：第一次取到的版本只作基线，之后每变化一次回调一次，新版本成为基线。
 * 请求（和处理）结束才排下一次，不会重叠；取不到版本（断线、服务未起）时保持基线继续等。
 * 返回停止函数，停止后在途请求的结果不再触发任何动作。
 */
export function startRevisionPolling(options: RevisionPollerOptions): () => void {
  const interval = options.intervalMs ?? 1000;
  const timers = options.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  let baseline: string | null = null;
  let stopped = false;
  let handle: unknown;
  const tick = async () => {
    if (stopped) return;
    let revision: string | null = null;
    if (!options.isActive || options.isActive()) {
      try { revision = await options.fetchRevision(); } catch { revision = null; }
    }
    if (stopped) return;
    // A request started in the foreground may finish after the app was backgrounded.
    // Keep the old baseline then, so resuming still notices the pending update.
    if (revision !== null && (!options.isActive || options.isActive())) {
      if (baseline === null) baseline = revision;
      else if (revision !== baseline) {
        baseline = revision;
        try { await options.onChange(); } catch { /* 重载失败由阅读页现有的错误路径显示 */ }
        if (stopped) return;
      }
    }
    handle = timers.set(tick, interval);
  };
  handle = timers.set(tick, interval);
  return () => { stopped = true; timers.clear(handle); };
}

/** 重新打开引擎时的起点：优先引擎最近上报的位置，其次开书时的进度。 */
export function reopeningLocator(reported: Locator | null, progress: { bookId: string; locator: Locator } | null, bookId: string): Locator | null {
  if (reported && reported.kind !== 'comic') return reported;
  return progress && progress.bookId === bookId && progress.locator.kind !== 'comic' ? progress.locator : null;
}
