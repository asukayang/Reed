import type { CloudState, Locator } from './types';

/* WebDAV 取书与阅读记录同步的 TypeScript 契约。仅类型 + 纯函数，不含真实服务。
 * IPC 命令名 snake_case、参数 camelCase，与 desktop adapter 一一对应；后端 Rust 并行落代码。 */

export interface DavSource {
  id: string;
  name: string;
  endpointUrl: string;
  username: string;
  rootPath: string;
  hasPassword: boolean;
}

export interface SaveDavSource {
  id: string | null; // null = 新建；编辑已有源时传原 id
  name: string;
  endpointUrl: string;
  username: string;
  rootPath: string;
  password: string | null; // null = 保留已有凭据
}

export interface DavEntry {
  name: string;
  path: string; // 相对 endpoint、可带 /，已解码；调用 IPC 时不再自行 encode
  isDirectory: boolean;
  byteSize: number | null;
  etag: string | null;
}

export type DownloadStatus = 'queued' | 'downloading' | 'indexing' | 'completed' | 'failed' | 'cancelled';

export interface DownloadTask {
  id: string;
  sourceId: string;
  remotePath: string;
  name: string;
  isDirectory: boolean;
  status: DownloadStatus;
  downloadedBytes: number;
  totalBytes: number | null;
  bookId: string | null;
  error: string | null;
}

export interface BookCache {
  bookId: string;
  cached: boolean;
  hasRemote: boolean;
}

export interface SyncTarget {
  sourceId: string;
  rootPath: string;
}

export type SyncState = 'disabled' | 'pending' | 'syncing' | 'synced' | 'error';

export interface SyncStatus {
  target: SyncTarget | null;
  state: SyncState;
  pendingCount: number;
  lastSuccessAt: string | null;
  error: string | null;
}

export interface SyncCandidate {
  deviceId: string;
  deviceName: string;
  sequence: number; // 进度序号，不是快照序号
  locator: Locator;
  percentage: number;
  updatedAt: string;
  autoResume: boolean; // 唯一有效位置/正常因果接力：用户未翻页前可自动采纳
}

export interface LibraryStatus {
  enabled: boolean;
  syncing: boolean;
  sourceId: string | null;
  rootPath: string | null;
  pendingUploads: number;
  failedUploads: number;
  remoteCount: number;
  localCount: number;
  scanState: 'idle' | 'running' | 'complete' | 'error';
  scannedCount: number;
  lastSuccessAt: string | null;
  error: string | null;
}

export const DAV_EVENTS = {
  downloadsChanged: 'reader:downloads-changed',
  syncChanged: 'reader:sync-changed',
  bookmarksChanged: 'reader:bookmarks-changed',
  libraryChanged: 'reader:library-changed',
} as const;

const BOOK_EXTENSIONS = ['epub', 'txt', 'pdf', 'cbz', 'zip'];

/** 是否可作为单文件书籍下载（图片目录走“作为漫画下载”）。 */
export function isDownloadableFile(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return BOOK_EXTENSIONS.includes(ext);
}

const WITHIN_PAGE_EPSILON = 1e-4;

/** 定位相等判断（去重用，严格比较）。
 *  漫画比较页索引 + 页名 + 页内比例：条漫同一页不同滚动位置不能视为同一位置。 */
export function sameLocator(a: Locator | null | undefined, b: Locator | null | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'epub': return b.kind === 'epub' && a.cfi === b.cfi;
    case 'pdf': return b.kind === 'pdf' && a.pageIndex === b.pageIndex;
    case 'txt':
      return b.kind === 'txt' && a.utf16Offset === b.utf16Offset
        && a.encoding === b.encoding && a.textVersion === b.textVersion;
    case 'comic':
      return b.kind === 'comic' && a.pageIndex === b.pageIndex && a.pageName === b.pageName
        && Math.abs(a.withinPage - b.withinPage) < WITHIN_PAGE_EPSILON;
  }
}

