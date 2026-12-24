import { call } from '../Core';

interface DavSource {
  id: string;
  name: string;
  endpointUrl: string;
  username: string;
  rootPath: string;
  hasPassword: boolean;
}

interface SaveDavSource {
  id: string | null;
  name: string;
  endpointUrl: string;
  username: string;
  rootPath: string;
  password: string | null;
}

interface DavEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  byteSize: number | null;
  etag: string | null;
}

interface DownloadTask {
  id: string;
  sourceId: string;
  remotePath: string;
  name: string;
  isDirectory: boolean;
  status: string;
  downloadedBytes: number;
  totalBytes: number | null;
  bookId: string | null;
  error: string | null;
}

interface BookCache {
  bookId: string;
  cached: boolean;
  hasRemote: boolean;
}

interface SyncTarget {
  sourceId: string;
  rootPath: string;
}

interface SyncStatus {
  target: SyncTarget | null;
  state: string;
  pendingCount: number;
  lastSuccessAt: string | null;
  error: string | null;
}

interface LibraryStatus {
  enabled: boolean;
  syncing: boolean;
  sourceId: string | null;
  rootPath: string | null;
  pendingUploads: number;
  failedUploads: number;
  remoteCount: number;
  localCount: number;
  scanState: string;
  scannedCount: number;
  lastSuccessAt: string | null;
  error: string | null;
}

interface SourceTest {
  sourceId: string;
  status: string;
  message: string;
}

interface CacheItem {
  bookId: string;
  cached: boolean;
  hasRemote: boolean;
}

interface Crumb {
  label: string;
  path: string;
}

interface SaveSourceArgs {
  source: SaveDavSource;
}

interface SourceIdArgs {
  sourceId: string;
}

interface BrowseArgs {
  sourceId: string;
  path: string;
}

interface StartDownloadArgs {
  sourceId: string;
  path: string;
  isDirectory: boolean;
}

interface TaskIdArgs {
  taskId: string;
}

interface BookIdArgs {
  bookId: string;
}

interface SyncTargetArgs {
  target: SyncTarget | null;
}

interface EnabledArgs {
  enabled: boolean;
}

interface Palette {
  bg: string;
  card: string;
  fill: string;
  ink: string;
  muted: string;
  faint: string;
  accent: string;
  onAccent: string;
  soft: string;
  line: string;
  danger: string;
  dangerSoft: string;
  shadow: string;
  track: string;
  overlay: string;
}

function palette(dark: boolean): Palette {
  if (dark) {
    const darkPalette: Palette = {
      bg: '#151517',
      card: '#242427',
      fill: '#303034',
      ink: '#F6F4EE',
      muted: '#B6B3AF',
      faint: '#858287',
      accent: '#F3A27C',
      onAccent: '#151517',
      soft: '#50372D',
      line: '#20FFFFFF',
      danger: '#FF9489',
      dangerSoft: '#26FF9489',
      shadow: '#40000000',
      track: '#40FFFFFF',
      overlay: '#99000000'
    };
    return darkPalette;
  }
  const lightPalette: Palette = {
    bg: '#FAF9F6',
    card: '#FFFFFF',
    fill: '#EFEDE8',
    ink: '#211F1C',
    muted: '#706C65',
    faint: '#A39E96',
    accent: '#AA482C',
    onAccent: '#FFFFFF',
    soft: '#F8E7DE',
    line: '#24827668',
    danger: '#B43228',
    dangerSoft: '#14B43228',
    shadow: '#0A352513',
    track: '#33948875',
    overlay: '#66141310'
  };
  return lightPalette;
}

function errorText(err: Error): string {
  if (err && err.message) return err.message;
  return '操作失败';
}

function normalizePath(path: string): string {
  return path.replace(/\/+$/, '');
}

function parentPath(path: string): string {
  const trimmed: string = normalizePath(path);
  const index: number = trimmed.lastIndexOf('/');
  if (index < 0) return '';
  return trimmed.substring(0, index);
}

function containsValue(items: string[], value: string): boolean {
  for (const item of items) {
    if (item === value) return true;
  }
  return false;
}

function addValue(items: string[], value: string): string[] {
  const next: string[] = [];
  for (const item of items) {
    next.push(item);
  }
  if (!containsValue(next, value)) next.push(value);
  return next;
}

function removeValue(items: string[], value: string): string[] {
  const next: string[] = [];
  for (const item of items) {
    if (item !== value) next.push(item);
  }
  return next;
}

function pad2(value: number): string {
  return value < 10 ? '0' + value : '' + value;
}

