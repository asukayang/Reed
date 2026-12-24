import { call, Book } from '../Core';

interface Palette {
  bg: string;
  card: string;
  surface: string;
  surfaceHover: string;
  text: string;
  textMuted: string;
  textFaint: string;
  chip: string;
  chipText: string;
  accent: string;
  onAccent: string;
  accentSoft: string;
  border: string;
  danger: string;
  generatedCover: string;
  generatedInk: string;
  scrim: string;
}

interface BookIdArgs {
  bookId: string;
}

interface QueryArgs {
  query: string;
}

interface FulltextSample {
  section: number;
  label: string;
  start: number;
  before: string;
  matched: string;
  after: string;
}

interface FulltextMatches {
  count: number;
  samples: FulltextSample[];
}

interface FulltextHit {
  section: number;
  start: number;
  term: string;
}

interface SearchLocator {
  query: string;
  hit: FulltextHit;
}

interface SearchGroup {
  book: Book;
  matches: FulltextMatches;
}

interface BookCacheInfo {
  bookId: string;
  cached: boolean;
  hasRemote: boolean;
}

interface ShelfStatus {
  label: string;
  tone: string;
  icon: string;
}

interface FilterItem {
  value: string;
  label: string;
}

interface ScopeItem {
  value: string;
  label: string;
}

interface AppearanceItem {
  value: string;
  label: string;
}

const FILTER_ITEMS: FilterItem[] = [
  { value: 'all', label: '全部' },
  { value: 'ebook', label: '电子书' },
  { value: 'comic', label: '漫画' }
];

const SCOPE_ITEMS: ScopeItem[] = [
  { value: 'title', label: '书名 / 作者' },
  { value: 'fulltext', label: '全文搜索' }
];

const APPEARANCE_ITEMS: AppearanceItem[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
];

@Component
export struct Shelf {
  @Prop dark: boolean = false;
  @Prop wide: boolean = false;
  @Prop books: Book[] = [];
  @Prop busy: boolean = false;
  onOpen: (id: string, locator: string) => void = () => {};
  onImport: (folder: boolean) => void = () => {};
  onTheme: (mode: string) => void = () => {};
  onRefresh: () => void = () => {};
  @Prop appearance: string = 'system';
  @Prop @Watch('indexStatusChanged') indexStatus: string = '';
  @Prop @Watch('back') backTick: number = 0;
  onDepth: (v: boolean) => void = () => {};

  @State filter: string = 'all';
  @State searchOpen: boolean = false;
  @State searchScope: string = 'title';
  @State query: string = '';
  @State fullResults: Record<string, FulltextMatches> = {};
  @State fullTerm: string = '';
  @State fullState: string = 'idle';
  @State appearanceOpen: boolean = false;
  @State importOpen: boolean = false;
  @State menuBook: Book | null = null;
  @State cacheMenuId: string = '';
  @State actionError: string = '';
  @State viewWidth: number = 390;
  @State viewHeight: number = 800;
  @State coverFailed: string[] = [];

  private shelfScroller: Scroller = new Scroller();
  private fullScroller: Scroller = new Scroller();
  private shelfScrollY: number = 0;
  private restoring: boolean = false;
  private searchTimer: number = -1;
  private restoreTimer: number = -1;
  private searchSeq: number = 0;
  private ensuring: string[] = [];

  aboutToAppear(): void {
    this.onDepth(false);
  }

  aboutToDisappear(): void {
    this.cancelSearchTimer();
    if (this.restoreTimer >= 0) {
      clearTimeout(this.restoreTimer);
      this.restoreTimer = -1;
    }
  }

  indexStatusChanged(propName: string): void {
    if (this.fulltextActive() && this.titleQuery().length > 0) {
      this.scheduleFulltextSearch();
    }
  }

  back(propName: string): void {
    if (this.menuBook !== null) {
      this.closeMenu();
      return;
    }
    if (this.importOpen) {
      this.importOpen = false;
      this.updateDepth();
      return;
    }
    if (this.appearanceOpen) {
      this.appearanceOpen = false;
      this.updateDepth();
      return;
    }
    if (!this.wide && this.searchOpen) {
      this.closeSearch();
      return;
    }
    this.onDepth(false);
  }

  private updateDepth(): void {
    const intercept: boolean = this.menuBook !== null || this.importOpen || this.appearanceOpen ||
      (!this.wide && this.searchOpen);
    this.onDepth(intercept);
  }

  private palette(): Palette {
    if (this.dark) {
      const darkPalette: Palette = {
        bg: '#141416',
        card: '#1C1C20',
        surface: '#202025',
        surfaceHover: '#29292E',
        text: '#E4E2DD',
        textMuted: '#9A9790',
        textFaint: '#6B6862',
        chip: '#242429',
        chipText: '#D6D3CC',
        accent: '#E59570',
        onAccent: '#141416',
        accentSoft: 'rgba(229, 149, 112, 0.18)',
        border: 'rgba(255, 255, 255, 0.08)',
        danger: '#FF9586',
        generatedCover: '#25252A',
        generatedInk: '#E4E2DD',
        scrim: 'rgba(0, 0, 0, 0.58)'
      };
      return darkPalette;
    }
    const lightPalette: Palette = {
      bg: '#FAF9F6',
      card: '#FFFFFF',
      surface: '#EFECE6',
      surfaceHover: '#E8E3DA',
      text: '#1F1E1C',
      textMuted: '#6E6A63',
      textFaint: '#A39E93',
      chip: '#EFEBE4',
      chipText: '#3B3732',
      accent: '#B85D3B',
      onAccent: '#FFFFFF',
      accentSoft: 'rgba(184, 93, 59, 0.12)',
      border: 'rgba(31, 30, 28, 0.08)',
      danger: '#AF3B2D',
      generatedCover: '#EAE0CC',
      generatedInk: '#44392B',
      scrim: 'rgba(11, 10, 9, 0.42)'
    };
    return lightPalette;
  }

  private pageX(): number {
    return this.wide ? 24 : 18;
  }

  private gridGap(): number {
    return 12;
  }

  private columnCount(): number {
    const w: number = this.viewWidth;
    if (w < 320) {
      return 2;
    }
    if (w < 480) {
      return 3;
    }
    if (w < 600) {
      return 4;
    }
    if (w < 760) {
      return 5;
    }
    return 6;
  }

  private coverWidth(): number {
    const cols: number = this.columnCount();
    const usable: number = this.viewWidth - this.pageX() * 2 - this.gridGap() * (cols - 1);
    return Math.max(44, Math.floor(usable / cols));
  }

  private menuWidth(): number {
    return Math.min(276, Math.max(216, this.viewWidth - 116));
  }

  private menuCoverWidth(): number {
    if (this.isLandscapeMenu()) {
      return 112;
    }
    if (this.viewHeight >= 760) {
      return 148;
    }
    if (this.viewHeight >= 620) {
      return 132;
    }
    return 108;
  }

  private isLandscapeMenu(): boolean {
    return this.viewHeight < 500 && this.viewWidth > 640;
  }

  private wideSearchWidth(): number {
    return Math.min(300, Math.max(180, this.viewWidth - 420));
  }

  private emptyButtonWidth(): number {
    return Math.min(280, Math.max(190, Math.round(this.viewWidth * 0.62)));
  }

  private titleQuery(): string {
    return this.query.trim();
  }

  private fulltextActive(): boolean {
    return this.searchScope === 'fulltext' && (this.searchOpen || this.wide);
  }

