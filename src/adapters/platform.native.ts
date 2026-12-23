import { NativeModules, Platform } from 'react-native';
import { getReaderNative } from '../../modules/pure-reader-native';
import { createReaderClient } from './reader-client';
import { decodeNativeResult, nativeResourceUrls } from '../core/native-result';
import { configureDevelopmentAssets, parseDevelopmentVersion, resolveDevelopmentOrigin } from '../core/reader-development';
import type { ImportSelection, Locator, TxtEncoding } from '../core/types';

export const readerEnvironment: 'web' | 'native' = 'native';
// A missing native module is an initialization error, not an empty successful book library.
export const readerAvailable = () => true;
export { resourceUrl } from '../core/resource-url';
let initialization: Promise<void> | null = null;
let resourceBase = '';
// New Arch 下常量可能只在 getConstants() 里；两种形态取到同一个 scriptURL。
function metroScriptUrl(dev: boolean): unknown {
  if (!dev) return undefined;
  const source = (NativeModules as { SourceCode?: { scriptURL?: unknown; getConstants?: () => { scriptURL?: unknown } } }).SourceCode;
  return source?.scriptURL ?? source?.getConstants?.().scriptURL;
}
// 覆盖项只在开发构建读取；Release 或拿不到 Metro 地址时为 null，此时既不配置原生也不请求开发机。
// Android packages the matching PDF compatibility build even when using Metro.
const developmentOrigin = Platform.OS === 'android' ? null : resolveDevelopmentOrigin(
  __DEV__,
  metroScriptUrl(__DEV__),
  __DEV__ ? process.env.EXPO_PUBLIC_READER_DEV_ORIGIN : undefined,
);

export function initializeReaderPlatform(): Promise<void> {
  if (!initialization) {
    initialization = getReaderNative().initialize().then(async ({ resourceBaseUrl }) => {
      const url = new URL(resourceBaseUrl);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || !url.pathname.endsWith('/')) {
        throw new Error('原生阅读资源服务没有就绪');
      }
      resourceBase = url.href;
      if (__DEV__) await configureDevelopmentAssets(developmentOrigin, getReaderNative().configureDevelopmentAssets);
    }).catch(error => { initialization = null; throw error; });
  }
  return initialization;
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  await initializeReaderPlatform();
  const result = decodeNativeResult<T>(await getReaderNative().invoke(command, JSON.stringify(args ?? {})));
  return nativeResourceUrls(result, resourceBase);
}

export const readerPlatform = createReaderClient(invoke);
export function remapTxt(bookId: string, locator: Extract<Locator, {kind: 'txt'}>, encoding: TxtEncoding) {
  return invoke<number>('remap_txt', { bookId, locator, encoding });
}

export async function chooseFiles(directory = false): Promise<string[]> {
  await initializeReaderPlatform();
  return getReaderNative().pickDocuments(directory);
}

export async function chooseFileSelection(directory = false): Promise<ImportSelection> {
  await initializeReaderPlatform();
  const report = await getReaderNative().pickDocumentsWithReport(directory);
  await ensureReaderResources().catch(() => {}); // Never discard successfully copied files.
  return { paths: report.copied, errors: report.failed.map(item => ({ path: item.source, message: item.error })) };
}

export async function setReaderForeground(active: boolean): Promise<void> {
  await initializeReaderPlatform();
  await getReaderNative().setForeground(active);
  if (active) await ensureReaderResources();
}

let checking: Promise<void> | undefined;
export function ensureReaderResources(): Promise<void> {
  // A foreground event and multiple failed images may all observe the same dead socket.
  return checking ??= (async () => {
    await initializeReaderPlatform();
    const native = getReaderNative();
    if (!native.restartResources) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(getReaderAssetUrl('_reader-health'), { method: 'HEAD', signal: controller.signal });
      if (response.status === 204) return;
    } catch { /* The listener may have been invalidated while iOS suspended the app. */ }
    finally { clearTimeout(timeout); }
    await native.restartResources();
  })().finally(() => { checking = undefined; });
}

export async function subscribeReaderEvent(event: string, listener: () => void): Promise<() => void> {
  await initializeReaderPlatform();
  const subscription = getReaderNative().addListener('readerEvent', payload => {
    if (payload.name === event) listener();
  });
  return () => subscription.remove();
}

/** 开发机的阅读引擎版本号；没有开发来源（Release、没有 Metro 地址）或取不到时为 null。 */
export async function getReaderDevelopmentRevision(): Promise<string | null> {
  if (!developmentOrigin) return null;
  // 开发机断线时请求可能一直挂着，超时放弃这一轮，轮询继续。
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    const response = await fetch(`${developmentOrigin}/__reader_dev/version`, { signal: controller.signal });
    return response.ok ? parseDevelopmentVersion(await response.json()) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function getReaderAssetUrl(path: string): string {
  if (!resourceBase) throw new Error('原生阅读模块尚未初始化');
  const url = new URL(path, resourceBase);
  if (!url.href.startsWith(resourceBase)) throw new Error('无效的阅读资源路径');
  return url.href;
}