function formatShortTime(iso: string | null): string {
  if (!iso) return '';
  const date: Date = new Date(iso);
  const time: number = date.getTime();
  if (Number.isNaN(time)) return '';
  const diff: number = Date.now() - time;
  if (diff >= 0 && diff < 60000) return '刚刚';
  if (diff >= 60000 && diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  const now: Date = new Date();
  const clock: string = pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  if (date.toDateString() === now.toDateString()) return clock;
  return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + clock;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return Math.floor(bytes) + ' B';
  const units: string[] = ['KB', 'MB', 'GB'];
  let value: number = bytes;
  let unit: number = -1;
  do {
    value = value / 1024;
    unit++;
  } while (value >= 1024 && unit < units.length - 1);
  return value.toFixed(value >= 100 ? 0 : 1) + ' ' + units[unit];
}

function hostLabel(endpointUrl: string): string {
  let text: string = endpointUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const queryIndex: number = text.indexOf('?');
  if (queryIndex >= 0) text = text.substring(0, queryIndex);
  const slashIndex: number = text.indexOf('/');
  let host: string = slashIndex >= 0 ? text.substring(0, slashIndex) : text;
  const atIndex: number = host.lastIndexOf('@');
  if (atIndex >= 0) host = host.substring(atIndex + 1);
  return host.replace(/\/+$/, '');
}

function isDownloadableName(name: string): boolean {
  const dot: number = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  const ext: string = name.substring(dot + 1).toLowerCase();
  const exts: string[] = ['epub', 'txt', 'pdf', 'cbz', 'zip'];
  return exts.indexOf(ext) >= 0;
}

function statusLabel(status: string): string {
  if (status === 'queued') return '排队中';
  if (status === 'downloading') return '正在下载';
  if (status === 'indexing') return '校验中';
  if (status === 'completed') return '已完成';
  if (status === 'failed') return '下载失败';
  if (status === 'cancelled') return '已取消';
  return status;
}

function syncStateLabel(state: string): string {
  if (state === 'disabled') return '未启用';
  if (state === 'pending') return '待同步';
  if (state === 'syncing') return '同步中';
  if (state === 'synced') return '已同步';
  if (state === 'error') return '失败';
  return '未设置';
}

function scanStateLabel(state: string): string {
  if (state === 'idle') return '待扫描';
  if (state === 'running') return '扫描中';
  if (state === 'complete') return '扫描完成';
  if (state === 'error') return '扫描失败';
  return '待扫描';
}

function isActiveStatus(status: string): boolean {
  return status === 'queued' || status === 'downloading' || status === 'indexing';
}

function taskPriority(status: string): number {
  if (isActiveStatus(status)) return 0;
  if (status === 'failed' || status === 'cancelled') return 1;
  return 2;
}

function taskPercent(task: DownloadTask): number {
  if (task.totalBytes === null || task.totalBytes <= 0) return -1;
  const raw: number = Math.round((task.downloadedBytes / task.totalBytes) * 100);
  return Math.min(100, Math.max(0, raw));
}

function progressFillWidth(percent: number): string {
  if (percent < 0) return '28%';
  return Math.max(2, percent) + '%';
}

function buildCrumbs(rootPath: string, currentPath: string): Crumb[] {
  const root: string = normalizePath(rootPath);
  const current: string = normalizePath(currentPath);
  const rootParts: string[] = root.split('/').filter((part: string) => part !== '');
  const rootLabel: string = rootParts.length > 0 ? rootParts[rootParts.length - 1] : '根目录';
  const first: Crumb = { label: rootLabel, path: rootPath };
  const crumbs: Crumb[] = [first];
  if (current === '' || current === root) return crumbs;
  let rest: string = current;
  if (root !== '' && (current === root || current.startsWith(root + '/'))) {
    rest = current.substring(root.length);
  }
  const leadingSlash: boolean = current.startsWith('/');
  const segments: string[] = rest.split('/').filter((part: string) => part !== '');
  for (let i = 0; i < segments.length; i++) {
    const joined: string = segments.slice(0, i + 1).join('/');
    let target: string = '';
    if (root !== '') target = root + '/' + joined;
    else if (leadingSlash) target = '/' + joined;
    else target = joined;
    const crumb: Crumb = { label: segments[i], path: target };
    crumbs.push(crumb);
  }
  return crumbs;
}

@Component
export struct Sources {
  @Prop dark: boolean = false;
  @Prop @Watch('onWideChange') wide: boolean = false;
  @Prop @Watch('back') backTick: number = 0;
  onDepth: (v: boolean) => void = (v: boolean) => {};

  @State sources: DavSource[] = [];
  @State downloads: DownloadTask[] = [];
  @State syncStatus: SyncStatus | null = null;
  @State libraryStatus: LibraryStatus | null = null;
  @State loaded: boolean = false;
  @State actionError: string = '';
  @State sourceTests: SourceTest[] = [];
  @State cacheItems: CacheItem[] = [];

  @State view: string = 'main';
  @State selectedSourceId: string = '';
  @State navSourceId: string = '';
  @State navPath: string = '';
  @State userPicked: boolean = false;
  @State browserEntries: DavEntry[] = [];
  @State browserLoading: boolean = false;
  @State browseError: string = '';
  @State browserActionError: string = '';
  @State busyEntryPath: string = '';
  @State busyTaskIds: string[] = [];
  @State clearingBookIds: string[] = [];

  @State syncingNow: boolean = false;
  @State retryingRecord: boolean = false;
  @State retryingLibrary: boolean = false;
  @State togglingLibrary: boolean = false;

  @State editorOpen: boolean = false;
  @State editingId: string = '';
  @State formName: string = '';
  @State formEndpoint: string = '';
  @State formUsername: string = '';
  @State formPassword: string = '';
  @State formRootPath: string = '';
  @State origEndpoint: string = '';
  @State origUsername: string = '';
  @State origRootPath: string = '';
  @State formBusy: boolean = false;
  @State formTesting: boolean = false;
  @State formRemoving: boolean = false;
  @State formError: string = '';
  @State formTestState: string = '';

  @State targetOpen: boolean = false;
  @State targetSourceId: string = '';
  @State targetRootPath: string = '';
  @State targetBusy: boolean = false;
  @State targetError: string = '';

  private timerId: number = -1;
  private tickCount: number = 0;
  private tickBusy: boolean = false;
  private alive: boolean = true;
  private browserToken: number = 0;
  private scroller: Scroller = new Scroller();
  private browserScroller: Scroller = new Scroller();
  private queueY: number = 0;
  private queueYReady: boolean = false;
  private pendingQueueScroll: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.updateDepth();
    this.refreshAll();
    this.timerId = setInterval(() => {
      this.tick();
    }, 1200);
  }

  aboutToDisappear(): void {
    this.alive = false;
    if (this.timerId >= 0) {
      clearInterval(this.timerId);
      this.timerId = -1;
    }
    this.browserToken++;
  }

  onWideChange(propName: string): void {
    if (this.wide) {
      if (this.loaded) {
        this.ensureSelection();
        if (this.selectedSourceId !== '') this.loadBrowser();
      }
    } else if (this.view === 'main' && this.userPicked && this.selectedSourceId !== '') {
      this.view = 'browser';
    }
    this.updateDepth();
  }

  back(propName: string): void {
    if (this.editorOpen) {
      if (!this.formAnyBusy()) this.closeEditor();
      return;
    }
    if (this.targetOpen) {
      if (!this.targetBusy) this.closeTargetSheet();
      return;
    }
    if (!this.wide && this.view === 'browser') {
      this.browserBack();
      return;
    }
    this.updateDepth();
  }

  private updateDepth(): void {
    const intercept: boolean = this.editorOpen || this.targetOpen || (!this.wide && this.view === 'browser');
    this.onDepth(intercept);
  }

  private tone(): Palette {
    return palette(this.dark);
  }

  private async refreshAll(): Promise<void> {
    try {
      const sources: DavSource[] = await call<DavSource[]>('list_dav_sources');
      this.sources = sources;
      this.pruneSourceTests();
      await this.refreshRuntime();
      this.loaded = true;
      this.ensureSelection();
      if (this.selectedSourceId !== '' && (this.wide || this.view === 'browser')) {
        if (!this.alive) return;
        this.loadBrowser();
      }
    } catch (err) {
      this.loaded = true;
      this.actionError = errorText(err as Error);
    }
    this.updateDepth();
  }

  private async refreshRuntime(): Promise<void> {
    const downloads: DownloadTask[] = await call<DownloadTask[]>('list_downloads');
    const sync: SyncStatus = await call<SyncStatus>('get_sync_status');
    const library: LibraryStatus = await call<LibraryStatus>('get_library_status');
    this.downloads = downloads;
    this.syncStatus = sync;
    this.libraryStatus = library;
    await this.loadMissingCaches();
  }

  private hasOngoingWork(): boolean {
    if (this.syncingNow || this.retryingRecord || this.retryingLibrary || this.busyEntryPath !== '' ||
      this.busyTaskIds.length > 0 || this.clearingBookIds.length > 0) return true;
    for (const task of this.downloads) {
      if (isActiveStatus(task.status)) return true;
    }
    if (this.libraryStatus !== null &&
      (this.libraryStatus.syncing || this.libraryStatus.scanState === 'running')) return true;
    if (this.syncStatus !== null &&
      (this.syncStatus.state === 'syncing' || this.syncStatus.state === 'pending')) return true;
    return false;
  }

  private async tick(): Promise<void> {
    if (this.tickBusy || !this.alive) return;
    this.tickCount++;
    if (!this.hasOngoingWork() && this.tickCount % 4 !== 0) return;
    this.tickBusy = true;
    try {
      const downloads: DownloadTask[] = await call<DownloadTask[]>('list_downloads');
      const sync: SyncStatus = await call<SyncStatus>('get_sync_status');
      const library: LibraryStatus = await call<LibraryStatus>('get_library_status');
      if (!this.alive) return;
      if (JSON.stringify(downloads) !== JSON.stringify(this.downloads)) this.downloads = downloads;
      if (this.syncStatus === null || JSON.stringify(sync) !== JSON.stringify(this.syncStatus)) this.syncStatus = sync;
      if (this.libraryStatus === null || JSON.stringify(library) !== JSON.stringify(this.libraryStatus)) this.libraryStatus = library;
      await this.loadMissingCaches();
    } catch (err) {
      // 轮询失败保留上一次状态，下一次再试。
    } finally {
      this.tickBusy = false;
    }
  }

  private hasCacheItem(bookId: string): boolean {
    for (const item of this.cacheItems) {
      if (item.bookId === bookId) return true;
    }
    return false;
  }

  private cacheFor(bookId: string): CacheItem | null {
    if (bookId === '') return null;
    for (const item of this.cacheItems) {
      if (item.bookId === bookId) return item;
    }
    return null;
  }

  private upsertCache(cache: BookCache): void {
    const item: CacheItem = { bookId: cache.bookId, cached: cache.cached, hasRemote: cache.hasRemote };
    const next: CacheItem[] = [];
    let found: boolean = false;
    for (const existing of this.cacheItems) {
      if (existing.bookId === cache.bookId) {
        next.push(item);
        found = true;
      } else {
        next.push(existing);
      }
    }
    if (!found) next.push(item);
    this.cacheItems = next;
  }

  private async loadMissingCaches(): Promise<void> {
    const ids: string[] = [];
    for (const task of this.downloads) {
      if (task.status === 'completed' && task.bookId !== null && task.bookId !== '') {
        if (!this.hasCacheItem(task.bookId) && !containsValue(ids, task.bookId)) ids.push(task.bookId);
      }
    }
    for (const bookId of ids) {
      if (!this.alive) return;
      const args: BookIdArgs = { bookId: bookId };
      try {
        const cache: BookCache = await call<BookCache>('get_book_cache', args);
        this.upsertCache(cache);
      } catch (err) {
        // 缓存状态按需读取，失败不影响下载记录展示。
      }
    }
  }

  private findSource(id: string): DavSource | null {
    for (const source of this.sources) {
      if (source.id === id) return source;
    }
    return null;
  }

  private selectedSource(): DavSource | null {
    if (this.selectedSourceId === '') return null;
    return this.findSource(this.selectedSourceId);
  }

  private selectedSourceName(): string {
    const source: DavSource | null = this.selectedSource();
    return source !== null ? source.name : '远程目录';
  }

  private targetName(): string {
    const status: SyncStatus | null = this.syncStatus;
    if (status === null || status.target === null) return '';
    const target: SyncTarget = status.target;
    const source: DavSource | null = this.findSource(target.sourceId);
    return source !== null ? source.name : target.sourceId;
  }

  private ensureSelection(): void {
    let exists: boolean = false;
    for (const source of this.sources) {
      if (source.id === this.selectedSourceId) exists = true;
    }
    if (exists) return;
    this.browserEntries = [];
    this.browseError = '';
    this.browserActionError = '';
    if (this.wide && this.sources.length > 0) {
      const first: DavSource = this.sources[0];
      this.selectedSourceId = first.id;
      this.navSourceId = first.id;
      this.navPath = first.rootPath;
    } else {
      this.selectedSourceId = '';
      this.navSourceId = '';
      this.navPath = '';
      if (!this.wide) this.view = 'main';
    }
  }

  private selectSource(id: string): void {
    const source: DavSource | null = this.findSource(id);
    if (source === null) return;
    const changed: boolean = this.selectedSourceId !== id;
    this.selectedSourceId = id;
    this.userPicked = true;
    if (changed || this.navSourceId !== id) {
      this.navSourceId = id;
      this.navPath = source.rootPath;
      this.browserEntries = [];
      this.browseError = '';
      this.browserActionError = '';
      this.resetBrowserScroll();
    }
    if (!this.wide) this.view = 'browser';
    this.updateDepth();
    this.loadBrowser();
  }

  private testFor(sourceId: string): SourceTest | null {
    for (const test of this.sourceTests) {
      if (test.sourceId === sourceId) return test;
    }
    return null;
  }

  private setSourceTest(sourceId: string, status: string, message: string): void {
    const item: SourceTest = { sourceId: sourceId, status: status, message: message };
    const next: SourceTest[] = [];
    let found: boolean = false;
    for (const test of this.sourceTests) {
      if (test.sourceId === sourceId) {
        next.push(item);
        found = true;
      } else {
        next.push(test);
      }
    }
    if (!found) next.push(item);
    this.sourceTests = next;
  }

  private clearSourceTest(sourceId: string): void {
    const next: SourceTest[] = [];
    for (const test of this.sourceTests) {
      if (test.sourceId !== sourceId) next.push(test);
    }
    this.sourceTests = next;
  }

  private pruneSourceTests(): void {
    const next: SourceTest[] = [];
    for (const test of this.sourceTests) {
      if (this.findSource(test.sourceId) !== null) next.push(test);
    }
    this.sourceTests = next;
  }

  private sourceSubtitle(source: DavSource): string {
    const base: string = source.rootPath !== '' ? source.rootPath : hostLabel(source.endpointUrl);
    const test: SourceTest | null = this.testFor(source.id);
    if (test === null) return base;
    if (test.status === 'ok') return base !== '' ? base + ' · 连接正常' : '连接正常';
    return test.message !== '' ? test.message : '无法连接，请检查服务地址。';
  }

  private sourceSubtitleDanger(source: DavSource): boolean {
    const test: SourceTest | null = this.testFor(source.id);
    return test !== null && test.status === 'error';
  }

  private openAdd(): void {
    this.editingId = '';
    this.formName = '';
    this.formEndpoint = '';
    this.formUsername = '';
    this.formPassword = '';
    this.formRootPath = '';
    this.origEndpoint = '';
    this.origUsername = '';
    this.origRootPath = '';
    this.formError = '';
    this.formTestState = '';
    this.formBusy = false;
    this.formTesting = false;
    this.formRemoving = false;
    this.editorOpen = true;
    this.updateDepth();
  }

  private openEditById(id: string): void {
    const source: DavSource | null = this.findSource(id);
    if (source === null) return;
    this.editingId = source.id;
    this.formName = source.name;
    this.formEndpoint = source.endpointUrl;
    this.formUsername = source.username;
    this.formPassword = '';
    this.formRootPath = source.rootPath;
    this.origEndpoint = source.endpointUrl;
    this.origUsername = source.username;
    this.origRootPath = source.rootPath;
    this.formError = '';
    this.formTestState = '';
    this.formBusy = false;
    this.formTesting = false;
    this.formRemoving = false;
    this.editorOpen = true;
    this.updateDepth();
  }

  private closeEditor(): void {
    if (this.formAnyBusy()) return;
    this.editorOpen = false;
    this.formError = '';
    this.formTestState = '';
    this.updateDepth();
  }

  private formAnyBusy(): boolean {
    return this.formBusy || this.formTesting || this.formRemoving;
  }

  private formDirtyConnection(): boolean {
    return this.formEndpoint !== this.origEndpoint || this.formUsername !== this.origUsername ||
      this.formRootPath !== this.origRootPath || this.formPassword !== '';
  }

  private canTestExisting(): boolean {
    return this.editingId !== '' && !this.formDirtyConnection() && !this.formAnyBusy();
  }

  private formSaveEnabled(): boolean {
    return !this.formAnyBusy() && this.formName.trim() !== '' && this.formEndpoint.trim() !== '';
  }

  private async testExisting(): Promise<void> {
    if (this.editingId === '' || this.formAnyBusy() || this.formDirtyConnection()) return;
    this.formTesting = true;
    this.formError = '';
    this.formTestState = '';
    const id: string = this.editingId;
    const args: SourceIdArgs = { sourceId: id };
    try {
      await call<void>('test_dav_source', args);
      this.formTestState = 'ok';
      this.setSourceTest(id, 'ok', '');
    } catch (err) {
      const message: string = errorText(err as Error);
      this.formTestState = 'error';
      this.formError = message;
      this.setSourceTest(id, 'error', message);
    } finally {
      this.formTesting = false;
    }
  }

  private async saveSource(): Promise<void> {
    if (!this.formSaveEnabled()) return;
    const name: string = this.formName.trim();
    const endpointUrl: string = this.formEndpoint.trim();
    this.formBusy = true;
    this.formError = '';
    this.formTestState = '';
    const password: string | null = this.formPassword === '' ? null : this.formPassword;
    const id: string | null = this.editingId === '' ? null : this.editingId;
    const source: SaveDavSource = {
      id: id,
      name: name,
      endpointUrl: endpointUrl,
      username: this.formUsername.trim(),
      rootPath: this.formRootPath.trim(),
      password: password
    };
    const args: SaveSourceArgs = { source: source };
    const wasEditing: string = this.editingId;
    try {
      const saved: DavSource = await call<DavSource>('save_dav_source', args);
      if (wasEditing !== '' && this.selectedSourceId === saved.id) {
        this.navSourceId = '';
        this.navPath = '';
        this.browserEntries = [];
        this.browseError = '';
        this.browserActionError = '';
      }
      this.clearSourceTest(saved.id);
      this.formBusy = false;
      this.editorOpen = false;
      this.updateDepth();
      await this.refreshAll();
      if (this.wide && wasEditing === '') {
        this.userPicked = true;
        this.selectSource(saved.id);
      }
    } catch (err) {
      this.formError = errorText(err as Error);
    } finally {
      this.formBusy = false;
    }
  }

  private async removeExisting(): Promise<void> {
    if (this.editingId === '' || this.formAnyBusy()) return;
    const id: string = this.editingId;
    this.formRemoving = true;
    this.formError = '';
    const args: SourceIdArgs = { sourceId: id };
    try {
      await call<void>('remove_dav_source', args);
      this.clearSourceTest(id);
      if (this.selectedSourceId === id) {
        this.selectedSourceId = '';
        this.navSourceId = '';
        this.navPath = '';
        this.userPicked = false;
        this.browserEntries = [];
        this.browseError = '';
        this.browserActionError = '';
        if (!this.wide) this.view = 'main';
      }
      this.formRemoving = false;
      this.editorOpen = false;
      this.updateDepth();
      await this.refreshAll();
    } catch (err) {
      this.formError = errorText(err as Error);
    } finally {
      this.formRemoving = false;
    }
  }

  private syncLabel(): string {
    const status: SyncStatus | null = this.syncStatus;
    if (status === null) return '…';
    if (status.target === null) {
      return status.state === 'error' ? '失败' : '未设置';
    }
    return syncStateLabel(status.state);
  }

  private syncSubtitle(): string {
    const status: SyncStatus | null = this.syncStatus;
    if (status === null) return '正在载入…';
    const target: SyncTarget | null = status.target;
    if (target === null) return '尚未设置同步目录';
    let text: string = this.targetName() + ' / ' + (target.rootPath !== '' ? target.rootPath : '服务根目录');
    if (status.pendingCount > 0) text += ' · 待同步 ' + status.pendingCount + ' 项';
    const time: string = formatShortTime(status.lastSuccessAt);
    if (time !== '') text += ' · 最近成功 ' + time;
    return text;
  }

  private syncStatusColor(): string {
    const tone: Palette = this.tone();
    const status: SyncStatus | null = this.syncStatus;
    if (status === null || status.target === null) return tone.muted;
    if (status.state === 'error') return tone.danger;
    if (status.state === 'synced' || status.state === 'syncing' ||
      status.state === 'pending') return tone.accent;
    return tone.muted;
  }

  private syncErrorLine(): string {
    const detail: string = this.syncErrorDetail();
    if (detail !== '') {
      return '阅读记录同步失败 · ' + detail;
    }
    return '阅读记录同步失败';
  }

  private syncErrorDetail(): string {
    const status: SyncStatus | null = this.syncStatus;
    if (status === null || status.error === null) return '';
    return status.error;
  }

  private libraryRetryDisabled(): boolean {
    const lib: LibraryStatus | null = this.libraryStatus;
    if (lib === null) return true;
    return !lib.enabled || lib.syncing || this.retryingLibrary;
  }

  private libraryMeta(): string {
    const lib: LibraryStatus | null = this.libraryStatus;
    if (lib === null) return '正在载入…';
    if (!lib.enabled) return '未启用';
    if (lib.syncing) return '同步中…';
    let text: string = '本地 ' + lib.localCount + ' 本 · 云端 ' + lib.remoteCount + ' 本 · ' + scanStateLabel(lib.scanState);
    if (lib.pendingUploads > 0) text += ' · 待传 ' + lib.pendingUploads + ' 本';
    const time: string = formatShortTime(lib.lastSuccessAt);
    if (time !== '') text += ' · ' + time;
    return text;
  }

  private libraryFailed(): boolean {
    const lib: LibraryStatus | null = this.libraryStatus;
    if (lib === null) return false;
    if (lib.error !== null && lib.error !== '') return true;
    if (lib.enabled && (lib.failedUploads > 0 || lib.scanState === 'error')) return true;
    return false;
  }

  private libraryFailureText(): string {
    const lib: LibraryStatus | null = this.libraryStatus;
    if (lib === null) return '藏书同步失败';
    if (lib.error !== null && lib.error !== '') return '藏书同步失败 · ' + lib.error;
    if (lib.failedUploads > 0) return '藏书同步失败 · ' + lib.failedUploads + ' 本未上传';
    return '藏书同步失败';
  }

  private isAnySyncing(): boolean {
    return this.syncingNow || this.retryingRecord || this.retryingLibrary ||
      (this.libraryStatus !== null && this.libraryStatus.syncing) ||
      (this.syncStatus !== null && this.syncStatus.state === 'syncing');
  }

  private canSyncNow(): boolean {
    return (this.libraryStatus !== null && this.libraryStatus.enabled) ||
      (this.syncStatus !== null && this.syncStatus.target !== null);
  }

  private reportError(message: string): void {
    if (this.actionError === '') this.actionError = message;
    else if (this.actionError.indexOf(message) < 0) this.actionError = this.actionError + '；' + message;
  }

  private async runRecordSync(): Promise<void> {
    try {
      await call<SyncStatus>('sync_now');
    } catch (err) {
      this.reportError(errorText(err as Error));
    }
  }

  private async runLibrarySync(): Promise<void> {
    try {
      await call<LibraryStatus>('sync_library');
    } catch (err) {
      this.reportError(errorText(err as Error));
    }
  }

  private async syncAll(): Promise<void> {
    if (this.isAnySyncing() || !this.canSyncNow()) return;
    this.syncingNow = true;
    this.actionError = '';
    const jobs: Promise<void>[] = [];
    if (this.syncStatus !== null && this.syncStatus.target !== null) jobs.push(this.runRecordSync());
    if (this.libraryStatus !== null && this.libraryStatus.enabled) jobs.push(this.runLibrarySync());
    try {
      await Promise.all(jobs);
    } catch (err) {
      this.reportError(errorText(err as Error));
    }
    try {
      await this.refreshRuntime();
    } catch (err) {
      this.reportError(errorText(err as Error));
    }
    this.syncingNow = false;
  }

  private async retryRecordSync(): Promise<void> {
    if (this.isAnySyncing()) return;
    this.retryingRecord = true;
    this.actionError = '';
    try {
      await call<SyncStatus>('sync_now');
      await this.refreshRuntime();
    } catch (err) {
      this.actionError = errorText(err as Error);
    } finally {
      this.retryingRecord = false;
    }
  }

  private async retryLibrarySync(): Promise<void> {
    if (this.retryingLibrary || (this.libraryStatus !== null && this.libraryStatus.syncing)) return;
    this.retryingLibrary = true;
    this.actionError = '';
    try {
      await call<LibraryStatus>('sync_library');
      await this.refreshRuntime();
    } catch (err) {
      this.actionError = errorText(err as Error);
    } finally {
      this.retryingLibrary = false;
    }
  }

  private async setLibraryEnabled(enabled: boolean): Promise<void> {
    if (this.togglingLibrary) return;
    this.togglingLibrary = true;
    this.actionError = '';
    const args: EnabledArgs = { enabled: enabled };
    try {
      await call<LibraryStatus>('set_library_enabled', args);
      const latest: LibraryStatus = await call<LibraryStatus>('get_library_status');
      this.libraryStatus = latest;
    } catch (err) {
      this.actionError = errorText(err as Error);
    } finally {
      this.togglingLibrary = false;
    }
  }

  private openTargetSheet(): void {
    this.targetError = '';
    if (this.syncStatus !== null && this.syncStatus.target !== null) {
      this.targetSourceId = this.syncStatus.target.sourceId;
      this.targetRootPath = this.syncStatus.target.rootPath;
    } else {
      this.targetSourceId = '';
      this.targetRootPath = '';
    }
    this.targetOpen = true;
    this.updateDepth();
  }

  private closeTargetSheet(): void {
    if (this.targetBusy) return;
    this.targetOpen = false;
    this.targetError = '';
    this.updateDepth();
  }

  private selectTargetSource(source: DavSource): void {
    this.targetSourceId = source.id;
    this.targetRootPath = source.rootPath;
  }

  private addSourceFromTarget(): void {
    if (this.targetBusy) return;
    this.targetOpen = false;
    this.targetError = '';
    this.openAdd();
  }

  private targetSaveEnabled(): boolean {
    return this.targetSourceId !== '' && !this.targetBusy;
  }

  private targetSummaryLine(): string {
    const status: SyncStatus | null = this.syncStatus;
    if (status === null || status.target === null) return '';
    const target: SyncTarget = status.target;
    const root: string = target.rootPath !== '' ? target.rootPath : '服务根目录';
    return this.targetName() + ' / ' + root;
  }

  private targetSummaryMeta(): string {
    const status: SyncStatus | null = this.syncStatus;
    if (status === null) return '';
    let text: string = this.syncLabel();
    if (status.pendingCount > 0) text += ' · 待同步 ' + status.pendingCount + ' 项';
    const time: string = formatShortTime(status.lastSuccessAt);
    if (time !== '') text += ' · 最近成功 ' + time;
    return text;
  }

  private async applyTarget(): Promise<void> {
    if (!this.targetSaveEnabled()) return;
    this.targetBusy = true;
    this.targetError = '';
    const target: SyncTarget = { sourceId: this.targetSourceId, rootPath: this.targetRootPath.trim() };
    const args: SyncTargetArgs = { target: target };
    try {
      await call<SyncStatus>('set_sync_target', args);
      this.targetBusy = false;
      this.targetOpen = false;
      this.updateDepth();
      try {
        await this.refreshRuntime();
      } catch (err) {
        this.actionError = errorText(err as Error);
      }
    } catch (err) {
      this.targetError = errorText(err as Error);
    } finally {
      this.targetBusy = false;
    }
  }

  private async clearTarget(): Promise<void> {
    if (this.targetBusy) return;
    if (this.syncStatus === null || this.syncStatus.target === null) return;
    this.targetBusy = true;
    this.targetError = '';
    const args: SyncTargetArgs = { target: null };
    try {
      await call<SyncStatus>('set_sync_target', args);
      this.targetBusy = false;
      this.targetOpen = false;
      this.updateDepth();
      try {
        await this.refreshRuntime();
      } catch (err) {
        this.actionError = errorText(err as Error);
      }
    } catch (err) {
      this.targetError = errorText(err as Error);
    } finally {
      this.targetBusy = false;
    }
  }

  private currentBrowserPath(): string {
    const source: DavSource | null = this.selectedSource();
    if (source === null) return '';
    if (this.navSourceId === source.id) return this.navPath;
    return source.rootPath;
  }

  private browserCanGoUp(): boolean {
    const source: DavSource | null = this.selectedSource();
    if (source === null) return false;
    return normalizePath(this.currentBrowserPath()) !== normalizePath(source.rootPath);
  }

  private browserBack(): void {
    if (this.browserCanGoUp()) {
      this.goUp();
      return;
    }
    if (!this.wide) this.closeBrowser();
  }

  private goUp(): void {
    if (!this.browserCanGoUp()) return;
    this.goFolder(parentPath(this.currentBrowserPath()));
  }

  private closeBrowser(): void {
    this.view = 'main';
    this.userPicked = false;
    this.browserActionError = '';
    this.updateDepth();
  }

  private refreshBrowser(): void {
    if (this.selectedSource() === null) return;
    this.browserActionError = '';
    this.browseError = '';
    this.loadBrowser();
  }

  private async loadBrowser(): Promise<void> {
    const source: DavSource | null = this.selectedSource();
    const token: number = ++this.browserToken;
    if (source === null) {
      this.browserLoading = false;
      this.browserEntries = [];
      this.browseError = '';
      return;
    }
    this.browserLoading = true;
    const args: BrowseArgs = { sourceId: source.id, path: this.currentBrowserPath() };
    try {
      const entries: DavEntry[] = await call<DavEntry[]>('browse_dav', args);
      if (token !== this.browserToken) return;
      this.browserEntries = entries;
      this.browseError = '';
    } catch (err) {
      if (token !== this.browserToken) return;
      this.browserEntries = [];
      this.browseError = errorText(err as Error);
    } finally {
      if (token === this.browserToken) this.browserLoading = false;
    }
  }

  private goFolder(path: string): void {
    const source: DavSource | null = this.selectedSource();
    if (source === null) return;
    this.navSourceId = source.id;
    this.navPath = normalizePath(path);
    this.browserEntries = [];
    this.browseError = '';
    this.browserActionError = '';
    this.resetBrowserScroll();
    this.loadBrowser();
  }

  private resetBrowserScroll(): void {
    setTimeout(() => {
      this.browserScroller.scrollTo({ xOffset: 0, yOffset: 0, animation: false });
    }, 0);
  }

  private crumbs(): Crumb[] {
    const source: DavSource | null = this.selectedSource();
    if (source === null) {
      const root: Crumb = { label: '根目录', path: '' };
      return [root];
    }
    return buildCrumbs(source.rootPath, this.currentBrowserPath());
  }

  private entryGroup(kind: string): DavEntry[] {
    const list: DavEntry[] = [];
    for (const entry of this.browserEntries) {
      if (kind === 'folder') {
        if (entry.isDirectory) list.push(entry);
      } else if (kind === 'book') {
        if (!entry.isDirectory && isDownloadableName(entry.name)) list.push(entry);
      } else {
        if (!entry.isDirectory && !isDownloadableName(entry.name)) list.push(entry);
      }
    }
    return list;
  }

  private taskForEntry(sourceId: string, entryPath: string): DownloadTask | null {
    const target: string = normalizePath(entryPath);
    for (let i = this.downloads.length - 1; i >= 0; i--) {
      const item: DownloadTask = this.downloads[i];
      if (item.sourceId === sourceId && normalizePath(item.remotePath) === target && isActiveStatus(item.status)) {
        return item;
      }
    }
    for (let i = this.downloads.length - 1; i >= 0; i--) {
      const item: DownloadTask = this.downloads[i];
      if (item.sourceId === sourceId && normalizePath(item.remotePath) === target) return item;
    }
    return null;
  }

  private entryIsActive(sourceId: string, path: string): boolean {
    const task: DownloadTask | null = this.taskForEntry(sourceId, path);
    return task !== null && isActiveStatus(task.status);
  }

  private entryIsRetryable(sourceId: string, path: string): boolean {
    const task: DownloadTask | null = this.taskForEntry(sourceId, path);
    return task !== null && (task.status === 'failed' || task.status === 'cancelled');
  }

  private entryTaskId(sourceId: string, path: string): string {
    const task: DownloadTask | null = this.taskForEntry(sourceId, path);
    return task !== null ? task.id : '';
  }

  private entryBookId(sourceId: string, path: string): string {
    const task: DownloadTask | null = this.taskForEntry(sourceId, path);
    return task !== null && task.bookId !== null ? task.bookId : '';
  }

  private entryCanClear(sourceId: string, path: string): boolean {
    const task: DownloadTask | null = this.taskForEntry(sourceId, path);
    return task !== null && task.status === 'completed' && this.canClearCache(task.bookId);
  }

  private entryCachedNoRemote(sourceId: string, path: string): boolean {
    const task: DownloadTask | null = this.taskForEntry(sourceId, path);
    if (task === null || task.status !== 'completed' || task.bookId === null) return false;
    const cache: CacheItem | null = this.cacheFor(task.bookId);
    return cache !== null && cache.cached && !cache.hasRemote;
  }

  private entryProgressText(sourceId: string, path: string): string {
    const task: DownloadTask | null = this.taskForEntry(sourceId, path);
    if (task === null) return '';
    const percent: number = taskPercent(task);
    return percent >= 0 ? percent + '%' : statusLabel(task.status);
  }

  private entryBusyTask(sourceId: string, path: string): boolean {
    const id: string = this.entryTaskId(sourceId, path);
    return id !== '' && containsValue(this.busyTaskIds, id);
  }

  private entryClearing(sourceId: string, path: string): boolean {
    const bookId: string = this.entryBookId(sourceId, path);
    return bookId !== '' && containsValue(this.clearingBookIds, bookId);
  }

  private entryBusy(path: string): boolean {
    return this.busyEntryPath === path;
  }

  private folderSubtitle(sourceId: string, entry: DavEntry): string {
    const task: DownloadTask | null = this.taskForEntry(sourceId, entry.path);
    if (task === null) return '';
    if (task.status === 'failed') return task.error ? '下载失败 · ' + task.error : '下载失败';
    if (task.status === 'completed') {
      const cache: CacheItem | null = this.cacheFor(task.bookId !== null ? task.bookId : '');
      if (cache !== null) return cache.cached ? '本地已缓存 · 漫画目录' : '未缓存 · 漫画目录';
    }
    return '';
  }

  private folderSubtitleDanger(sourceId: string, entry: DavEntry): boolean {
    const task: DownloadTask | null = this.taskForEntry(sourceId, entry.path);
    return task !== null && task.status === 'failed';
  }

  private bookSubtitle(sourceId: string, entry: DavEntry): string {
    const task: DownloadTask | null = this.taskForEntry(sourceId, entry.path);
    const bytes: number | null = entry.byteSize !== null ? entry.byteSize : (task !== null ? task.totalBytes : null);
    const sizeText: string = formatBytes(bytes);
    const suffix: string = sizeText !== '' ? ' · ' + sizeText : '';
    if (task === null) return '未缓存' + suffix;
    if (isActiveStatus(task.status)) return statusLabel(task.status);
    if (task.status === 'failed') return task.error ? '下载失败 · ' + task.error : '下载失败';
    if (task.status === 'cancelled') return '已取消';
    if (task.status === 'completed') {
      const cache: CacheItem | null = this.cacheFor(task.bookId !== null ? task.bookId : '');
      if (cache !== null) return (cache.cached ? '本地已缓存' : '未缓存') + suffix;
      return '已完成' + suffix;
    }
    return '未缓存' + suffix;
  }

  private bookSubtitleDanger(sourceId: string, entry: DavEntry): boolean {
    const task: DownloadTask | null = this.taskForEntry(sourceId, entry.path);
    return task !== null && task.status === 'failed';
  }

  private async startDownload(entry: DavEntry, isDirectory: boolean): Promise<void> {
    const source: DavSource | null = this.selectedSource();
    if (source === null || this.busyEntryPath !== '') return;
    this.busyEntryPath = entry.path;
    this.browserActionError = '';
    const args: StartDownloadArgs = { sourceId: source.id, path: entry.path, isDirectory: isDirectory };
    try {
      await call<DownloadTask>('start_download', args);
      await this.refreshRuntime();
    } catch (err) {
      this.browserActionError = errorText(err as Error);
    } finally {
      this.busyEntryPath = '';
    }
  }

  private async cancelDownload(taskId: string): Promise<void> {
    if (containsValue(this.busyTaskIds, taskId)) return;
    this.busyTaskIds = addValue(this.busyTaskIds, taskId);
    this.actionError = '';
    const args: TaskIdArgs = { taskId: taskId };
    try {
      await call<void>('cancel_download', args);
      await this.refreshRuntime();
    } catch (err) {
      this.actionError = errorText(err as Error);
    } finally {
      this.busyTaskIds = removeValue(this.busyTaskIds, taskId);
    }
  }

  private async retryDownload(taskId: string, fromBrowser: boolean): Promise<void> {
    if (containsValue(this.busyTaskIds, taskId)) return;
    this.busyTaskIds = addValue(this.busyTaskIds, taskId);
    if (fromBrowser) this.browserActionError = '';
    else this.actionError = '';
    const args: TaskIdArgs = { taskId: taskId };
    try {
      await call<DownloadTask>('retry_download', args);
      await this.refreshRuntime();
    } catch (err) {
      const message: string = errorText(err as Error);
      if (fromBrowser) this.browserActionError = message;
      else this.actionError = message;
    } finally {
      this.busyTaskIds = removeValue(this.busyTaskIds, taskId);
    }
  }

  private canClearCache(bookId: string | null): boolean {
    if (bookId === null || bookId === '') return false;
    const cache: CacheItem | null = this.cacheFor(bookId);
    return cache !== null && cache.cached && cache.hasRemote;
  }

  private async clearCache(bookId: string, fromBrowser: boolean): Promise<void> {
    if (bookId === '' || containsValue(this.clearingBookIds, bookId)) return;
    this.clearingBookIds = addValue(this.clearingBookIds, bookId);
    if (fromBrowser) this.browserActionError = '';
    else this.actionError = '';
    const args: BookIdArgs = { bookId: bookId };
    try {
      await call<void>('clear_book_cache', args);
      const cache: BookCache = await call<BookCache>('get_book_cache', args);
      this.upsertCache(cache);
      try {
        await this.refreshRuntime();
      } catch (err) {
        // 清理已完成，状态刷新交回轮询。
      }
    } catch (err) {
      const message: string = errorText(err as Error);
      if (fromBrowser) this.browserActionError = message;
      else this.actionError = message;
    } finally {
      this.clearingBookIds = removeValue(this.clearingBookIds, bookId);
    }
  }

  private orderedDownloads(): DownloadTask[] {
    const list: DownloadTask[] = [];
    for (let i = this.downloads.length - 1; i >= 0; i--) list.push(this.downloads[i]);
    list.sort((a: DownloadTask, b: DownloadTask) => taskPriority(a.status) - taskPriority(b.status));
    return list;
  }

  private completedTaskText(task: DownloadTask): string {
    let bytes: number | null = task.totalBytes;
    if (bytes === null && task.downloadedBytes > 0) bytes = task.downloadedBytes;
    const sizeText: string = formatBytes(bytes);
    let suffix: string = '';
    if (sizeText !== '') suffix = ' · ' + sizeText;
    else if (task.isDirectory) suffix = ' · 图片目录';
    const cache: CacheItem | null = this.cacheFor(task.bookId !== null ? task.bookId : '');
    if (cache !== null) return (cache.cached ? '本地已缓存' : '未缓存') + suffix;
    return '已完成' + suffix;
  }

  private queueFailedText(task: DownloadTask): string {
    return task.error ? '下载失败 · ' + task.error : '下载失败';
  }

  private queueSummaryKind(): string {
    let active: number = 0;
    let failed: number = 0;
    for (const task of this.downloads) {
      if (isActiveStatus(task.status)) active++;
      else if (task.status === 'failed') failed++;
    }
    if (active > 0) return 'active';
    if (failed > 0) return 'failed';
    return 'idle';
  }

  private queueSummaryPct(): number {
    let total: number = 0;
    let done: number = 0;
    let active: number = 0;
    for (const task of this.downloads) {
      if (isActiveStatus(task.status)) {
        active++;
        if (task.totalBytes !== null && task.totalBytes > 0) {
          total += task.totalBytes;
          done += Math.min(task.downloadedBytes, task.totalBytes);
        }
      }
    }
    if (active === 0 || total <= 0) return -1;
    return Math.min(100, Math.round((done / total) * 100));
  }

  private queueSummaryLabel(): string {
    let active: number = 0;
    let failed: number = 0;
    for (const task of this.downloads) {
      if (isActiveStatus(task.status)) active++;
      else if (task.status === 'failed') failed++;
    }
    if (active > 0) {
      const pct: number = this.queueSummaryPct();
      return '正在下载 ' + active + ' 项' + (pct >= 0 ? ' · ' + pct + '%' : '');
    }
    if (failed > 0) return '下载失败 ' + failed + ' 项';
    return '下载队列 · ' + this.downloads.length + ' 项';
  }

  private browserErrorText(): string {
    return this.browserActionError !== '' ? this.browserActionError : this.browseError;
  }

  private clearBrowserErrors(): void {
    this.browserActionError = '';
    this.browseError = '';
  }

  private scrollToQueue(): void {
    if (!this.queueYReady) {
      this.pendingQueueScroll = true;
      return;
    }
    this.pendingQueueScroll = false;
    this.scroller.scrollTo({ xOffset: 0, yOffset: Math.max(0, this.queueY - 10), animation: true });
  }

  private openQueueFromBrowser(): void {
    if (this.wide) {
      this.scrollToQueue();
      return;
    }
    this.view = 'main';
    this.updateDepth();
    this.pendingQueueScroll = true;
    this.scrollToQueue();
    setTimeout(() => {
      this.scrollToQueue();
    }, 80);
  }

  @Builder MainPane() {
    Column() {
      Row() {
        Text('书源')
          .fontSize(30)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.tone().ink)
        Row() {
          Text(this.isAnySyncing() ? '同步中…' : '立即同步')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.canSyncNow() && !this.isAnySyncing() ? this.tone().onAccent : this.tone().accent)
        }
        .height(38)
        .padding({ left: 17, right: 17 })
        .borderRadius(19)
        .backgroundColor(this.canSyncNow() && !this.isAnySyncing() ? this.tone().accent : this.tone().soft)
        .opacity(this.canSyncNow() && !this.isAnySyncing() ? 1 : 0.5)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .accessibilityText('立即同步')
        .onClick(() => {
          this.syncAll();
        })
      }
      .width('100%')
      .height(56)
      .padding({ left: 20, right: 20 })
      .justifyContent(FlexAlign.SpaceBetween)
      .alignItems(VerticalAlign.Center)

      Scroll(this.scroller) {
        Column() {
          if (this.actionError !== '') {
            Row() {
              Text(this.actionError)
                .fontSize(13)
                .fontColor(this.tone().danger)
                .layoutWeight(1)
                .maxLines(3)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text('轻点关闭')
                .fontSize(12)
                .fontColor(this.tone().muted)
                .margin({ left: 8 })
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .backgroundColor(this.tone().dangerSoft)
            .borderRadius(14)
            .margin({ bottom: 8 })
            .onClick(() => {
              this.actionError = '';
            })
          }

          Column() {
            Row() {
              Column() {
                Text('阅读记录同步')
                  .fontSize(16)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.tone().ink)
                  .maxLines(1)
                Text(this.syncSubtitle())
                  .fontSize(13)
                  .fontColor(this.tone().muted)
                  .margin({ top: 3 })
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start)

              Text(this.syncLabel())
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.syncStatusColor())
                .margin({ left: 10 })
              Text('›')
                .fontSize(22)
                .fontColor(this.tone().faint)
                .margin({ left: 4 })
            }
            .width('100%')
            .padding({ top: 12, bottom: 12 })
            .alignItems(VerticalAlign.Center)
            .onClick(() => {
              this.openTargetSheet();
            })

            if (this.syncStatus !== null && this.syncStatus.state === 'error') {
              Divider().strokeWidth(1).color(this.tone().line)
              Row() {
                Text(this.syncErrorLine())
                  .fontSize(13)
                  .fontColor(this.tone().danger)
                  .layoutWeight(1)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Row() {
                  Text('重试')
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.tone().accent)
                }
                .height(34)
                .padding({ left: 15, right: 15 })
                .borderRadius(17)
                .backgroundColor(this.tone().soft)
                .opacity(this.isAnySyncing() ? 0.45 : 1)
                .justifyContent(FlexAlign.Center)
                .alignItems(VerticalAlign.Center)
                .margin({ left: 10 })
                .onClick(() => {
                  this.retryRecordSync();
                })
              }
              .width('100%')
              .padding({ top: 9, bottom: 10 })
              .alignItems(VerticalAlign.Center)
            }

            Divider().strokeWidth(1).color(this.tone().line)

            Row() {
              Column() {
                Text('云端藏书同步')
                  .fontSize(16)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.tone().ink)
                  .maxLines(1)
                Text(this.libraryMeta())
                  .fontSize(13)
                  .fontColor(this.tone().muted)
                  .margin({ top: 3 })
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start)

              Toggle({ type: ToggleType.Switch, isOn: this.libraryStatus !== null && this.libraryStatus.enabled })
                .selectedColor(this.tone().accent)
                .switchPointColor('#FFFFFF')
                .enabled(this.libraryStatus !== null && !this.togglingLibrary)
                .width(48)
                .height(28)
                .margin({ left: 10 })
                .onChange((isOn: boolean) => {
                  this.setLibraryEnabled(isOn);
                })
            }
            .width('100%')
            .padding({ top: 12, bottom: 12 })
            .alignItems(VerticalAlign.Center)

            if (this.libraryFailed()) {
              Divider().strokeWidth(1).color(this.tone().line)
              Row() {
                Text(this.libraryFailureText())
                  .fontSize(13)
                  .fontColor(this.tone().danger)
                  .layoutWeight(1)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                if (this.libraryStatus !== null && this.libraryStatus.enabled) {
                  Row() {
                    Text('重试')
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.tone().accent)
                  }
                  .height(34)
                  .padding({ left: 15, right: 15 })
                  .borderRadius(17)
                  .backgroundColor(this.tone().soft)
                  .opacity(this.libraryRetryDisabled() ? 0.45 : 1)
                  .justifyContent(FlexAlign.Center)
                  .alignItems(VerticalAlign.Center)
                  .margin({ left: 10 })
                  .onClick(() => {
                    this.retryLibrarySync();
                  })
                }
              }
              .width('100%')
              .padding({ top: 9, bottom: 10 })
              .alignItems(VerticalAlign.Center)
            }
          }
          .width('100%')
          .margin({ top: 8 })
          .padding({ left: 16, right: 16, top: 2, bottom: 2 })
          .backgroundColor(this.tone().card)
          .borderRadius(20)
          .border({ width: 0.5, color: this.tone().line })
          .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })

          Row() {
            Text('WebDAV 书源')
              .fontSize(17)
              .fontWeight(FontWeight.Bold)
              .fontColor(this.tone().ink)
            Row() {
              Text('+')
                .fontSize(24)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.tone().ink)
            }
            .width(40)
            .height(40)
            .borderRadius(20)
            .backgroundColor(this.tone().fill)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .accessibilityText('添加 WebDAV 书源')
            .onClick(() => {
              this.openAdd();
            })
          }
          .width('100%')
          .height(44)
          .margin({ top: 14, bottom: 6 })
          .justifyContent(FlexAlign.SpaceBetween)
          .alignItems(VerticalAlign.Center)

          Column() {
            if (this.sources.length === 0) {
              Row() {
                Text(this.loaded ? '尚未添加 WebDAV 书源。' : '正在载入书源…')
                  .fontSize(13)
                  .fontColor(this.tone().muted)
              }
              .width('100%')
              .padding({ top: 14, bottom: 14 })
            } else {
              ForEach(this.sources, (source: DavSource, index: number) => {
                if (index > 0) {
                  Divider().strokeWidth(1).color(this.tone().line)
                }
                Row() {
                  Row() {
                    Text('▤')
                      .fontSize(19)
                      .fontColor(this.sourceSubtitleDanger(source) ? this.tone().danger : this.tone().muted)
                      .width(24)
                      .textAlign(TextAlign.Center)
                    Column() {
                      Text(source.name)
                        .fontSize(16)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.tone().ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                      Text(this.sourceSubtitle(source))
                        .fontSize(13)
                        .fontColor(this.sourceSubtitleDanger(source) ? this.tone().danger : this.tone().muted)
                        .margin({ top: 2 })
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                    .layoutWeight(1)
                    .alignItems(HorizontalAlign.Start)
                    .margin({ left: 8 })
                  }
                  .layoutWeight(1)
                  .padding({ top: 4, bottom: 4 })
                  .alignItems(VerticalAlign.Center)
                  .accessibilityText('浏览 ' + source.name)
                  .onClick(() => {
                    this.selectSource(source.id);
                  })

                  Row() {
                    Text('✎')
                      .fontSize(18)
                      .fontColor(this.tone().accent)
                  }
                  .width(40)
                  .height(40)
                  .borderRadius(20)
                  .justifyContent(FlexAlign.Center)
                  .alignItems(VerticalAlign.Center)
                  .accessibilityText('编辑 ' + source.name)
                  .onClick(() => {
                    this.openEditById(source.id);
                  })

                  Text('›')
                    .fontSize(22)
                    .fontColor(this.tone().faint)
                    .width(20)
                    .textAlign(TextAlign.Center)
                    .onClick(() => {
                      this.selectSource(source.id);
                    })
                }
                .width('100%')
                .padding({ top: 6, bottom: 6 })
                .alignItems(VerticalAlign.Center)
              }, (source: DavSource) => source.id)
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 2, bottom: 2 })
          .backgroundColor(this.tone().card)
          .borderRadius(20)
          .border({ width: 0.5, color: this.tone().line })
          .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })

          Column() {
            Row() {
              Text('下载队列')
                .fontSize(17)
                .fontWeight(FontWeight.Bold)
                .fontColor(this.tone().ink)
            }
            .width('100%')
            .height(44)
            .margin({ top: 14, bottom: 6 })
            .alignItems(VerticalAlign.Center)

            Column() {
              if (this.downloads.length === 0) {
                Row() {
                  Text(this.loaded ? '暂无下载任务。' : '正在载入下载任务…')
                    .fontSize(13)
                    .fontColor(this.tone().muted)
                }
                .width('100%')
                .padding({ top: 14, bottom: 14 })
              } else {
                ForEach(this.orderedDownloads(), (task: DownloadTask, index: number) => {
                  if (index > 0) {
                    Divider().strokeWidth(1).color(this.tone().line)
                  }
                  Row() {
                    Column() {
                      Text(task.name)
                        .fontSize(16)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.tone().ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                      if (isActiveStatus(task.status)) {
                        Row() {
                          Row() {
                            Row() {
                            }
                            .width(progressFillWidth(taskPercent(task)))
                            .height(4)
                            .borderRadius(2)
                            .backgroundColor(this.tone().accent)
                            .opacity(taskPercent(task) < 0 ? 0.55 : 1)
                          }
                          .layoutWeight(1)
                          .height(4)
                          .borderRadius(2)
                          .backgroundColor(this.tone().track)
                          .clip(true)

                          Text(taskPercent(task) >= 0 ? taskPercent(task) + '%' : statusLabel(task.status))
                            .fontSize(13)
                            .fontColor(this.tone().muted)
                            .margin({ left: 10 })
                        }
                        .width('100%')
                        .margin({ top: 8 })
                        .alignItems(VerticalAlign.Center)
                      } else if (task.status === 'failed') {
                        Text(this.queueFailedText(task))
                          .fontSize(13)
                          .fontColor(this.tone().danger)
                          .margin({ top: 3 })
                          .maxLines(2)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                      } else if (task.status === 'cancelled') {
                        Text('已取消')
                          .fontSize(13)
                          .fontColor(this.tone().muted)
                          .margin({ top: 3 })
                      } else if (task.status === 'completed') {
                        Text(this.completedTaskText(task))
                          .fontSize(13)
                          .fontColor(this.tone().muted)
                          .margin({ top: 3 })
                          .maxLines(2)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                      } else {
                        Text(statusLabel(task.status))
                          .fontSize(13)
                          .fontColor(this.tone().muted)
                          .margin({ top: 3 })
                      }
                    }
                    .layoutWeight(1)
                    .alignItems(HorizontalAlign.Start)

                    if (isActiveStatus(task.status)) {
                      Row() {
                        Text('取消')
                          .fontSize(14)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.tone().accent)
                      }
                      .height(36)
                      .padding({ left: 15, right: 15 })
                      .borderRadius(18)
                      .backgroundColor(this.tone().soft)
                      .opacity(containsValue(this.busyTaskIds, task.id) ? 0.45 : 1)
                      .justifyContent(FlexAlign.Center)
                      .alignItems(VerticalAlign.Center)
                      .margin({ left: 10 })
                      .onClick(() => {
                        this.cancelDownload(task.id);
                      })
                    } else if (task.status === 'failed' || task.status === 'cancelled') {
                      Row() {
                        Text('重试')
                          .fontSize(14)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.tone().accent)
                      }
                      .height(36)
                      .padding({ left: 15, right: 15 })
                      .borderRadius(18)
                      .backgroundColor(this.tone().soft)
                      .opacity(containsValue(this.busyTaskIds, task.id) ? 0.45 : 1)
                      .justifyContent(FlexAlign.Center)
                      .alignItems(VerticalAlign.Center)
                      .margin({ left: 10 })
                      .onClick(() => {
                        this.retryDownload(task.id, false);
                      })
                    } else if (task.status === 'completed' && this.canClearCache(task.bookId)) {
                      Row() {
                        Text(task.bookId !== null && containsValue(this.clearingBookIds, task.bookId) ? '清理中…' : '清理缓存')
                          .fontSize(14)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.tone().accent)
                      }
                      .height(36)
                      .padding({ left: 15, right: 15 })
                      .borderRadius(18)
                      .backgroundColor(this.tone().soft)
                      .opacity(task.bookId !== null && containsValue(this.clearingBookIds, task.bookId) ? 0.45 : 1)
                      .justifyContent(FlexAlign.Center)
                      .alignItems(VerticalAlign.Center)
                      .margin({ left: 10 })
                      .onClick(() => {
                        this.clearCache(task.bookId !== null ? task.bookId : '', false);
                      })
                    }
                  }
                  .width('100%')
                  .padding({ top: 11, bottom: 11 })
                  .alignItems(VerticalAlign.Center)
                }, (task: DownloadTask) => task.id)
              }
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 2, bottom: 2 })
            .backgroundColor(this.tone().card)
            .borderRadius(20)
            .border({ width: 0.5, color: this.tone().line })
            .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })
          }
          .width('100%')
          .onAreaChange((oldArea: Area, newArea: Area) => {
            const y: number = Number(newArea.position.y);
            if (!Number.isNaN(y)) {
              this.queueY = y;
              this.queueYReady = true;
              if (this.pendingQueueScroll) this.scrollToQueue();
            }
          })
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 2, bottom: this.wide ? 36 : 104 })
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
    }
    .width('100%')
    .height('100%')
  }

  @Builder BrowserPane() {
    Column() {
      Row() {
        Row() {
          Text('‹')
            .fontSize(32)
            .fontColor(this.tone().ink)
            .textAlign(TextAlign.Center)
        }
        .width(40)
        .height(40)
        .borderRadius(20)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .accessibilityText('返回')
        .onClick(() => {
          this.browserBack();
        })

        Text(this.selectedSourceName())
          .fontSize(20)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.tone().ink)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ left: 4, right: 8 })

        Row() {
          Text('↻')
            .fontSize(21)
            .fontColor(this.tone().ink)
        }
        .width(40)
        .height(40)
        .borderRadius(20)
        .backgroundColor(this.tone().fill)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .opacity(this.selectedSource() === null || this.browserLoading ? 0.45 : 1)
        .accessibilityText('刷新目录')
        .onClick(() => {
          if (!this.browserLoading) this.refreshBrowser();
        })
      }
      .width('100%')
      .height(56)
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center)

      if (this.selectedSource() === null) {
        Column() {
          Text(this.loaded ? (this.wide ? '请选择左侧书源浏览远程目录。' : '尚未添加 WebDAV 书源。') : '正在载入书源…')
            .fontSize(14)
            .fontColor(this.tone().muted)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else {
        Scroll(this.browserScroller) {
          Column() {
            Scroll() {
              Row() {
                ForEach(this.crumbs(), (crumb: Crumb, index: number) => {
                  if (index > 0) {
                    Text('›')
                      .fontSize(14)
                      .fontColor(this.tone().accent)
                      .opacity(0.7)
                      .margin({ left: 8, right: 8 })
                  }
                  if (index === this.crumbs().length - 1) {
                    Text(crumb.label)
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.tone().accent)
                      .maxLines(1)
                  } else {
                    Text(crumb.label)
                      .fontSize(14)
                      .fontColor(this.tone().accent)
                      .maxLines(1)
                      .onClick(() => {
                        this.goFolder(crumb.path);
                      })
                  }
                }, (crumb: Crumb, index: number) => crumb.path + '#' + index)
              }
              .padding({ top: 4, bottom: 10 })
              .alignItems(VerticalAlign.Center)
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .edgeEffect(EdgeEffect.None)
            .width('100%')

            if (this.browserErrorText() !== '') {
              Row() {
                Text(this.browserErrorText())
                  .fontSize(13)
                  .fontColor(this.tone().danger)
                  .layoutWeight(1)
                  .maxLines(3)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text('轻点关闭')
                  .fontSize(12)
                  .fontColor(this.tone().muted)
                  .margin({ left: 8 })
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .backgroundColor(this.tone().dangerSoft)
              .borderRadius(14)
              .margin({ bottom: 10 })
              .onClick(() => {
                this.clearBrowserErrors();
              })
            }

            if (this.browserLoading && this.browserEntries.length === 0) {
              Column() {
                Text('正在读取目录…')
                  .fontSize(14)
                  .fontColor(this.tone().muted)
              }
              .width('100%')
              .padding({ top: 30, bottom: 30 })
              .alignItems(HorizontalAlign.Center)
            } else if (this.browserEntries.length > 0) {
              if (this.entryGroup('folder').length > 0) {
                Row() {
                  Text('文件夹')
                    .fontSize(17)
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.tone().ink)
                }
                .width('100%')
                .height(40)
                .margin({ top: 6, bottom: 6 })
                .alignItems(VerticalAlign.Center)

                Column() {
                  ForEach(this.entryGroup('folder'), (entry: DavEntry, index: number) => {
                    if (index > 0) {
                      Divider().strokeWidth(1).color(this.tone().line)
                    }
                    Row() {
                      Row() {
                        Text('▢')
                          .fontSize(18)
                          .fontColor(this.tone().muted)
                          .width(24)
                          .textAlign(TextAlign.Center)
                        Column() {
                          Text(entry.name)
                            .fontSize(16)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                          if (this.folderSubtitle(this.selectedSourceId, entry) !== '') {
                            Text(this.folderSubtitle(this.selectedSourceId, entry))
                              .fontSize(13)
                              .fontColor(this.folderSubtitleDanger(this.selectedSourceId, entry) ? this.tone().danger : this.tone().muted)
                              .margin({ top: 2 })
                              .maxLines(2)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                          }
                        }
                        .layoutWeight(1)
                        .alignItems(HorizontalAlign.Start)
                        .margin({ left: 8 })
                      }
                      .layoutWeight(1)
                      .padding({ top: 4, bottom: 4 })
                      .alignItems(VerticalAlign.Center)
                      .accessibilityText('打开文件夹 ' + entry.name)
                      .onClick(() => {
                        this.goFolder(entry.path);
                      })

                      if (this.entryIsActive(this.selectedSourceId, entry.path)) {
                        Row() {
                          Text(this.entryProgressText(this.selectedSourceId, entry.path))
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 10, right: 10 })
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .accessibilityText('查看 ' + entry.name + ' 下载进度')
                        .onClick(() => {
                          this.openQueueFromBrowser();
                        })
                      } else if (this.entryIsRetryable(this.selectedSourceId, entry.path)) {
                        Row() {
                          Text('重试')
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 15, right: 15 })
                        .borderRadius(18)
                        .backgroundColor(this.tone().soft)
                        .opacity(this.entryBusyTask(this.selectedSourceId, entry.path) ? 0.45 : 1)
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .onClick(() => {
                          this.retryDownload(this.entryTaskId(this.selectedSourceId, entry.path), true);
                        })
                      } else if (this.entryCanClear(this.selectedSourceId, entry.path)) {
                        Row() {
                          Text(this.entryClearing(this.selectedSourceId, entry.path) ? '清理中…' : '清缓存')
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 15, right: 15 })
                        .borderRadius(18)
                        .backgroundColor(this.tone().soft)
                        .opacity(this.entryClearing(this.selectedSourceId, entry.path) ? 0.45 : 1)
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .onClick(() => {
                          this.clearCache(this.entryBookId(this.selectedSourceId, entry.path), true);
                        })
                      } else {
                        Row() {
                          Text(this.entryBusy(entry.path) ? '加入中…' : '作为漫画下载')
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 14, right: 14 })
                        .borderRadius(18)
                        .backgroundColor(this.tone().soft)
                        .opacity(this.entryBusy(entry.path) ? 0.45 : 1)
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .onClick(() => {
                          this.startDownload(entry, true);
                        })
                      }
                    }
                    .width('100%')
                    .padding({ top: 9, bottom: 9 })
                    .alignItems(VerticalAlign.Center)
                  }, (entry: DavEntry) => entry.path)
                }
                .width('100%')
                .padding({ left: 16, right: 16, top: 2, bottom: 2 })
                .backgroundColor(this.tone().card)
                .borderRadius(20)
                .border({ width: 0.5, color: this.tone().line })
                .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })
              }

              if (this.entryGroup('book').length > 0) {
                Row() {
                  Text('可下载书籍')
                    .fontSize(17)
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.tone().ink)
                }
                .width('100%')
                .height(40)
                .margin({ top: 14, bottom: 6 })
                .alignItems(VerticalAlign.Center)

                Column() {
                  ForEach(this.entryGroup('book'), (entry: DavEntry, index: number) => {
                    if (index > 0) {
                      Divider().strokeWidth(1).color(this.tone().line)
                    }
                    Row() {
                      Row() {
                        Text('▤')
                          .fontSize(18)
                          .fontColor(this.tone().muted)
                          .width(24)
                          .textAlign(TextAlign.Center)
                        Column() {
                          Text(entry.name)
                            .fontSize(16)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                          Text(this.bookSubtitle(this.selectedSourceId, entry))
                            .fontSize(13)
                            .fontColor(this.bookSubtitleDanger(this.selectedSourceId, entry) ? this.tone().danger : this.tone().muted)
                            .margin({ top: 2 })
                            .maxLines(2)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                        }
                        .layoutWeight(1)
                        .alignItems(HorizontalAlign.Start)
                        .margin({ left: 8 })
                      }
                      .layoutWeight(1)
                      .padding({ top: 4, bottom: 4 })
                      .alignItems(VerticalAlign.Center)

                      if (this.entryIsActive(this.selectedSourceId, entry.path)) {
                        Row() {
                          Text(this.entryProgressText(this.selectedSourceId, entry.path))
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 10, right: 10 })
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .accessibilityText('查看 ' + entry.name + ' 下载进度')
                        .onClick(() => {
                          this.openQueueFromBrowser();
                        })
                      } else if (this.entryIsRetryable(this.selectedSourceId, entry.path)) {
                        Row() {
                          Text('重试')
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 15, right: 15 })
                        .borderRadius(18)
                        .backgroundColor(this.tone().soft)
                        .opacity(this.entryBusyTask(this.selectedSourceId, entry.path) ? 0.45 : 1)
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .onClick(() => {
                          this.retryDownload(this.entryTaskId(this.selectedSourceId, entry.path), true);
                        })
                      } else if (this.entryCanClear(this.selectedSourceId, entry.path)) {
                        Row() {
                          Text(this.entryClearing(this.selectedSourceId, entry.path) ? '清理中…' : '清缓存')
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 15, right: 15 })
                        .borderRadius(18)
                        .backgroundColor(this.tone().soft)
                        .opacity(this.entryClearing(this.selectedSourceId, entry.path) ? 0.45 : 1)
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .onClick(() => {
                          this.clearCache(this.entryBookId(this.selectedSourceId, entry.path), true);
                        })
                      } else if (!this.entryCachedNoRemote(this.selectedSourceId, entry.path)) {
                        Row() {
                          Text(this.entryBusy(entry.path) ? '加入中…' : '下载')
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.tone().accent)
                        }
                        .height(36)
                        .padding({ left: 16, right: 16 })
                        .borderRadius(18)
                        .backgroundColor(this.tone().soft)
                        .opacity(this.entryBusy(entry.path) ? 0.45 : 1)
                        .justifyContent(FlexAlign.Center)
                        .alignItems(VerticalAlign.Center)
                        .margin({ left: 8 })
                        .onClick(() => {
                          this.startDownload(entry, false);
                        })
                      }
                    }
                    .width('100%')
                    .padding({ top: 9, bottom: 9 })
                    .alignItems(VerticalAlign.Center)
                  }, (entry: DavEntry) => entry.path)
                }
                .width('100%')
                .padding({ left: 16, right: 16, top: 2, bottom: 2 })
                .backgroundColor(this.tone().card)
                .borderRadius(20)
                .border({ width: 0.5, color: this.tone().line })
                .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })
              }

              if (this.entryGroup('other').length > 0) {
                Row() {
                  Text('其他文件')
                    .fontSize(17)
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.tone().ink)
                }
                .width('100%')
                .height(40)
                .margin({ top: 14, bottom: 6 })
                .alignItems(VerticalAlign.Center)

                Column() {
                  ForEach(this.entryGroup('other'), (entry: DavEntry, index: number) => {
                    if (index > 0) {
                      Divider().strokeWidth(1).color(this.tone().line)
                    }
                    Row() {
                      Text('▤')
                        .fontSize(18)
                        .fontColor(this.tone().faint)
                        .width(24)
                        .textAlign(TextAlign.Center)
                      Column() {
                        Text(entry.name)
                          .fontSize(16)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.tone().muted)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                        if (entry.byteSize !== null && formatBytes(entry.byteSize) !== '') {
                          Text(formatBytes(entry.byteSize))
                            .fontSize(13)
                            .fontColor(this.tone().muted)
                            .margin({ top: 2 })
                        }
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start)
                      .margin({ left: 8 })
                      Text('不支持')
                        .fontSize(13)
                        .fontColor(this.tone().muted)
                    }
                    .width('100%')
                    .padding({ top: 10, bottom: 10 })
                    .alignItems(VerticalAlign.Center)
                  }, (entry: DavEntry) => entry.path)
                }
                .width('100%')
                .padding({ left: 16, right: 16, top: 2, bottom: 2 })
                .backgroundColor(this.tone().card)
                .borderRadius(20)
                .border({ width: 0.5, color: this.tone().line })
                .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })
              }
            } else if (!this.browserLoading && this.browserErrorText() === '') {
              Column() {
                Row() {
                  Text('空目录。')
                    .fontSize(13)
                    .fontColor(this.tone().muted)
                }
                .width('100%')
                .padding({ left: 16, right: 16, top: 14, bottom: 14 })
              }
              .width('100%')
              .margin({ top: 16 })
              .backgroundColor(this.tone().card)
              .borderRadius(20)
              .border({ width: 0.5, color: this.tone().line })
              .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })
            }
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 0, bottom: 18 })
          .alignItems(HorizontalAlign.Start)
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring)

        if (this.downloads.length > 0) {
          Row() {
          Column() {
            Row() {
              Column() {
                Text(this.queueSummaryLabel())
                  .fontSize(15)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.queueSummaryKind() === 'failed' ? this.tone().danger : this.tone().ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                if (this.queueSummaryKind() === 'active') {
                  Row() {
                    Row() {
                    }
                    .width(progressFillWidth(this.queueSummaryPct()))
                    .height(4)
                    .borderRadius(2)
                    .backgroundColor(this.tone().accent)
                    .opacity(this.queueSummaryPct() < 0 ? 0.55 : 1)
                  }
                  .width('100%')
                  .height(4)
                  .borderRadius(2)
                  .backgroundColor(this.tone().track)
                  .margin({ top: 6 })
                  .clip(true)
                }
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start)

              Text('›')
                .fontSize(22)
                .fontColor(this.tone().faint)
                .margin({ left: 8 })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
          }
          .layoutWeight(1)
          .padding({ left: 16, right: 16, top: 13, bottom: 13 })
          .backgroundColor(this.tone().card)
          .borderRadius(20)
          .border({ width: 0.5, color: this.tone().line })
          .shadow({ radius: 16, color: this.tone().shadow, offsetX: 0, offsetY: 4 })
          .alignItems(HorizontalAlign.Start)
          .accessibilityText('查看下载队列')
          .onClick(() => {
            this.openQueueFromBrowser();
          })
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 12 })
          .alignItems(VerticalAlign.Center)
        }
      }
    }
    .width('100%')
    .height('100%')
  }

  @Builder EditorOverlay() {
    Stack({ alignContent: this.wide ? Alignment.Center : Alignment.Bottom }) {
      Column() {
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.tone().overlay)
      .onClick(() => {
        this.closeEditor();
      })

      Column() {
        if (!this.wide) {
          Row() {
          }
          .width(38)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.tone().faint)
          .opacity(0.6)
          .margin({ top: 2, bottom: 8 })
        }

        Row() {
          Text(this.editingId !== '' ? '编辑 WebDAV 书源' : '添加 WebDAV 书源')
            .fontSize(20)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.tone().ink)
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row() {
            Text('✕')
              .fontSize(17)
              .fontColor(this.tone().ink)
          }
          .width(40)
          .height(40)
          .borderRadius(20)
          .backgroundColor(this.tone().fill)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .opacity(this.formAnyBusy() ? 0.45 : 1)
          .accessibilityText('关闭')
          .onClick(() => {
            this.closeEditor();
          })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .margin({ bottom: 4 })

        Scroll() {
          Column() {
            Text('名称')
              .fontSize(13)
              .fontColor(this.tone().muted)
              .margin({ left: 2, bottom: 6 })
            TextInput({ text: this.formName, placeholder: '例如：坚果云 · 个人书库' })
              .width('100%')
              .height(46)
              .backgroundColor(this.tone().fill)
              .borderRadius(14)
              .fontSize(15)
              .fontColor(this.tone().ink)
              .placeholderColor(this.tone().faint)
              .placeholderFont({ size: 15 })
              .padding({ left: 14, right: 14 })
              .caretColor(this.tone().accent)
              .margin({ bottom: 12 })
              .onChange((value: string) => {
                this.formName = value;
              })

            Text('服务地址')
              .fontSize(13)
              .fontColor(this.tone().muted)
              .margin({ left: 2, bottom: 6 })
            TextInput({ text: this.formEndpoint, placeholder: 'https://dav.jianguoyun.com/dav/' })
              .width('100%')
              .height(46)
              .backgroundColor(this.tone().fill)
              .borderRadius(14)
              .fontSize(15)
              .fontColor(this.tone().ink)
              .placeholderColor(this.tone().faint)
              .placeholderFont({ size: 15 })
              .padding({ left: 14, right: 14 })
              .caretColor(this.tone().accent)
              .margin({ bottom: 12 })
              .onChange((value: string) => {
                this.formEndpoint = value;
              })

            Text('用户名')
              .fontSize(13)
              .fontColor(this.tone().muted)
              .margin({ left: 2, bottom: 6 })
            TextInput({ text: this.formUsername, placeholder: 'reader@example.org' })
              .width('100%')
              .height(46)
              .backgroundColor(this.tone().fill)
              .borderRadius(14)
              .fontSize(15)
              .fontColor(this.tone().ink)
              .placeholderColor(this.tone().faint)
              .placeholderFont({ size: 15 })
              .padding({ left: 14, right: 14 })
              .caretColor(this.tone().accent)
              .margin({ bottom: 12 })
              .onChange((value: string) => {
                this.formUsername = value;
              })

            Text('密码')
              .fontSize(13)
              .fontColor(this.tone().muted)
              .margin({ left: 2, bottom: 6 })
            TextInput({
              text: this.formPassword,
              placeholder: this.editingId !== '' ? '留空保留已有密码' : '应用密码（可选）'
            })
              .width('100%')
              .height(46)
              .type(InputType.Password)
              .showPasswordIcon(false)
              .backgroundColor(this.tone().fill)
              .borderRadius(14)
              .fontSize(15)
              .fontColor(this.tone().ink)
              .placeholderColor(this.tone().faint)
              .placeholderFont({ size: 15 })
              .padding({ left: 14, right: 14 })
              .caretColor(this.tone().accent)
              .margin({ bottom: 12 })
              .onChange((value: string) => {
                this.formPassword = value;
              })

            Text('书籍根目录')
              .fontSize(13)
              .fontColor(this.tone().muted)
              .margin({ left: 2, bottom: 6 })
            TextInput({ text: this.formRootPath, placeholder: '例如：/books 或留空为服务根目录' })
              .width('100%')
              .height(46)
              .backgroundColor(this.tone().fill)
              .borderRadius(14)
              .fontSize(15)
              .fontColor(this.tone().ink)
              .placeholderColor(this.tone().faint)
              .placeholderFont({ size: 15 })
              .padding({ left: 14, right: 14 })
              .caretColor(this.tone().accent)
              .margin({ bottom: 10 })
              .onChange((value: string) => {
                this.formRootPath = value;
              })

            if (this.formError !== '') {
              Row() {
                Text(this.formError)
                  .fontSize(13)
                  .fontColor(this.tone().danger)
                  .layoutWeight(1)
                  .maxLines(3)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text('轻点关闭')
                  .fontSize(12)
                  .fontColor(this.tone().muted)
                  .margin({ left: 8 })
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .backgroundColor(this.tone().dangerSoft)
              .borderRadius(14)
              .margin({ bottom: 8 })
              .onClick(() => {
                this.formError = '';
              })
            }

            Row() {
              Text('测试连接')
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.canTestExisting() ? this.tone().accent : this.tone().faint)
              Blank()
              if (this.formTesting) {
                Text('正在测试连接…')
                  .fontSize(13)
                  .fontColor(this.tone().muted)
              } else if (this.formTestState === 'ok') {
                Text('✓ 测试成功')
                  .fontSize(14)
                  .fontColor(this.tone().accent)
              } else if (this.formTestState === 'error') {
                Text('测试失败')
                  .fontSize(14)
                  .fontColor(this.tone().danger)
              } else if (this.editingId === '' || this.formDirtyConnection()) {
                Text('保存后可测试')
                  .fontSize(13)
                  .fontColor(this.tone().muted)
              }
            }
            .width('100%')
            .height(48)
            .alignItems(VerticalAlign.Center)
            .onClick(() => {
              this.testExisting();
            })

            Row() {
              Text(this.formBusy ? '保存中…' : '保存')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.formSaveEnabled() ? this.tone().onAccent : this.tone().accent)
            }
            .width('100%')
            .height(48)
            .borderRadius(24)
            .backgroundColor(this.formSaveEnabled() ? this.tone().accent : this.tone().soft)
            .opacity(this.formSaveEnabled() ? 1 : 0.55)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .margin({ top: 2 })
            .onClick(() => {
              this.saveSource();
            })

            if (this.editingId !== '') {
              Row() {
                Text(this.formRemoving ? '移除中…' : '移除书源')
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.tone().danger)
              }
              .width('100%')
              .height(44)
              .justifyContent(FlexAlign.Center)
              .alignItems(VerticalAlign.Center)
              .margin({ top: 6 })
              .opacity(this.formAnyBusy() ? 0.45 : 1)
              .onClick(() => {
                this.removeExisting();
              })
            }
          }
          .width('100%')
          .padding({ top: 4, bottom: 18 })
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.None)
      }
      .width(this.wide ? 440 : '100%')
      .height(this.wide ? '88%' : '84%')
      .backgroundColor(this.tone().card)
      .borderRadius({ topLeft: 30, topRight: 30, bottomLeft: this.wide ? 28 : 0, bottomRight: this.wide ? 28 : 0 })
      .padding({ left: 20, right: 20, top: 10, bottom: 6 })
      .shadow({ radius: 28, color: this.tone().shadow, offsetX: 0, offsetY: 2 })
      .onClick(() => {
      })
    }
    .width('100%')
    .height('100%')
  }

  @Builder TargetOverlay() {
    Stack({ alignContent: this.wide ? Alignment.Center : Alignment.Bottom }) {
      Column() {
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.tone().overlay)
      .onClick(() => {
        this.closeTargetSheet();
      })

      Column() {
        if (!this.wide) {
          Row() {
          }
          .width(38)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.tone().faint)
          .opacity(0.6)
          .margin({ top: 2, bottom: 8 })
        }

        Row() {
          Text('阅读记录同步')
            .fontSize(20)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.tone().ink)
            .layoutWeight(1)
            .maxLines(1)
          Row() {
            Text('✕')
              .fontSize(17)
              .fontColor(this.tone().ink)
          }
          .width(40)
          .height(40)
          .borderRadius(20)
          .backgroundColor(this.tone().fill)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .opacity(this.targetBusy ? 0.45 : 1)
          .accessibilityText('关闭')
          .onClick(() => {
            this.closeTargetSheet();
          })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .margin({ bottom: 4 })

        Scroll() {
          Column() {
            if (this.syncStatus !== null && this.syncStatus.target !== null) {
              Column() {
                Text('当前目标：' + this.targetSummaryLine())
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.tone().ink)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(this.targetSummaryMeta())
                  .fontSize(13)
                  .fontColor(this.tone().muted)
                  .margin({ top: 2 })
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                if (this.syncErrorDetail() !== '') {
                  Text('同步失败 · ' + this.syncErrorDetail())
                    .fontSize(13)
                    .fontColor(this.tone().danger)
                    .margin({ top: 3 })
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .margin({ top: 4, bottom: 2 })
            } else {
              Text('尚未设置同步目录')
                .fontSize(13)
                .fontColor(this.tone().muted)
                .margin({ top: 4 })
            }

            Row() {
              Text('同步书源')
                .fontSize(16)
                .fontWeight(FontWeight.Bold)
                .fontColor(this.tone().ink)
            }
            .width('100%')
            .height(40)
            .margin({ top: 14, bottom: 6 })
            .alignItems(VerticalAlign.Center)

            Column() {
              ForEach(this.sources, (source: DavSource, index: number) => {
                if (index > 0) {
                  Divider().strokeWidth(1).color(this.tone().line)
                }
                Row() {
                  Text('▤')
                    .fontSize(19)
                    .fontColor(this.targetSourceId === source.id ? this.tone().accent : this.tone().muted)
                    .width(24)
                    .textAlign(TextAlign.Center)
                  Text(source.name)
                    .fontSize(16)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.targetSourceId === source.id ? this.tone().accent : this.tone().ink)
                    .layoutWeight(1)
                    .margin({ left: 8 })
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  if (this.targetSourceId === source.id) {
                    Text('✓')
                      .fontSize(17)
                      .fontColor(this.tone().accent)
                  }
                }
                .width('100%')
                .padding({ top: 12, bottom: 12 })
                .alignItems(VerticalAlign.Center)
                .accessibilityText('选择同步书源 ' + source.name)
                .onClick(() => {
                  this.selectTargetSource(source);
                })
              }, (source: DavSource) => source.id)

              if (this.sources.length === 0) {
                Row() {
                  Text('尚未添加 WebDAV 书源。')
                    .fontSize(13)
                    .fontColor(this.tone().muted)
                }
                .width('100%')
                .padding({ top: 12, bottom: 12 })
              }

              Divider().strokeWidth(1).color(this.tone().line)
              Row() {
                Text('＋ 添加 WebDAV 书源')
                  .fontSize(15)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.tone().accent)
              }
              .width('100%')
              .padding({ top: 12, bottom: 12 })
              .alignItems(VerticalAlign.Center)
              .onClick(() => {
                this.addSourceFromTarget();
              })
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 2, bottom: 2 })
            .backgroundColor(this.tone().card)
            .borderRadius(20)
            .border({ width: 0.5, color: this.tone().line })
            .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })

            Row() {
              Text('同步目录')
                .fontSize(16)
                .fontWeight(FontWeight.Bold)
                .fontColor(this.tone().ink)
            }
            .width('100%')
            .height(40)
            .margin({ top: 16, bottom: 6 })
            .alignItems(VerticalAlign.Center)

            Column() {
              TextInput({ text: this.targetRootPath, placeholder: '可写目录（留空为服务根目录）' })
                .width('100%')
                .height(44)
                .backgroundColor(this.tone().fill)
                .borderRadius(13)
                .fontSize(15)
                .fontColor(this.tone().ink)
                .placeholderColor(this.tone().faint)
                .placeholderFont({ size: 15 })
                .padding({ left: 13, right: 13 })
                .caretColor(this.tone().accent)
                .onChange((value: string) => {
                  this.targetRootPath = value;
                })
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .backgroundColor(this.tone().card)
            .borderRadius(20)
            .border({ width: 0.5, color: this.tone().line })
            .shadow({ radius: 14, color: this.tone().shadow, offsetX: 0, offsetY: 4 })

            Text('选择可写目录，留空使用服务根目录。')
              .fontSize(13)
              .fontColor(this.tone().muted)
              .margin({ left: 4, top: 8 })

            if (this.targetError !== '') {
              Row() {
                Text(this.targetError)
                  .fontSize(13)
                  .fontColor(this.tone().danger)
                  .layoutWeight(1)
                  .maxLines(3)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text('轻点关闭')
                  .fontSize(12)
                  .fontColor(this.tone().muted)
                  .margin({ left: 8 })
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .backgroundColor(this.tone().dangerSoft)
              .borderRadius(14)
              .margin({ top: 10 })
              .onClick(() => {
                this.targetError = '';
              })
            }

            Row() {
              Text(this.targetBusy ? '保存中…' : '设为同步目录')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.targetSaveEnabled() ? this.tone().onAccent : this.tone().accent)
            }
            .width('100%')
            .height(48)
            .borderRadius(24)
            .backgroundColor(this.targetSaveEnabled() ? this.tone().accent : this.tone().soft)
            .opacity(this.targetSaveEnabled() ? 1 : 0.55)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .margin({ top: 14 })
            .onClick(() => {
              this.applyTarget();
            })

            Row() {
              Text('取消同步')
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(!this.targetBusy && this.syncStatus !== null && this.syncStatus.target !== null ?
                  this.tone().danger : this.tone().faint)
            }
            .width('100%')
            .height(44)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .margin({ top: 6, bottom: 10 })
            .onClick(() => {
              this.clearTarget();
            })
          }
          .width('100%')
          .padding({ top: 2, bottom: 8 })
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.None)
      }
      .width(this.wide ? 440 : '100%')
      .height(this.wide ? '86%' : '76%')
      .backgroundColor(this.tone().card)
      .borderRadius({ topLeft: 30, topRight: 30, bottomLeft: this.wide ? 28 : 0, bottomRight: this.wide ? 28 : 0 })
      .padding({ left: 20, right: 20, top: 10, bottom: 6 })
      .shadow({ radius: 28, color: this.tone().shadow, offsetX: 0, offsetY: 2 })
      .onClick(() => {
      })
    }
    .width('100%')
    .height('100%')
  }

  build() {
    Stack() {
      if (this.wide) {
        Row() {
          Column() {
            this.MainPane()
          }
          .width('42%')
          .constraintSize({ minWidth: 300, maxWidth: 400 })
          .height('100%')

          Divider()
            .vertical(true)
            .strokeWidth(1)
            .color(this.tone().line)
            .height('100%')

          Column() {
            this.BrowserPane()
          }
          .layoutWeight(1)
          .height('100%')
        }
        .width('100%')
        .height('100%')
        .alignItems(VerticalAlign.Top)
      } else {
        if (this.view === 'browser') {
          this.BrowserPane()
        } else {
          this.MainPane()
        }
      }

      if (this.editorOpen) {
        this.EditorOverlay()
      }
      if (this.targetOpen) {
        this.TargetOverlay()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.tone().bg)
  }
}