  private titleSearchActive(): boolean {
    return !this.fulltextActive() && this.titleQuery().length > 0;
  }

  private fold(value: string): string {
    let out: string = '';
    for (let i: number = 0; i < value.length; i++) {
      const code: number = value.charCodeAt(i);
      const ch: string = value.charAt(i);
      if (code === 0xFEFF || code === 0x00AD || code === 0x200B) {
        continue;
      }
      if (ch.trim().length === 0) {
        continue;
      }
      if (code >= 65 && code <= 90) {
        out += String.fromCharCode(code + 32);
      } else {
        out += ch;
      }
    }
    return out;
  }

  private authorText(book: Book): string {
    return book.author !== null ? book.author : '';
  }

  private formatLabel(book: Book): string {
    if (book.format === 'folder') {
      return '图片';
    }
    return book.format.toUpperCase();
  }

  private coverUrl(book: Book): string {
    if (book.coverUrl !== undefined && book.coverUrl.length > 0) {
      return book.coverUrl;
    }
    if (book.coverPath !== null && book.coverPath.length > 0) {
      return book.coverPath;
    }
    return '';
  }

  private readAt(book: Book): string {
    if (book.lastReadAt !== null && book.lastReadAt.length > 0) {
      return book.lastReadAt;
    }
    if (book.progress !== null) {
      return book.progress.updatedAt;
    }
    return '';
  }

  private progressRatio(book: Book): number {
    if (book.progress === null) {
      return 0;
    }
    const value: number = book.progress.percentage;
    if (value <= 0) {
      return 0;
    }
    if (value >= 1) {
      return 1;
    }
    return value;
  }

  private progressPercent(book: Book): number {
    return Math.round(this.progressRatio(book) * 100);
  }

  private progressWidth(book: Book): string {
    return (this.progressRatio(book) * 100) + '%';
  }

  private cloudState(book: Book): string {
    if (book.cloud === undefined) {
      return 'local';
    }
    return book.cloud.state;
  }

  private localAvailable(book: Book): boolean {
    if (book.cloud === undefined) {
      return true;
    }
    return book.cloud.localAvailable;
  }

  private isCloudError(book: Book): boolean {
    if (book.cloud === undefined) {
      return false;
    }
    return book.cloud.state === 'error';
  }

  private needsDownload(book: Book): boolean {
    return book.id.startsWith('cloud:') || !this.localAvailable(book);
  }

  private statusFor(book: Book): ShelfStatus {
    const state: string = this.cloudState(book);
    if (state === 'cloud') {
      const cloudStatus: ShelfStatus = { label: '', tone: 'cloud', icon: '☁' };
      return cloudStatus;
    }
    if (state === 'error') {
      const errorStatus: ShelfStatus = { label: '', tone: 'danger', icon: '!' };
      return errorStatus;
    }
    if (state === 'uploadPending') {
      const pendingStatus: ShelfStatus = { label: '待同步', tone: 'muted', icon: '' };
      return pendingStatus;
    }
    if (state === 'uploading') {
      const uploadingStatus: ShelfStatus = {
        label: '上传中 ' + Math.round(this.transferRatio(book) * 100) + '%',
        tone: 'accent',
        icon: ''
      };
      return uploadingStatus;
    }
    if (state === 'downloading') {
      const downloadingStatus: ShelfStatus = {
        label: '下载中 ' + Math.round(this.transferRatio(book) * 100) + '%',
        tone: 'accent',
        icon: ''
      };
      return downloadingStatus;
    }
    const normalStatus: ShelfStatus = { label: '', tone: 'normal', icon: '' };
    return normalStatus;
  }

  private transferRatio(book: Book): number {
    if (book.cloud === undefined || book.cloud.progress === null) {
      return 0;
    }
    const value: number = book.cloud.progress;
    if (value <= 0) {
      return 0;
    }
    if (value >= 1) {
      return 1;
    }
    return value;
  }

  private statusColor(tone: string): string {
    const p: Palette = this.palette();
    if (tone === 'accent') {
      return p.accent;
    }
    if (tone === 'danger') {
      return p.danger;
    }
    return p.textMuted;
  }

  private menuStatusLabel(book: Book): string {
    const state: string = this.cloudState(book);
    if (state === 'cloud') {
      return '仅云端';
    }
    if (state === 'ready') {
      return '已同步';
    }
    if (state === 'uploadPending') {
      return '待同步';
    }
    if (state === 'uploading') {
      return '上传中 ' + Math.round(this.transferRatio(book) * 100) + '%';
    }
    if (state === 'downloading') {
      return '下载中 ' + Math.round(this.transferRatio(book) * 100) + '%';
    }
    if (state === 'error') {
      return this.localAvailable(book) ? '上传失败' : '下载失败';
    }
    return '本机可读';
  }

  private formatBytes(bytes: number): string {
    if (bytes <= 0) {
      return '';
    }
    if (bytes < 1024 * 1024) {
      return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    }
    if (bytes < 1024 * 1024 * 1024) {
      return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }
    return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  }

  private menuMeta(book: Book): string {
    let meta: string = this.formatLabel(book) + ' · ' + this.menuStatusLabel(book);
    const size: string = this.formatBytes(book.byteSize);
    if (size.length > 0) {
      meta += ' · ' + size;
    }
    return meta;
  }

  private continueMeta(book: Book): string {
    let meta: string = this.formatLabel(book);
    const label: string = this.statusFor(book).label;
    if (label.length > 0) {
      meta += ' · ' + label;
    }
    if (book.progress !== null && book.progress.locator.kind === 'comic') {
      const page: number | undefined = book.progress.locator.pageIndex;
      if (page !== undefined) {
        meta += ' · 第 ' + (page + 1) + ' 页';
      }
    }
    return meta;
  }

  private readableTitle(book: Book): string {
    if (book.title.length > 0) {
      return book.title;
    }
    return '未命名书籍';
  }

  private coverFontSize(width: number): number {
    if (width < 84) {
      return 13;
    }
    if (width < 130) {
      return 16;
    }
    return 19;
  }

  private bookKey(book: Book): string {
    const pct: number = Math.round(this.progressRatio(book) * 1000);
    const author: string = this.authorText(book);
    const cover: string = this.coverUrl(book);
    let cloudKey: string = 'none';
    if (book.cloud !== undefined) {
      const transfer: string = book.cloud.progress !== null ? String(book.cloud.progress) : '-';
      cloudKey = book.cloud.state + ':' + String(book.cloud.localAvailable) + ':' + transfer;
    }
    return book.id + '|' + book.title + '|' + author + '|' + cover + '|' + book.format + '|' + pct + '|' + cloudKey + '|' + this.coverWidth() + '|' + this.columnCount();
  }

  private searchGroupKey(group: SearchGroup): string {
    let key: string = group.book.id + '|' + this.bookKey(group.book) + '|' + group.matches.count;
    for (let i: number = 0; i < group.matches.samples.length; i++) {
      const sample: FulltextSample = group.matches.samples[i];
      key += '|' + sample.section + ':' + sample.start + ':' + sample.before + ':' + sample.matched + ':' + sample.after;
    }
    return key;
  }

  private sampleKey(bookId: string, sample: FulltextSample, index: number): string {
    return bookId + ':' + index + ':' + sample.section + ':' + sample.start + ':' + sample.matched;
  }

