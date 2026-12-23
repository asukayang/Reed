/** Pure Reader 数据契约，2026-12-10。v1兼容读取与v2完整藏书；类型不代替运行时验证。 */
export type BookFormat = 'epub' | 'txt' | 'pdf' | 'cbz' | 'folder';
export type BookHash = `sha256:${string}`; // 完整原文件 SHA-256；folder 为规范图片清单的 SHA-256
export type ReaderTheme = 'paper' | 'sepia' | 'sage' | 'dark';
export type TxtEncoding = 'utf-8' | 'gb18030' | 'big5' | 'utf-16le' | 'utf-16be';

export type EpubLocator = { kind: 'epub'; cfi: string };
export type PdfLocator = { kind: 'pdf'; pageIndex: number }; // 0基原始PDF页，不随缩放改变
export type TxtLocator = {
  kind: 'txt';
  utf16Offset: number; // 去BOM、统一LF后、未经Unicode正规化的全文；0基UTF-16 code unit
  encoding: TxtEncoding; // 必须与当前TextIndex匹配，禁止把另一解码结果的偏移直接套入
  textVersion: 1;
};
export type ComicLocator = {
  kind: 'comic';
  pageIndex: number; // 内部0基，界面显示+1
  pageName: string; // 归档中或图片目录内的相对路径，核对排序/内容是否改变
  withinPage: number; // [0,1]：内容视口顶边对应的原始未裁切图片Y / 原始图片高度；横向翻页为0
};
export type Locator = EpubLocator | TxtLocator | PdfLocator | ComicLocator;

type ProgressCommon = {
  schemaVersion: 1;
  bookHash: BookHash;
  percentage: number; // [0,1]，只展示，不能用max()合并
  updatedAt: string; // ISO8601 UTC；跨设备时钟不被假设完全一致
  deviceId: string; // 本次安装的稳定随机ID；重装使用新ID
  deviceName: string;
  sequence: number; // 本设备对该书递增；远端写入同设备旧序号不得替换新序号
};
export type ProgressSnapshot = ProgressCommon & (
  | { mediaType: 'ebook'; locator: EpubLocator | TxtLocator | PdfLocator }
  | { mediaType: 'comic'; locator: ComicLocator }
);

export interface Book {
  id: string; // 本机内部主键，不是跨设备身份
  contentHash: BookHash | null; // 计算中可为空；正式同步前必须完成
  title: string;
  author: string | null;
  mediaType: 'ebook' | 'comic';
  format: BookFormat;
  coverPath: string | null;
  seriesId: string | null;
  volumeIndex: number | null;
  addedAt: string;
  lastReadAt: string | null;
}
export interface Source {
  id: string;
  type: 'local_folder' | 'local_import' | 'webdav';
  name: string;
  endpointUrl: string | null; // 不内嵌用户名/密码
  rootPath: string;
  credentialRef: string | null; // Windows凭据库或iOS SecureStore的引用
}
export interface BookLocation {
  bookId: string;
  sourceId: string;
  sourceUri: string;
  localCachePath: string | null;
}
export interface LocalProgress {
  bookId: string;
  locator: Locator;
  percentage: number;
  updatedAt: string;
  sequence: number;
}
export interface Bookmark {
  id: string;
  bookId: string;
  locator: Locator;
  excerpt: string | null;
  note: string | null;
  color: string | null;
  createdAt: string;
}