/** 接受候选后判断阅读器是否实际到达目标定位。
 *  - EPUB/PDF 严格比较：PDF 越界会被引擎夹取到别的页，不能据此算跳转成功。
 *  - TXT 比较编码、文本版本及精确偏移；无效 surrogate 中间位置由 native 预览拒绝。
 *  - 漫画比较页索引 + 页名 + 页内比例（条漫滚动位置）。 */
export function reachedTarget(target: Locator, reported: Locator): boolean {
  if (target.kind !== reported.kind) return false;
  switch (target.kind) {
    case 'epub': return reported.kind === 'epub' && target.cfi === reported.cfi;
    case 'pdf': return reported.kind === 'pdf' && target.pageIndex === reported.pageIndex;
    case 'txt':
      return reported.kind === 'txt' && target.encoding === reported.encoding
        && target.textVersion === reported.textVersion
        && reported.utf16Offset === target.utf16Offset;
    case 'comic':
      return reported.kind === 'comic' && target.pageIndex === reported.pageIndex
        && target.pageName === reported.pageName
        && Math.abs(target.withinPage - reported.withinPage) < WITHIN_PAGE_EPSILON;
  }
}

/** 用于同步候选提示的可读位置描述。 */
export function locatorLabel(locator: Locator): string {
  switch (locator.kind) {
    case 'epub': return 'EPUB 定位';
    case 'pdf': return `PDF · 第 ${locator.pageIndex + 1} 页`;
    case 'txt': return `${locator.encoding.toUpperCase()} · 字符 ${locator.utf16Offset}`;
    case 'comic': return `第 ${locator.pageIndex + 1} 页`;
  }
}

/** 字节数的人类可读展示（下载任务进度）。 */
export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '未知';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes;
  let unit = -1;
  do { value /= 1024; unit++; } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

/** 藏书正文状态独立于阅读进度；传输量未知时保留 null。 */
export type CloudBadge =
  | { kind: 'cloud' | 'ready' | 'uploadPending' | 'local' }
  | { kind: 'uploading' | 'downloading'; progress: number | null }
  | { kind: 'error'; direction: 'upload' | 'download'; error: string | null };

const bodyProgress = (value: number | null) => value !== null && Number.isFinite(value)
  ? Math.max(0, Math.min(1, value)) : null;

export function cloudBadge(cloud: CloudState | undefined): CloudBadge {
  if (!cloud) return { kind: 'local' };
  switch (cloud.state) {
    case 'cloud': return { kind: 'cloud' };
    case 'downloading': return { kind: 'downloading', progress: bodyProgress(cloud.progress) };
    case 'ready': return { kind: 'ready' };
    case 'uploadPending': return { kind: 'uploadPending' };
    case 'uploading': return { kind: 'uploading', progress: bodyProgress(cloud.progress) };
    case 'error': return { kind: 'error', direction: cloud.localAvailable ? 'upload' : 'download', error: cloud.error };
    case 'local': return { kind: 'local' };
  }
}

export function cloudBadgeLabel(badge: CloudBadge): string {
  switch (badge.kind) {
    case 'cloud': return '云端 · 未下载';
    case 'ready': return '藏书已同步';
    case 'uploadPending': return '待同步';
    case 'uploading': return '上传中';
    case 'downloading': return '下载中';
    case 'error': return badge.direction === 'upload' ? '上传失败' : '下载失败';
    case 'local': return '仅本机';
  }
}

/** 自动续读判据：恰有一个候选且后端标记 autoResume（唯一有效位置 / 正常因果接力）时返回该候选；
 *  存在多个并发候选（真正冲突）或没有候选时返回 null，保留候选按钮让用户选择。 */
export function autoResumeCandidate(candidates: SyncCandidate[] | null | undefined): SyncCandidate | null {
  if (!candidates || candidates.length !== 1) return null;
  return candidates[0].autoResume ? candidates[0] : null;
}