  private filteredBooks(): Book[] {
    const out: Book[] = [];
    const needle: string = this.titleQuery().toLowerCase();
    for (let i: number = 0; i < this.books.length; i++) {
      const book: Book = this.books[i];
      if (this.filter !== 'all' && book.mediaType !== this.filter) {
        continue;
      }
      if (needle.length > 0) {
        const haystack: string = (this.readableTitle(book) + ' ' + this.authorText(book)).toLowerCase();
        if (!haystack.includes(needle)) {
          continue;
        }
      }
      out.push(book);
    }
    return out;
  }

  private recentBook(): Book | null {
    const candidates: Book[] = [];
    for (let i: number = 0; i < this.books.length; i++) {
      const book: Book = this.books[i];
      if (book.progress !== null && this.readAt(book).length > 0) {
        candidates.push(book);
      }
    }
    if (candidates.length === 0) {
      return null;
    }
    candidates.sort((a: Book, b: Book) => this.readAt(b).localeCompare(this.readAt(a)));
    return candidates[0];
  }

  private bookA11y(book: Book): string {
    let text: string = this.readableTitle(book);
    const author: string = this.authorText(book);
    if (author.length > 0) {
      text += '，' + author;
    }
    text += '，' + this.formatLabel(book);
    const status: ShelfStatus = this.statusFor(book);
    if (status.label.length > 0) {
      text += '，' + status.label;
    } else if (status.tone === 'cloud') {
      text += '，仅云端';
    } else if (status.tone === 'danger') {
      text += '，' + this.menuStatusLabel(book);
    }
    if (book.progress !== null) {
      text += '，已读 ' + this.progressPercent(book) + '%';
    }
    return text;
  }

  private continueA11y(book: Book): string {
    return '继续阅读 ' + this.bookA11y(book);
  }

  private markCoverFailed(bookId: string): void {
    if (this.coverFailed.indexOf(bookId) < 0) {
      this.coverFailed = this.coverFailed.concat(bookId);
    }
  }

  private coverFailedFor(bookId: string): boolean {
    return this.coverFailed.indexOf(bookId) >= 0;
  }

  // ---------- search ----------

  private cancelSearchTimer(): void {
    if (this.searchTimer >= 0) {
      clearTimeout(this.searchTimer);
      this.searchTimer = -1;
    }
  }

  private cancelRestoreTimer(): void {
    if (this.restoreTimer >= 0) {
      clearTimeout(this.restoreTimer);
      this.restoreTimer = -1;
    }
  }