export interface ComicPageMeta {
  pageIndex: number;
  entryName: string;
  epubSpineIndex?: number; // 图片型EPUB的原始spine序号；不按图片文件名排序
  compressedBytes: number | null; // 图片目录为null
  uncompressedBytes: number;
  width?: number; // 读图片头后才可知，不假设ZIP目录提供宽高
  height?: number;
}
export interface ResourceHandle {
  url: string; // 可被相应渲染容器加载的URL，不是裸Windows路径
  release(): Promise<void>; // 页面卸载/离开窗口时释放URL、资源引用；磁盘LRU另管
}
export interface TextChunk {
  text: string;
  utf16Start: number;
  nextUtf16Start: number; // 不在代理对中间切断，实际边界以返回值为准
}
export interface TextChapter { title: string; utf16Start: number; utf16End: number }
export interface TextIndex {
  encoding: TxtEncoding;
  textVersion: 1;
  totalUtf16Units: number;
  chapters: TextChapter[];
}
export interface ImportedFile { sourceUri: string; name: string; byteSize: number }
export interface FileAdapter {
  pickLocalFiles(): Promise<ImportedFile[]>;
  scanLocalFolder?(folderPath: string): Promise<ImportedFile[]>;
  computeContentHash(bookId: string): Promise<BookHash>; // 后台流式，不传整文件给JS
  readComicIndex(bookId: string): Promise<ComicPageMeta[]>;
  readComicPage(bookId: string, pageIndex: number): Promise<ResourceHandle>;
  getTextIndex(bookId: string, encodingOverride?: TextIndex['encoding']): Promise<TextIndex>;
  readTextChunk(bookId: string, utf16Start: number, maxUtf16Units: number): Promise<TextChunk>;
}
export interface StorageAdapter {
  listBooks(): Promise<Book[]>;
  saveProgress(progress: LocalProgress): Promise<void>;
  getProgress(bookId: string): Promise<LocalProgress | null>;
  addBookmark(bookmark: Bookmark): Promise<void>;
  removeBookmark(bookmarkId: string): Promise<void>;
  getBookmarks(bookId: string): Promise<Bookmark[]>;
}

/** foliate的DOM调用留在.web实现；iOS以后使用等价消息桥，不让RN视图树依赖DOM。 */
export type EbookBridgeCommand =
  | { type: 'open'; bookId: string; format: 'epub' | 'txt' | 'pdf' }
  | { type: 'goTo'; locator: EpubLocator | TxtLocator | PdfLocator }
  | { type: 'setAppearance'; theme: ReaderTheme; fontFamily: 'system' | 'serif' | 'kai' | 'sans' | 'sourceHan' | 'wenKai'; fontBold?: boolean; turnMode?: 'slide' | 'cover' | 'instant' | 'scrolled'; fontSize: number; lineHeight: number; layout: 'auto' | 'single' | 'double' | 'scrolled' }
  | { type: 'next' | 'previous' | 'close' };
export type EbookBridgeEvent =
  | { type: 'ready'; bookId: string }
  | { type: 'relocate'; bookId: string; locator: EpubLocator | TxtLocator | PdfLocator; percentage: number }
  | { type: 'error'; bookId: string; message: string };

/** WebDAV v1兼容路径：<同步根>/.pure-reader/sync/v1/books/<hexHash>/<deviceId>/<snapshotSequence>.json
 * 完整藏书v2：<同步根>/.pure-reader/reading-v2/<hash前2位>/<hexHash>/<deviceId>/<group>/<bucket>/<snapshotSequence>.json
 * group=floor((sequence-1)/65536)，bucket=floor((sequence-1)/256)%256。
 * hexHash = bookHash去掉sha256:前缀；不要把冒号写成本地Windows文件名。
 * 每个序号对应冻结后不再变化的字节；进度与书签共享设备快照，但进度sequence单独递增。
 * 远端JSON须做版本/格式/有限数值检查；这里的TS不能代替运行时解析。
 */
export type SyncedProgress = {
  percentage: number;
  updatedAt: string;
  sequence: number;
  context?: Record<string, number>; // v2已采纳的每设备进度修订；旧v1/空上下文允许省略
} & (
  | { mediaType: 'ebook'; locator: EpubLocator | TxtLocator | PdfLocator }
  | { mediaType: 'comic'; locator: ComicLocator }
);
export interface SyncedBookmark {
  id: string;
  locator: Locator;
  excerpt: string | null;
  note: string | null;
  color: string | null;
  createdAt: string;
}
export interface BookSyncSnapshot {
  schemaVersion: 1 | 2;
  bookHash: BookHash;
  deviceId: string;
  deviceName: string;
  snapshotSequence: number;
  generatedAt: string;
  progress: SyncedProgress | null;
  bookmarks: SyncedBookmark[]; // 仅该设备创建的完整集合，不回声广播其他设备的数据
  deletions: { id: string; deletedAt: string }[]; // 该设备发出的删除，可引用其他设备书签ID
}
