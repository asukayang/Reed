import { create } from 'zustand';
import { readerPlatform as desktop, readerAvailable as desktopAvailable, readerEnvironment, initializeReaderPlatform, subscribeReaderEvent } from '../adapters/platform';
import { DAV_EVENTS, type DavEntry, type DavSource, type DownloadTask, type LibraryStatus, type SaveDavSource, type SyncStatus, type SyncTarget } from '../core/webdav-types';
import { useReaderStore } from './reader';

interface DavState {
  ready: boolean;
  sources: DavSource[];
  downloads: DownloadTask[];
  sync: SyncStatus | null;
  library: LibraryStatus | null;
  error: string | null;
  initialize(): Promise<void>;
  refreshSources(): Promise<void>;
  refreshDownloads(): Promise<void>;
  refreshSync(): Promise<void>;
  refreshLibrary(): Promise<void>;
  checkSync(): Promise<void>;
  saveSource(source: SaveDavSource): Promise<DavSource>;
  removeSource(sourceId: string): Promise<void>;
  testSource(sourceId: string): Promise<void>;
  browse(sourceId: string, path: string): Promise<DavEntry[]>;
  startDownload(sourceId: string, path: string, isDirectory: boolean): Promise<void>;
  cancelDownload(taskId: string): Promise<void>;
  retryDownload(taskId: string): Promise<void>;
  clearCache(bookId: string): Promise<void>;
  setSyncTarget(target: SyncTarget | null): Promise<void>;
  syncNow(): Promise<void>;
  setLibraryEnabled(enabled: boolean): Promise<void>;
  syncLibrary(): Promise<void>;
  removeLibraryBook(bookId: string): Promise<void>;
  dismissError(): void;
}

let initialized: Promise<void> | null = null;
let eventSetup = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let libraryPollTimer: ReturnType<typeof setInterval> | null = null;
// 已见过的 completed 下载任务 id：只有“新完成”才刷新书架，历史 completed 不每次轮询刷全库。
let knownCompleted = new Set<string>();

async function setupEvents() {
  if (eventSetup || !desktopAvailable()) return;
  eventSetup = true;
  try {
    const store = () => useDavStore.getState();
    // 事件 payload 可空，收到一律回读；不依赖事件携带的载荷。
    await Promise.all([
      subscribeReaderEvent(DAV_EVENTS.downloadsChanged, () => { void store().refreshDownloads(); }),
      subscribeReaderEvent(DAV_EVENTS.syncChanged, () => { void store().refreshSync(); }),
      subscribeReaderEvent(DAV_EVENTS.bookmarksChanged, () => { void store().refreshSync(); }),
      subscribeReaderEvent(DAV_EVENTS.libraryChanged, () => {
        // 书目/云端状态变化：刷新书架与藏书同步状态。
        void useReaderStore.getState().refresh();
        void store().refreshLibrary();
      }),
    ]);
  } catch {
    // 事件不可用时退化为低频轮询。
  }
}

function startPolling() {
  if (pollTimer || libraryPollTimer || !desktopAvailable() || readerEnvironment === 'native') return;
  pollTimer = setInterval(() => {
    const state = useDavStore.getState();
    if (!state.ready) return;
    void state.refreshDownloads();
    void state.refreshSync();
  }, 15000);
  // 藏书书架以 reader:library-changed 事件驱动，低频轮询只作兜底（事件不可用 / 极端丢事件）。
  libraryPollTimer = setInterval(() => {
    const state = useDavStore.getState();
    if (!state.ready) return;
    void useReaderStore.getState().refresh();
    void state.refreshLibrary();
  }, 60000);
}

export const useDavStore = create<DavState>((set, get) => ({
  ready: false,
  sources: [],
  downloads: [],
  sync: null,
  library: null,
  error: null,

  async initialize() {
    if (initialized) return initialized;
    initialized = (async () => {
      if (!desktopAvailable()) { set({ ready: true }); return; }
      try {
        await initializeReaderPlatform();
        await setupEvents();
        startPolling();
        const [sources, downloads, sync, library] = await Promise.all([
          desktop.listDavSources(),
          desktop.listDownloads(),
          desktop.getSyncStatus(),
          desktop.getLibraryStatus(),
        ]);
        knownCompleted = new Set(downloads.filter(task => task.status === 'completed').map(task => task.id));
        set({ sources, downloads, sync, library, ready: true, error: null });
      } catch (error) {
        set({ ready: true, error: String(error) });
      }
    })();
    return initialized;
  },

  async refreshSources() {
    if (!desktopAvailable()) return;
    try { set({ sources: await desktop.listDavSources() }); }
    catch (error) { set({ error: String(error) }); }
  },

  async refreshDownloads() {
    if (!desktopAvailable()) return;
    try {
      const downloads = await desktop.listDownloads();
      const prev = knownCompleted;
      knownCompleted = new Set(downloads.filter(task => task.status === 'completed').map(task => task.id));
      set({ downloads });
      // 仅“新完成”的下载任务会新增/合并书架书籍，才同步刷新书架；历史 completed 不每次刷全库。
      const newlyCompleted = downloads.some(task => task.status === 'completed' && !prev.has(task.id));
      const transferring = readerEnvironment === 'native' && downloads.some(task =>
        task.status === 'downloading' || task.status === 'indexing' || task.status === 'queued');
      if (newlyCompleted || transferring) void useReaderStore.getState().refresh();
    }
    catch (error) { set({ error: String(error) }); }
  },

  async refreshSync() {
    if (!desktopAvailable()) return;
    try { set({ sync: await desktop.getSyncStatus() }); }
    catch (error) { set({ error: String(error) }); }
  },

  async refreshLibrary() {
    if (!desktopAvailable()) return;
    try { set({ library: await desktop.getLibraryStatus() }); }
    catch (error) { set({ error: String(error) }); }
  },

  async checkSync() {
    if (!desktopAvailable()) return;
    await Promise.all([get().refreshSync(), get().refreshDownloads(), get().refreshLibrary()]);
  },

  async saveSource(source) {
    const saved = await desktop.saveDavSource(source);
    await get().refreshSources();
    return saved;
  },

  async removeSource(sourceId) {
    await desktop.removeDavSource(sourceId);
    await Promise.all([get().refreshSources(), get().refreshSync()]);
  },

  async testSource(sourceId) {
    await desktop.testDavSource(sourceId);
  },

  async browse(sourceId, path) {
    return desktop.browseDav(sourceId, path);
  },

  async startDownload(sourceId, path, isDirectory) {
    await desktop.startDownload(sourceId, path, isDirectory);
    await get().refreshDownloads();
  },

  async cancelDownload(taskId) {
    await desktop.cancelDownload(taskId);
    await get().refreshDownloads();
  },

  async retryDownload(taskId) {
    await desktop.retryDownload(taskId);
    await get().refreshDownloads();
  },

  async clearCache(bookId) {
    await desktop.clearBookCache(bookId);
  },

  async setSyncTarget(target) {
    set({ sync: await desktop.setSyncTarget(target) });
  },

  async syncNow() {
    set({ sync: await desktop.syncNow() });
  },

  async setLibraryEnabled(enabled) {
    set({ library: await desktop.setLibraryEnabled(enabled) });
  },

  async syncLibrary() {
    set({ library: await desktop.syncLibrary() });
  },

  async removeLibraryBook(bookId) {
    await desktop.removeLibraryBook(bookId);
    await Promise.all([get().refreshLibrary(), useReaderStore.getState().refresh()]);
  },

  dismissError() { set({ error: null }); },
}));