  private scheduleFulltextSearch(): void {
    this.cancelSearchTimer();
    const raw: string = this.titleQuery();
    if (!this.fulltextActive() || raw.length === 0) {
      this.searchSeq++;
      this.fullState = 'idle';
      this.fullResults = {};
      this.fullTerm = '';
      return;
    }
    const term: string = this.fold(raw);
    if (this.fullTerm !== term) {
      this.searchSeq++;
      this.fullState = 'loading';
      this.fullResults = {};
      this.fullTerm = '';
    } else if (this.fullState === 'error' || this.fullState === 'idle') {
      this.fullState = 'loading';
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = -1;
      this.runFulltextSearch();
    }, 180);
  }

  private runFulltextSearch(): void {
    const raw: string = this.titleQuery();
    if (!this.fulltextActive() || raw.length === 0) {
      return;
    }
    const term: string = this.fold(raw);
    const req: number = ++this.searchSeq;
    if (this.fullTerm !== term) {
      this.fullState = 'loading';
      this.fullResults = {};
    }
    const args: QueryArgs = { query: term };
    call<Record<string, FulltextMatches>>('search_library', args).then((result: Record<string, FulltextMatches>) => {
      if (req !== this.searchSeq) {
        return;
      }
      if (!this.fulltextActive() || this.fold(this.titleQuery()) !== term) {
        return;
      }
      this.fullResults = result;
      this.fullTerm = term;
      this.fullState = 'done';
    }).catch(() => {
      if (req !== this.searchSeq) {
        return;
      }
      if (!this.fulltextActive() || this.fold(this.titleQuery()) !== term) {
        return;
      }
      this.fullResults = {};
      this.fullTerm = term;
      this.fullState = 'error';
    });
  }

  private fulltextEligible(book: Book): boolean {
    if (book.mediaType !== 'ebook') {
      return false;
    }
    if (book.format !== 'epub' && book.format !== 'txt' && book.format !== 'pdf') {
      return false;
    }
    if (book.id.startsWith('cloud:')) {
      return false;
    }
    return this.localAvailable(book);
  }

  private searchGroups(): SearchGroup[] {
    const out: SearchGroup[] = [];
    const term: string = this.fold(this.titleQuery());
    if (term.length === 0 || this.fullTerm !== term) {
      return out;
    }
    for (let i: number = 0; i < this.books.length; i++) {
      const book: Book = this.books[i];
      if (!this.fulltextEligible(book)) {
        continue;
      }
      const matches: FulltextMatches | undefined = this.fullResults[book.id];
      if (matches !== undefined && matches.count > 0) {
        const group: SearchGroup = { book: book, matches: matches };
        out.push(group);
      }
    }
    return out;
  }

  private searchTotal(): number {
    const groups: SearchGroup[] = this.searchGroups();
    let total: number = 0;
    for (let i: number = 0; i < groups.length; i++) {
      total += groups[i].matches.count;
    }
    return total;
  }

  private fullSummary(): string {
    const raw: string = this.titleQuery();
    let base: string = '';
    if (raw.length === 0) {
      base = '搜索本机 EPUB、TXT 和 PDF 正文';
    } else if (this.fullState === 'error') {
      base = '搜索失败';
    } else if (this.fullState === 'loading' && this.fullTerm !== this.fold(raw)) {
      base = '搜索中…';
    } else if (this.fullState === 'done' && this.fullTerm === this.fold(raw)) {
      base = '找到 ' + this.searchGroups().length + ' 本书 · ' + this.searchTotal() + ' 处匹配';
    } else {
      base = '搜索中…';
    }
    if (this.indexStatus.length > 0) {
      base += '  ·  ' + this.indexStatus;
    }
    return base;
  }

  private onQueryInput(value: string): void {
    this.query = value;
    if (this.fulltextActive()) {
      this.scheduleFulltextSearch();
    }
  }

  private clearQuery(): void {
    this.query = '';
    if (this.fulltextActive()) {
      this.scheduleFulltextSearch();
    }
  }

  private changeScope(value: string): void {
    if (this.searchScope === value) {
      return;
    }
    this.searchScope = value;
    this.cancelSearchTimer();
    this.searchSeq++;
    this.fullResults = {};
    this.fullTerm = '';
    this.fullState = 'idle';
    if (value === 'fulltext') {
      this.scheduleFulltextSearch();
      setTimeout(() => {
        this.fullScroller.scrollTo({ xOffset: 0, yOffset: 0, animation: false });
      }, 30);
    } else {
      setTimeout(() => {
        this.shelfScroller.scrollTo({ xOffset: 0, yOffset: 0, animation: false });
      }, 30);
    }
  }

  private openSearch(): void {
    if (this.searchOpen) {
      return;
    }
    this.cancelSearchTimer();
    this.cancelRestoreTimer();
    this.searchSeq++;
    this.restoring = true;
    this.query = '';
    this.searchScope = 'title';
    this.fullResults = {};
    this.fullTerm = '';
    this.fullState = 'idle';
    this.appearanceOpen = false;
    this.importOpen = false;
    this.searchOpen = true;
    this.updateDepth();
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = -1;
      this.shelfScroller.scrollTo({ xOffset: 0, yOffset: 0, animation: false });
      this.restoring = false;
    }, 40);
  }

  private closeSearch(): void {
    if (!this.searchOpen) {
      return;
    }
    this.cancelSearchTimer();
    this.cancelRestoreTimer();
    this.searchSeq++;
    this.restoring = true;
    this.query = '';
    this.searchScope = 'title';
    this.fullResults = {};
    this.fullTerm = '';
    this.fullState = 'idle';
    this.searchOpen = false;
    this.appearanceOpen = false;
    this.importOpen = false;
    this.updateDepth();
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = -1;
      this.shelfScroller.scrollTo({ xOffset: 0, yOffset: this.shelfScrollY, animation: false });
      this.restoring = false;
    }, 50);
  }

  private onShelfScroll(yOffset: number): void {
    if (this.restoring || this.searchOpen || this.fulltextActive() || this.titleQuery().length > 0) {
      return;
    }
    this.shelfScrollY = Math.max(0, yOffset);
  }

  private hitLocator(sample: FulltextSample): string {
    const hit: FulltextHit = {
      section: sample.section,
      start: sample.start,
      term: this.fold(this.query)
    };
    const locator: SearchLocator = { query: this.query, hit: hit };
    return JSON.stringify(locator);
  }

  private openHit(book: Book, sample: FulltextSample): void {
    this.onOpen(book.id, this.hitLocator(sample));
  }

  // ---------- popovers ----------

  private toggleAppearance(): void {
    this.importOpen = false;
    this.appearanceOpen = !this.appearanceOpen;
    this.updateDepth();
  }

  private toggleImport(): void {
    if (this.busy) {
      return;
    }
    this.appearanceOpen = false;
    this.importOpen = !this.importOpen;
    this.updateDepth();
  }

  private closePopovers(): void {
    if (this.appearanceOpen || this.importOpen) {
      this.appearanceOpen = false;
      this.importOpen = false;
      this.updateDepth();
    }
  }

  private chooseTheme(mode: string): void {
    this.appearanceOpen = false;
    this.updateDepth();
    this.onTheme(mode);
  }

  private chooseImport(folder: boolean): void {
    if (this.busy) {
      return;
    }
    this.importOpen = false;
    this.updateDepth();
    this.onImport(folder);
  }

  // ---------- book menu and actions ----------

  private showBookMenu(book: Book): void {
    this.closePopovers();
    this.actionError = '';
    this.menuBook = book;
    this.cacheMenuId = '';
    this.updateDepth();
    if (!book.id.startsWith('cloud:')) {
      this.loadCacheState(book.id);
    }
  }

  private closeMenu(): void {
    if (this.menuBook === null) {
      return;
    }
    this.menuBook = null;
    this.cacheMenuId = '';
    this.updateDepth();
  }

  private loadCacheState(bookId: string): void {
    const args: BookIdArgs = { bookId: bookId };
    call<BookCacheInfo>('get_book_cache', args).then((cache: BookCacheInfo) => {
      if (this.menuBook !== null && this.menuBook.id === bookId && cache.cached && cache.hasRemote) {
        this.cacheMenuId = bookId;
      }
    }).catch(() => {});
  }

  private errorText(error: Error): string {
    if (error.message !== undefined && error.message.length > 0) {
      return error.message;
    }
    return '操作失败';
  }

  private openBook(book: Book, locator: string): void {
    if (locator.length > 0) {
      this.onOpen(book.id, locator);
      return;
    }
    if (this.needsDownload(book)) {
      this.ensureLocal(book, true);
      return;
    }
    this.onOpen(book.id, '');
  }

  private async ensureLocal(book: Book, openAfter: boolean): Promise<void> {
    if (this.ensuring.indexOf(book.id) >= 0) {
      return;
    }
    this.ensuring = this.ensuring.concat(book.id);
    const args: BookIdArgs = { bookId: book.id };
    try {
      const local: Book = await call<Book>('ensure_book', args);
      this.actionError = '';
      this.onRefresh();
      if (openAfter) {
        this.onOpen(local.id, '');
      }
    } catch (error) {
      this.actionError = this.errorText(error as Error);
      this.onRefresh();
    } finally {
      this.ensuring = this.ensuring.filter((id: string) => id !== book.id);
    }
  }

  private async syncNow(): Promise<void> {
    try {
      await call<Object>('sync_library');
      this.actionError = '';
      this.onRefresh();
    } catch (error) {
      this.actionError = this.errorText(error as Error);
      this.onRefresh();
    }
  }

  private retryTransfer(book: Book): void {
    if (!this.localAvailable(book)) {
      this.ensureLocal(book, false);
      return;
    }
    this.syncNow();
  }

  private async clearCache(book: Book): Promise<void> {
    const args: BookIdArgs = { bookId: book.id };
    try {
      await call<null>('clear_book_cache', args);
      this.cacheMenuId = '';
      this.actionError = '';
      this.onRefresh();
    } catch (error) {
      this.actionError = this.errorText(error as Error);
    }
  }

  private async hideLocal(book: Book): Promise<void> {
    const args: BookIdArgs = { bookId: book.id };
    try {
      await call<null>('remove_book', args);
      this.actionError = '';
      this.onRefresh();
    } catch (error) {
      this.actionError = this.errorText(error as Error);
    }
  }

  private async removeShared(book: Book): Promise<void> {
    const args: BookIdArgs = { bookId: book.id };
    try {
      await call<null>('remove_library_book', args);
      this.actionError = '';
      this.onRefresh();
    } catch (error) {
      this.actionError = this.errorText(error as Error);
    }
  }

  private canSyncLocal(book: Book): boolean {
    if (this.localAvailable(book) || this.isCloudError(book)) {
      return false;
    }
    return this.cloudState(book) !== 'downloading';
  }

  private canRetry(book: Book): boolean {
    return this.isCloudError(book);
  }

  private showRead(book: Book): boolean {
    return !this.isCloudError(book) || this.localAvailable(book);
  }

  private canClearCache(book: Book): boolean {
    return this.menuBook !== null && this.cacheMenuId === book.id;
  }

  private canRemoveShared(book: Book): boolean {
    if (book.cloud === undefined) {
      return false;
    }
    return book.cloud.remoteAvailable && book.cloud.indexed;
  }

  private retryLabel(book: Book): string {
    if (this.localAvailable(book)) {
      return '重试上传';
    }
    return '重试下载';
  }

  private closeMenuAndEnsure(book: Book): void {
    this.closeMenu();
    this.ensureLocal(book, false);
  }

  private closeMenuAndRetry(book: Book): void {
    this.closeMenu();
    this.retryTransfer(book);
  }

  private closeMenuAndRead(book: Book): void {
    this.closeMenu();
    this.openBook(book, '');
  }

  private closeMenuAndClearCache(book: Book): void {
    this.closeMenu();
    this.clearCache(book);
  }

  private closeMenuAndHideLocal(book: Book): void {
    this.closeMenu();
    this.hideLocal(book);
  }

  private closeMenuAndRemoveShared(book: Book): void {
    this.closeMenu();
    this.removeShared(book);
  }

  // ---------- header / controls ----------

  @Builder magnifier(size: number, color: string) {
    Stack() {
      Row()
        .width(size * 0.56)
        .height(size * 0.56)
        .borderRadius(size)
        .border({width:1.8,color:color})
        .position({ x: size * 0.08, y: size * 0.08 })
      Row()
        .width(1.8)
        .height(size * 0.32)
        .backgroundColor(color)
        .borderRadius(1)
        .rotate({ angle: -45 })
        .position({ x: size * 0.61, y: size * 0.64 })
    }
    .width(size)
    .height(size)
  }

  @Builder appearanceButton() {
    Row() {
      Text('◐')
        .fontSize(21)
        .fontColor(this.palette().text)
    }
    .width(42)
    .height(42)
    .borderRadius(21)
    .backgroundColor(this.palette().surface)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.toggleAppearance();
    })
    .accessibilityText('应用外观')
  }

  @Builder searchButton() {
    Row() {
      this.magnifier(20, this.palette().text)
    }
    .width(42)
    .height(42)
    .borderRadius(21)
    .backgroundColor(this.palette().surface)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.openSearch();
    })
    .accessibilityText('搜索书架')
  }

  @Builder plusButton() {
    Row() {
      Text('+')
        .fontSize(25)
        .fontWeight(FontWeight.Regular)
        .fontColor(this.palette().text)
    }
    .width(42)
    .height(42)
    .borderRadius(21)
    .backgroundColor(this.palette().surface)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .opacity(this.busy ? 0.42 : 1)
    .onClick(() => {
      this.toggleImport();
    })
    .accessibilityText(this.busy ? '正在导入书籍' : '导入书籍')
  }

  @Builder backButton() {
    Row() {
      Text('‹')
        .fontSize(30)
        .fontColor(this.palette().text)
        .translate({ y: -2 })
    }
    .width(42)
    .height(42)
    .borderRadius(21)
    .backgroundColor(this.palette().surface)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.closeSearch();
    })
    .accessibilityText('关闭搜索')
  }

  @Builder searchInputBody() {
    Row() {
      TextInput({
        text: this.query,
        placeholder: this.searchScope === 'fulltext' ? '搜索本机正文' : '搜索书名或作者'
      })
        .layoutWeight(1)
        .height('100%')
        .padding({ left: 2, right: 4 })
        .backgroundColor('rgba(0,0,0,0)')
        .borderRadius(0)
        .fontSize(15)
        .fontColor(this.palette().text)
        .placeholderColor(this.palette().textMuted)
        .caretColor(this.palette().accent)
        .enterKeyType(EnterKeyType.Search)
        .onChange((value: string) => {
          this.onQueryInput(value);
        })
        .onSubmit(() => {
          this.runFulltextSearch();
        })
      if (this.query.length > 0) {
        Row() {
          Text('×')
            .fontSize(19)
            .fontColor(this.palette().textMuted)
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.clearQuery();
        })
        .accessibilityText('清空搜索')
      }
    }
    .layoutWeight(1)
    .height('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder searchFieldFlex() {
    Row() {
      this.magnifier(19, this.palette().textMuted)
      Row() {
        this.searchInputBody()
      }
      .layoutWeight(1)
      .height('100%')
      .margin({ left: 6 })
    }
    .height(44)
    .padding({ left: 14, right: 7 })
    .borderRadius(22)
    .backgroundColor(this.palette().surface)
    .alignItems(VerticalAlign.Center)
    .layoutWeight(1)
  }

  @Builder searchFieldWide() {
    Row() {
      this.magnifier(19, this.palette().textMuted)
      Row() {
        this.searchInputBody()
      }
      .layoutWeight(1)
      .height('100%')
      .margin({ left: 6 })
    }
    .width(this.wideSearchWidth())
    .height(44)
    .padding({ left: 14, right: 7 })
    .borderRadius(22)
    .backgroundColor(this.palette().surface)
    .alignItems(VerticalAlign.Center)
  }

  @Builder scopeControl() {
    Row() {
      ForEach(SCOPE_ITEMS, (item: ScopeItem) => {
        Row() {
          Text(item.label)
            .fontSize(13.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.searchScope === item.value ? this.palette().onAccent : this.palette().chipText)
            .maxLines(1)
        }
        .layoutWeight(1)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.searchScope === item.value ? this.palette().accent : 'rgba(0,0,0,0)')
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.changeScope(item.value);
        })
        .accessibilityText(item.label)
      }, (item: ScopeItem) => item.value)
    }
    .width('100%')
    .height(38)
    .padding(3)
    .borderRadius(19)
    .backgroundColor(this.palette().surface)
    .alignItems(VerticalAlign.Center)
  }

  @Builder wideHeaderControls() {
    Row({ space: 10 }) {
      Column() {
        this.scopeControl()
      }
      .width(164)
      this.searchFieldWide()
    }
    .alignItems(VerticalAlign.Center)
  }

  @Builder header() {
    Row({ space: 8 }) {
      if (!this.wide && this.searchOpen) {
        this.backButton()
        this.searchFieldFlex()
      } else if (this.wide) {
        Text('书架')
          .fontSize(30)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().text)
          .letterSpacing(-0.3)
        Blank()
        this.wideHeaderControls()
      } else {
        Text('书架')
          .fontSize(30)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().text)
          .letterSpacing(-0.3)
          .layoutWeight(1)
        this.appearanceButton()
        this.searchButton()
        this.plusButton()
      }
    }
    .width('100%')
    .height(62)
    .padding({ left: this.pageX(), right: this.pageX(), top: 4, bottom: 6 })
    .alignItems(VerticalAlign.Center)
  }

  @Builder filterBar() {
    Row({ space: 8 }) {
      ForEach(FILTER_ITEMS, (item: FilterItem) => {
        Row() {
          Text(item.label)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.filter === item.value ? this.palette().onAccent : this.palette().chipText)
            .maxLines(1)
        }
        .height(36)
        .padding({ left: 18, right: 18 })
        .borderRadius(18)
        .backgroundColor(this.filter === item.value ? this.palette().accent : this.palette().chip)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.closePopovers();
          this.filter = item.value;
        })
        .accessibilityText(item.label)
      }, (item: FilterItem) => item.value)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder secondaryRow() {
    if (!this.wide && this.searchOpen) {
      Row() {
        this.scopeControl()
      }
      .width('100%')
      .padding({ left: this.pageX(), right: this.pageX(), top: 2, bottom: 10 })
    } else if (!this.fulltextActive()) {
      Row() {
        this.filterBar()
      }
      .width('100%')
      .padding({ left: this.pageX(), right: this.pageX(), top: 2, bottom: 10 })
    }
  }

  // ---------- popover panels ----------

  @Builder appearancePanel() {
    Column() {
      ForEach(APPEARANCE_ITEMS, (item: AppearanceItem) => {
        Row() {
          Text(item.label)
            .fontSize(16)
            .fontWeight(this.appearance === item.value ? FontWeight.Medium : FontWeight.Regular)
            .fontColor(this.appearance === item.value ? this.palette().accent : this.palette().text)
            .layoutWeight(1)
          if (this.appearance === item.value) {
            Text('✓')
              .fontSize(15)
              .fontColor(this.palette().accent)
          }
        }
        .width('100%')
        .height(46)
        .padding({ left: 18, right: 16 })
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.chooseTheme(item.value);
        })
        .accessibilityText(item.label)
      }, (item: AppearanceItem) => item.value)
    }
    .width(190)
    .padding({ top: 6, bottom: 6 })
    .backgroundColor(this.palette().card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette().border })
    .shadow({ radius: 22, color: this.dark ? 'rgba(0,0,0,0.5)' : 'rgba(31,26,18,0.18)', offsetX: 0, offsetY: 8 })
    .margin({ top: 58, right: this.pageX() })
  }

  @Builder importRow(glyph: string, label: string, folder: boolean) {
    Row({ space: 10 }) {
      Row() {
        Text(glyph)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().accent)
      }
      .width(28)
      .height(28)
      .borderRadius(8)
      .backgroundColor(this.palette().accentSoft)
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
      Text(label)
        .fontSize(15)
        .fontColor(this.palette().text)
        .layoutWeight(1)
    }
    .width('100%')
    .height(48)
    .padding({ left: 12, right: 16 })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.chooseImport(folder);
    })
    .opacity(this.busy ? 0.45 : 1)
    .accessibilityText(label)
  }

  @Builder importPanel() {
    Column() {
      this.importRow('文', '导入本地文件', false)
      this.importRow('图', '导入图片文件夹', true)
    }
    .width(232)
    .padding({ top: 6, bottom: 6 })
    .backgroundColor(this.palette().card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette().border })
    .shadow({ radius: 22, color: this.dark ? 'rgba(0,0,0,0.5)' : 'rgba(31,26,18,0.18)', offsetX: 0, offsetY: 8 })
    .margin({ top: 58, right: this.pageX() })
  }

  @Builder popoverLayer() {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('rgba(0,0,0,0)')
        .onClick(() => {
          this.closePopovers();
        })
      if (this.appearanceOpen) {
        this.appearancePanel()
      }
      if (this.importOpen) {
        this.importPanel()
      }
    }
    .width('100%')
    .height('100%')
    .zIndex(10)
  }

  // ---------- cover and cards ----------

  @Builder bookCover(book: Book, width: number, showFormat: boolean, showProgress: boolean, radius: number) {
    Stack() {
      Column() {
        Text(this.readableTitle(book))
          .fontSize(this.coverFontSize(width))
          .lineHeight(this.coverFontSize(width) * 1.35)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().generatedInk)
          .textAlign(TextAlign.Center)
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 8, right: 8 })
        Text(this.authorText(book).length > 0 ? this.authorText(book) : this.formatLabel(book))
          .fontSize(10.5)
          .fontColor(this.palette().generatedInk)
          .opacity(0.68)
          .textAlign(TextAlign.Center)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 8 })
          .padding({ left: 8, right: 8 })
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette().generatedCover)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)

      if (this.coverUrl(book).length > 0 && !this.coverFailedFor(book.id)) {
        Image(this.coverUrl(book))
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Cover)
          .onError(() => {
            this.markCoverFailed(book.id);
          })
      }

      if (showFormat) {
        Stack({ alignContent: Alignment.TopStart }) {
          Text(this.formatLabel(book))
            .fontSize(10)
            .fontWeight(FontWeight.Medium)
            .fontColor('#FAF9F6')
            .backgroundColor('rgba(18,18,20,0.74)')
            .borderRadius(5)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .margin({ left: 6, top: 6 })
        }
        .width('100%')
        .height('100%')
        .hitTestBehavior(HitTestMode.None)
      }

      if (showProgress && this.progressRatio(book) > 0) {
        Stack({ alignContent: Alignment.BottomStart }) {
          Row() {
            Row()
              .width(this.progressWidth(book))
              .height('100%')
              .backgroundColor(this.palette().accent)
              .borderRadius(3)
          }
          .width('100%')
          .height(4)
          .backgroundColor('rgba(255,255,255,0.58)')
          .borderRadius(3)
          .clip(true)
        }
        .width('100%')
        .height('100%')
        .padding({ left: 8, right: 8, bottom: 8 })
        .hitTestBehavior(HitTestMode.None)
      }

      if (this.statusFor(book).icon.length > 0) {
        Stack({ alignContent: Alignment.BottomEnd }) {
          Row() {
            Text(this.statusFor(book).icon)
              .fontSize(this.statusFor(book).tone === 'danger' ? 14 : 12)
              .fontWeight(FontWeight.Bold)
              .fontColor('#FAF9F6')
          }
          .width(24)
          .height(24)
          .borderRadius(12)
          .backgroundColor('rgba(22,22,25,0.86)')
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .margin({
            right: 7,
            bottom: showProgress && this.progressRatio(book) > 0 ? 17 : 7
          })
        }
        .width('100%')
        .height('100%')
        .hitTestBehavior(HitTestMode.None)
      }
    }
    .width(width)
    .height(width * 1.5)
    .borderRadius(radius)
    .backgroundColor(this.palette().generatedCover)
    .clip(true)
    .shadow({
      radius: this.dark ? 9 : 7,
      color: this.dark ? 'rgba(0,0,0,0.36)' : 'rgba(21,18,11,0.16)',
      offsetX: 0,
      offsetY: 3
    })
  }

  @Builder sectionTitle(label: string) {
    Text(label === '继续阅读' ? label : label + '（' + this.filteredBooks().length + '）')
      .fontSize(14)
      .lineHeight(19)
      .fontWeight(FontWeight.Bold)
      .fontColor(this.palette().text)
      .margin({ top: 8, bottom: 10 })
      .width('100%')
  }

  @Builder continueCard(book: Book) {
    Row({ space: 14 }) {
      this.bookCover(book, 62, false, false, 8)
      Column({ space: 3 }) {
        Text(this.continueMeta(book))
          .fontSize(12)
          .lineHeight(16)
          .fontColor(this.palette().textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Text(this.readableTitle(book))
          .fontSize(16)
          .lineHeight(22)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().text)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Row({ space: 10 }) {
          Row() {
            Row()
              .width(this.progressWidth(book))
              .height('100%')
              .backgroundColor(this.palette().accent)
              .borderRadius(3)
          }
          .height(5)
          .backgroundColor(this.palette().surface)
          .borderRadius(3)
          .layoutWeight(1)
          .clip(true)
          Text(this.progressPercent(book) + '%')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().textMuted)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .margin({ top: 5 })
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .justifyContent(FlexAlign.Center)
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette().card)
    .borderRadius(22)
    .border({ width: 0.5, color: this.palette().border })
    .alignItems(VerticalAlign.Center)
    .shadow({
      radius: 16,
      color: this.dark ? 'rgba(0,0,0,0.0)' : 'rgba(41,31,16,0.06)',
      offsetX: 0,
      offsetY: 4
    })
    .gesture(
      GestureGroup(GestureMode.Exclusive,
        LongPressGesture({ repeat: false })
          .onAction(() => {
            this.showBookMenu(book);
          }),
        TapGesture({ count: 1, fingers: 1 })
          .onAction(() => {
            this.openBook(book, '');
          })
      )
    )
    .accessibilityText(this.continueA11y(book))
    .accessibilityDescription('轻点继续阅读，长按打开操作菜单')
  }

  @Builder bookCard(book: Book) {
    Column() {
      this.bookCover(book, this.coverWidth(), true, true, 8)
      Text(this.readableTitle(book))
        .fontSize(13)
        .lineHeight(17)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette().text)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ top: 8 })
        .width('100%')
      if (this.statusFor(book).label.length > 0) {
        Text(this.statusFor(book).label)
          .fontSize(11.5)
          .lineHeight(15)
          .fontColor(this.statusColor(this.statusFor(book).tone))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 2 })
          .width('100%')
      }
    }
    .width(this.coverWidth())
    .alignItems(HorizontalAlign.Start)
    .gesture(
      GestureGroup(GestureMode.Exclusive,
        LongPressGesture({ repeat: false })
          .onAction(() => {
            this.showBookMenu(book);
          }),
        TapGesture({ count: 1, fingers: 1 })
          .onAction(() => {
            this.openBook(book, '');
          })
      )
    )
    .accessibilityText(this.bookA11y(book))
    .accessibilityDescription('轻点阅读，长按打开操作菜单')
  }

  // ---------- empty states ----------

  @Builder bookEmptyIcon() {
    Row({ space: 5 }) {
      Column()
        .width(38)
        .height(50)
        .backgroundColor(this.palette().accent)
        .borderRadius({ topLeft: 11, topRight: 3, bottomRight: 3, bottomLeft: 7 })
        .rotate({ angle: -6 })
      Column()
        .width(38)
        .height(50)
        .backgroundColor(this.palette().accent)
        .borderRadius({ topLeft: 3, topRight: 11, bottomRight: 7, bottomLeft: 3 })
        .rotate({ angle: 6 })
    }
    .height(66)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .margin({ bottom: 22 })
  }

  @Builder initialEmpty() {
    Column() {
      this.bookEmptyIcon()
      Text('书架还是空的')
        .fontSize(21)
        .lineHeight(28)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette().text)
        .textAlign(TextAlign.Center)
      Text('从本机选择书籍或图片文件夹。')
        .fontSize(13.5)
        .lineHeight(20)
        .fontColor(this.palette().textMuted)
        .textAlign(TextAlign.Center)
        .margin({ top: 8 })
      Column({ space: 10 }) {
        Row() {
          Text(this.busy ? '导入中…' : '导入本地文件')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().onAccent)
        }
        .width(this.emptyButtonWidth())
        .height(46)
        .borderRadius(23)
        .backgroundColor(this.palette().accent)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .opacity(this.busy ? 0.45 : 1)
        .onClick(() => {
          if (!this.busy) {
            this.onImport(false);
          }
        })
        .accessibilityText('导入本地文件')

        Row() {
          Text('导入图片文件夹')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().accent)
        }
        .width(this.emptyButtonWidth())
        .height(46)
        .borderRadius(23)
        .backgroundColor(this.palette().accentSoft)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .opacity(this.busy ? 0.45 : 1)
        .onClick(() => {
          if (!this.busy) {
            this.onImport(true);
          }
        })
        .accessibilityText('导入图片文件夹')
      }
      .margin({ top: 24 })
      .alignItems(HorizontalAlign.Center)
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .padding({ left: 24, right: 24, bottom: this.wide ? 44 : 96 })
  }

  @Builder emptyShelfMessage() {
    if (this.titleSearchActive()) {
      Column() {
        this.magnifier(42, this.palette().accent)
        Text('没有找到相关书籍')
          .fontSize(20)
          .lineHeight(27)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().text)
          .textAlign(TextAlign.Center)
          .margin({ top: 16 })
        Text('试试其他书名或作者。')
          .fontSize(13.5)
          .lineHeight(20)
          .fontColor(this.palette().textMuted)
          .textAlign(TextAlign.Center)
          .margin({ top: 8 })
      }
      .width('100%')
      .padding({ top: 56, bottom: 32 })
      .alignItems(HorizontalAlign.Center)
    } else {
      Text('当前分类暂无书籍')
        .fontSize(13.5)
        .lineHeight(20)
        .fontColor(this.palette().textMuted)
        .textAlign(TextAlign.Center)
        .width('100%')
        .padding({ top: 52, bottom: 28 })
    }
  }

  // ---------- shelf view ----------

  @Builder shelfContent() {
    Scroll(this.shelfScroller) {
      Column() {
        if (this.titleSearchActive()) {
          this.sectionTitle('搜索结果')
        } else {
          if (this.recentBook() !== null) {
            this.sectionTitle('继续阅读')
            ForEach([this.recentBook() as Book], (recent: Book) => {
              this.continueCard(recent)
            }, (recent: Book) => this.bookKey(recent))
          }
          this.sectionTitle('藏书')
        }

        if (this.filteredBooks().length > 0) {
          Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start, alignItems: ItemAlign.Start }) {
            ForEach(this.filteredBooks(), (book: Book, index: number) => {
              Column() {
                this.bookCard(book)
              }
              .width(this.coverWidth())
              .margin({
                right: ((index + 1) % this.columnCount() === 0) ? 0 : this.gridGap(),
                bottom: 20
              })
            }, (book: Book) => this.bookKey(book))
          }
          .width('100%')
        } else {
          this.emptyShelfMessage()
        }
      }
      .width('100%')
      .padding({ left: this.pageX(), right: this.pageX(), bottom: this.wide ? 44 : 116 })
      .alignItems(HorizontalAlign.Start)
    }
    .align(Alignment.Top)
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .onDidScroll((xOffset: number, yOffset: number) => {
      this.onShelfScroll(yOffset);
    })
  }

  // ---------- fulltext view ----------

  @Builder fullEmpty(title: string, subtitle: string) {
    Column() {
      Text(title)
        .fontSize(19)
        .lineHeight(26)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette().text)
        .textAlign(TextAlign.Center)
      if (subtitle.length > 0) {
        Text(subtitle)
          .fontSize(13.5)
          .lineHeight(20)
          .fontColor(this.palette().textMuted)
          .textAlign(TextAlign.Center)
          .margin({ top: 8 })
      }
    }
    .width('100%')
    .padding({ top: 56, bottom: 32 })
    .alignItems(HorizontalAlign.Center)
  }

  @Builder searchGroupCard(group: SearchGroup) {
    Column() {
      Text(this.readableTitle(group.book) + '  ·  ' + group.matches.count + ' 处')
        .fontSize(16)
        .lineHeight(22)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette().text)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .margin({ bottom: 8 })

      Column() {
        ForEach(group.matches.samples, (sample: FulltextSample, index: number) => {
          Column({ space: 4 }) {
            if (sample.label.length > 0) {
              Text(sample.label)
                .fontSize(12)
                .lineHeight(17)
                .fontColor(this.palette().textMuted)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
            }
            Text() {
              Span(sample.before)
              Span(sample.matched)
                .fontColor(this.palette().accent)
                .fontWeight(FontWeight.Bold)
              Span(sample.after)
            }
            .fontSize(14)
            .lineHeight(22)
            .fontColor(this.palette().text)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ top: 11, bottom: 11 })
          .border({
            width: { top: index === 0 ? 0 : 0.5 },
            color: this.palette().border
          })
          .onClick(() => {
            this.openHit(group.book, sample);
          })
          .accessibilityText((sample.label.length > 0 ? sample.label + '，' : '') + sample.before + sample.matched + sample.after)
        }, (sample: FulltextSample, index: number) => this.sampleKey(group.book.id, sample, index))
      }
      .width('100%')
      .padding({ left: 14, right: 14 })
      .backgroundColor(this.palette().card)
      .borderRadius(18)
      .border({ width: 0.5, color: this.palette().border })
      .clip(true)

      if (group.matches.count > group.matches.samples.length && group.matches.samples.length > 0) {
        Row() {
          Text('查看全部 ' + group.matches.count + ' 处匹配 →')
            .fontSize(13.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().accent)
        }
        .width('100%')
        .padding({ top: 10, bottom: 2 })
        .onClick(() => {
          this.openHit(group.book, group.matches.samples[0]);
        })
        .accessibilityText('查看全部 ' + group.matches.count + ' 处匹配')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .margin({ bottom: 10 })
  }

  @Builder fulltextView() {
    Scroll(this.fullScroller) {
      Column() {
        Text(this.fullSummary())
          .fontSize(13)
          .lineHeight(18)
          .fontColor(this.palette().textMuted)
          .width('100%')
          .margin({ top: 2, bottom: 10 })

        if (this.titleQuery().length > 0) {
          if (this.searchGroups().length > 0) {
            ForEach(this.searchGroups(), (group: SearchGroup) => {
              this.searchGroupCard(group)
            }, (group: SearchGroup) => this.searchGroupKey(group))
          } else if (this.fullState === 'error') {
            this.fullEmpty('搜索失败', '请稍后重试。')
          } else if (this.fullState === 'done' && this.fullTerm === this.fold(this.titleQuery()) && this.indexStatus.length === 0) {
            this.fullEmpty('没有找到相关内容', '试试其他关键词，或等待索引完成后重试。')
          }
        }
      }
      .width('100%')
      .padding({ left: this.pageX(), right: this.pageX(), top: 4, bottom: this.wide ? 44 : 116 })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
  }

  // ---------- error banner ----------

  @Builder errorBanner() {
    Row() {
      Row({ space: 10 }) {
        Text(this.actionError)
          .fontSize(13)
          .lineHeight(18)
          .fontColor(this.palette().text)
          .layoutWeight(1)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text('×')
          .fontSize(18)
          .fontColor(this.palette().textMuted)
          .padding({ left: 4, right: 2 })
          .onClick(() => {
            this.actionError = '';
          })
      }
      .layoutWeight(1)
      .padding({ left: 14, right: 10, top: 10, bottom: 10 })
      .backgroundColor(this.palette().card)
      .borderRadius(14)
      .border({ width: 0.5, color: this.palette().border })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: this.pageX(), right: this.pageX(), top: 4, bottom: 6 })
    .accessibilityText(this.actionError)
  }

  // ---------- long press menu ----------

  @Builder menuRow(label: string, tone: string, right: string, showTopBorder: boolean, action: () => void) {
    Row() {
      Text(label)
        .fontSize(15.5)
        .fontWeight(tone === 'accent' || tone === 'danger' ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(tone === 'danger' ? this.palette().danger : (tone === 'accent' ? this.palette().accent : this.palette().text))
        .layoutWeight(1)
      if (right.length > 0) {
        Text(right)
          .fontSize(12)
          .fontColor(this.palette().textMuted)
          .margin({ left: 8 })
      }
    }
    .width('100%')
    .height(50)
    .padding({ left: 16, right: 16 })
    .alignItems(VerticalAlign.Center)
    .border({
      width: { top: showTopBorder ? 0.5 : 0 },
      color: this.palette().border
    })
    .onClick(action)
    .accessibilityText(label)
  }

  @Builder menuActionGroups(book: Book) {
    Column({ space: 10 }) {
      Column() {
        if (this.canSyncLocal(book)) {
          this.menuRow('同步到本地', 'normal', '', false, () => {
            this.closeMenuAndEnsure(book);
          })
        }
        if (this.canRetry(book)) {
          this.menuRow(this.retryLabel(book), 'accent', '', this.canSyncLocal(book), () => {
            this.closeMenuAndRetry(book);
          })
        }
        if (this.showRead(book)) {
          this.menuRow('继续阅读', 'normal', '', this.canSyncLocal(book) || this.canRetry(book), () => {
            this.closeMenuAndRead(book);
          })
        }
        if (this.canClearCache(book)) {
          this.menuRow('清理本地缓存', 'normal', this.formatBytes(book.byteSize), this.canSyncLocal(book) || this.canRetry(book) || this.showRead(book), () => {
            this.closeMenuAndClearCache(book);
          })
        }
        this.menuRow('本机隐藏', 'normal', '', this.canSyncLocal(book) || this.canRetry(book) || this.showRead(book) || this.canClearCache(book), () => {
          this.closeMenuAndHideLocal(book);
        })
      }
      .width('100%')
      .backgroundColor(this.palette().card)
      .borderRadius(22)
      .border({ width: 0.5, color: this.palette().border })
      .clip(true)

      if (this.canRemoveShared(book)) {
        Column() {
          this.menuRow('从同步书库移除', 'danger', '', false, () => {
            this.closeMenuAndRemoveShared(book);
          })
        }
        .width('100%')
        .backgroundColor(this.palette().card)
        .borderRadius(22)
        .border({ width: 0.5, color: this.palette().border })
        .clip(true)
      }
    }
    .width(this.menuWidth())
    .alignItems(HorizontalAlign.Center)
  }

  @Builder menuHeader(book: Book) {
    Column({ space: 8 }) {
      this.bookCover(book, this.menuCoverWidth(), false, false, 8)
      Text(this.readableTitle(book))
        .fontSize(16)
        .lineHeight(22)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette().text)
        .textAlign(TextAlign.Center)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
      Text(this.menuMeta(book))
        .fontSize(12)
        .lineHeight(16)
        .fontColor(this.palette().textMuted)
        .textAlign(TextAlign.Center)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
    }
    .width(this.menuWidth())
    .alignItems(HorizontalAlign.Center)
  }

  @Builder menuPanel(book: Book) {
    if (this.isLandscapeMenu()) {
      Row({ space: 22 }) {
        this.menuHeader(book)
        Scroll() {
          this.menuActionGroups(book)
        }
        .constraintSize({ maxHeight: Math.max(180, this.viewHeight - 44) })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.None)
      }
      .padding(18)
      .alignItems(VerticalAlign.Center)
    } else {
      Scroll() {
        Column({ space: 14 }) {
          this.menuHeader(book)
          this.menuActionGroups(book)
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 22, bottom: 22 })
        .alignItems(HorizontalAlign.Center)
      }
      .width('100%')
      .constraintSize({ maxHeight: Math.max(260, this.viewHeight - 28) })
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.None)
    }
  }

  @Builder menuOverlay(book: Book) {
    Stack({ alignContent: Alignment.Center }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.dark ? 'rgba(0,0,0,0.62)' : 'rgba(11,10,9,0.44)')
        .onClick(() => {
          this.closeMenu();
        })
      this.menuPanel(book)
    }
    .width('100%')
    .height('100%')
    .zIndex(20)
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        this.header()
        this.secondaryRow()
        if (this.actionError.length > 0) {
          this.errorBanner()
        }
        if (this.fulltextActive()) {
          this.fulltextView()
        } else if (this.books.length === 0 && !this.titleSearchActive()) {
          this.initialEmpty()
        } else {
          this.shelfContent()
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette().bg)
      .zIndex(0)
      .onAreaChange((oldValue: Area, newValue: Area) => {
        const w: number = Number(newValue.width);
        const h: number = Number(newValue.height);
        if (w > 0 && Math.abs(w - this.viewWidth) > 0.5) {
          this.viewWidth = w;
        }
        if (h > 0 && Math.abs(h - this.viewHeight) > 0.5) {
          this.viewHeight = h;
        }
      })

      if (this.appearanceOpen || this.importOpen) {
        this.popoverLayer()
      }

      if (this.menuBook !== null) {
        this.menuOverlay(this.menuBook as Book)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette().bg)
  }
}
