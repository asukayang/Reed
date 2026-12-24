import { call, readSettings, Settings } from '../Core';

interface RawBook {
  id?: string;
  title?: string;
}

interface RawPage {
  pageIndex?: number;
  entryName?: string;
  width?: number;
  height?: number;
}

interface RawManifest {
  book?: RawBook;
  resourceBaseUrl?: string;
  pages?: RawPage[];
  comicDirection?: string;
}

interface ComicPage {
  index: number;
  entryName: string;
  width: number;
  height: number;
}

interface RawLocator {
  kind?: string;
  pageIndex?: number;
  pageName?: string;
  withinPage?: number;
  cfi?: string;
  utf16Offset?: number;
  encoding?: string;
  textVersion?: number;
}

interface ComicLocator {
  kind: string;
  pageIndex: number;
  pageName: string;
  withinPage: number;
}

interface Bookmark {
  id: string;
  bookId?: string;
  locator: RawLocator;
  excerpt?: string | null;
  note?: string | null;
  color?: string | null;
  createdAt?: string;
}

interface ImageSizeEvent {
  width: number;
  height: number;
}

interface SaveSettingsArgs {
  settings: Settings;
}

interface BookIdArgs {
  bookId: string;
}

interface ToggleBookmarkArgs {
  bookId: string;
  locator: ComicLocator;
}

const COLOR_CANVAS: string = '#111113';
const COLOR_PANEL: string = '#F01E1E22';
const COLOR_PANEL_SOLID: string = '#1E1E22';
const COLOR_PILL: string = '#14FFFFFF';
const COLOR_TRACK: string = '#0AFFFFFF';
const COLOR_PILL_ACTIVE: string = '#26E59570';
const COLOR_BORDER: string = '#24FFFFFF';
const COLOR_TEXT: string = '#EBE9E4';
const COLOR_TEXT_MUTED: string = '#ABA8A1';
const COLOR_TEXT_DIM: string = '#77756F';
const COLOR_ACCENT: string = '#E59570';
const COLOR_ON_ACCENT: string = '#3D1706';
const COLOR_BACKDROP: string = '#8C000000';

const TAP_DELAY: number = 260;
const DOUBLE_TAP_DELAY: number = 320;
const AUTO_HIDE_MS: number = 3600;
const DEFAULT_ASPECT: number = 1000 / 1500;

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pageKnown(page: ComicPage): boolean {
  return page.width > 0 && page.height > 0;
}

function pageAspect(page: ComicPage): number {
  if (!pageKnown(page)) return DEFAULT_ASPECT;
  return page.width / page.height;
}

function pageIsWide(page: ComicPage): boolean {
  return pageKnown(page) && page.width > page.height;
}

/** 双页配对：封面单独成组；横向页单独成组；+1 让第二页也单独成组。 */
function buildGroups(pages: ComicPage[], shift: boolean): number[][] {
  const groups: number[][] = [];
  let i = 0;
  while (i < pages.length) {
    const page = pages[i];
    if (i === 0 || (shift && i === 1) || pageIsWide(page) || i + 1 >= pages.length) {
      groups.push([i]);
      i++;
      continue;
    }
    const next = pages[i + 1];
    if (pageIsWide(next)) {
      groups.push([i]);
      i++;
      continue;
    }
    groups.push([i, i + 1]);
    i += 2;
  }
  return groups;
}

function groupOf(groups: number[][], page: number): number {
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    for (let j = 0; j < group.length; j++) {
      if (group[j] === page) return i;
    }
  }
  return 0;
}

function pageIndexAt(tops: number[], offset: number): number {
  let low = 0;
  let high = tops.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (tops[mid] <= offset) low = mid + 1;
    else high = mid - 1;
  }
  if (high < 0) return 0;
  if (high > tops.length - 1) return tops.length - 1;
  return high;
}

function parseLocator(raw: string): RawLocator | null {
  if (raw.length === 0) return null;
  try {
    const value = JSON.parse(raw) as RawLocator;
    if (value && value.kind === 'comic') return value;
  } catch (e) {
    return null;
  }
  return null;
}

@Component
export struct Comic {
  @Prop manifestJson: string = '';
  @Prop initial: string = '';
  @Prop @Watch('jump') target: string = '';
  @Prop @Watch('back') backTick: number = 0;
  @Prop @Watch('foldTurn') turnTick: number = 0;
  private lastTurn: number = 0;
  private foldTurn(): void { this.turn(this.turnTick>this.lastTurn?1:-1,true); this.lastTurn=this.turnTick; }
  onExit: () => void = () => {};
  onPosition: (locator: string, pct: number) => void = () => {};
  onIntent: () => void = () => {};

  @State pages: ComicPage[] = [];
  @State ready: boolean = false;
  @State current: number = 0;
  @State zoom: number = 1;
  @State panX: number = 0;
  @State panY: number = 0;
  @State bars: boolean = false;
  @State sheet: string = '';
  @State jumpText: string = '';
  @State bookmarks: Bookmark[] = [];
  @State comicMode: string = 'double';
  @State comicDir: string = 'rtl';
  @State shift: boolean = false;
  @State boundsW: number = 0;
  @State boundsH: number = 0;
  @State rangeFirst: number = 0;
  @State rangeLast: number = -1;
  @State scrubValue: number = -1;
  @State errorText: string = '';

  private bookId: string = '';
  private bookTitle: string = '';
  private resourceBase: string = '';
  private manifestDirection: string = '';
  private settings: Settings | null = null;
  private modeTouched: boolean = false;
  private dirTouched: boolean = false;
  private settingsDirty: boolean = false;
  private savingSettings: boolean = false;
  private loaded: boolean = false;
  private lastMode: string = '';
  private anchorWithin: number = 0;
  private lastReportedKey: string = '';
  private lastScrubCommitAt: number = 0;
  private lastScrubIndex: number = -1;

  private scroller: Scroller = new Scroller();
  private lastScrollTop: number = -1;
  private programmaticUntil: number = 0;
  private userScrollNotified: boolean = false;
  private webtoonSettling: boolean = false;

  private togglingBookmark: boolean = false;

  // 分页模式手势过程值
  private activeIds: number[] = [];
  private gIgnored: boolean = false;
  private gActive: boolean = false;
  private gStartX: number = 0;
  private gStartY: number = 0;
  private gPanX: number = 0;
  private gPanY: number = 0;
  private gScale: number = 1;
  private gMoved: boolean = false;
  private gPinch: boolean = false;
  private gPinchDist: number = 0;
  private gPinchScale: number = 1;
  private lastTapAt: number = 0;
  private lastTapX: number = 0;
  private lastTapY: number = 0;

  // 条漫轻点检测
  private wTracking: boolean = false;
  private wMoved: boolean = false;
  private wDownAt: number = 0;
  private wDownX: number = 0;
  private wDownY: number = 0;

  private tapTimer: number = -1;
  private hideTimer: number = -1;
  private errorTimer: number = -1;
  private restoreTimer: number = -1;
  private controlTouchAt: number = 0;

  aboutToAppear(): void {
    this.loadManifest();
    this.loadSettings();
    this.loadBookmarks();
  }

  aboutToDisappear(): void {
    this.cancelTap();
    this.cancelAutoHide();
    this.cancelRestore();
    if (this.errorTimer !== -1) {
      clearTimeout(this.errorTimer);
      this.errorTimer = -1;
    }
    this.activeIds = [];
  }

  // ---------- 输入参数 ----------

  jump(propName: string): void {
    this.applyTarget();
  }

  back(propName: string): void {
    if (this.sheet !== '') {
      this.closeSheet();
      return;
    }
    this.onExit();
  }

  private loadManifest(): void {
    this.pages = [];
    this.ready = false;
    this.loaded = false;
    this.bookId = '';
    this.bookTitle = '';
    this.resourceBase = '';
    this.manifestDirection = '';
    this.current = 0;
    this.anchorWithin = 0;
    this.lastReportedKey = '';
    let manifest: RawManifest | null = null;
    try {
      if (this.manifestJson.length > 0) manifest = JSON.parse(this.manifestJson) as RawManifest;
    } catch (e) {
      manifest = null;
    }
    if (manifest === null) return;
    const book = manifest.book;
    if (book) {
      this.bookId = book.id ?? '';
      this.bookTitle = book.title ?? '';
    }
    this.resourceBase = manifest.resourceBaseUrl ?? '';
    const declared = manifest.comicDirection ?? '';
    if (declared === 'rtl' || declared === 'ltr') this.manifestDirection = declared;
    const rawPages: RawPage[] = manifest.pages ?? [];
    const list: ComicPage[] = [];
    for (let i = 0; i < rawPages.length; i++) {
      const rp = rawPages[i];
      const name = rp.entryName ?? '';
      if (name.length === 0) continue;
      const item: ComicPage = { index: i, entryName: name, width: rp.width ?? 0, height: rp.height ?? 0 };
      list.push(item);
    }
    this.pages = list;
    this.ready = list.length > 0;
    if (!this.ready) return;
    const start = parseLocator(this.initial);
    if (start !== null) {
      this.current = this.resolvePageIndex(start, list.length);
      this.anchorWithin = clampNum(start.withinPage ?? 0, 0, 1);
    }
    // 创建时若已带跨端目标，以目标为准。
    const first = parseLocator(this.target);
    if (first !== null) {
      this.current = this.resolvePageIndex(first, list.length);
      this.anchorWithin = clampNum(first.withinPage ?? 0, 0, 1);
    }
    this.loaded = true;
  }

  private applyTarget(): void {
    if (!this.loaded) return;
    const n = this.pages.length;
    if (n === 0) return;
    const loc = parseLocator(this.target);
    if (loc === null) return;
    const idx = this.resolvePageIndex(loc, n);
    const within = clampNum(loc.withinPage ?? 0, 0, 1);
    if (this.sheet !== '') {
      this.sheet = '';
      this.cancelAutoHide();
    }
    this.cancelTap();
    this.goTo(idx, within, false, true);
  }

  private resolvePageIndex(loc: RawLocator, count: number): number {
    let idx = clampNum(Math.round(loc.pageIndex ?? 0), 0, count - 1);
    const name = loc.pageName ?? '';
    if (name.length > 0 && this.pages[idx].entryName !== name) {
      for (let i = 0; i < count; i++) {
        if (this.pages[i].entryName === name) {
          idx = i;
          break;
        }
      }
    }
    return idx;
  }

  // ---------- 偏好 ----------

  private async loadSettings(): Promise<void> {
    let loadedSettings: Settings = new Settings();
    try {
      loadedSettings = await readSettings();
    } catch (e) {
      this.showError('阅读偏好读取失败：' + String(e));
    }
    // 读取返回前用户已经改过的字段保留本地选择，其余字段沿用已存偏好。
    if (this.modeTouched) loadedSettings.comicMode = this.comicMode;
    if (this.dirTouched) {
      loadedSettings.comicDirection = this.comicDir;
      if (this.manifestDirection.length > 0 && this.bookId.length > 0) {
        const overrides: Record<string, string> = loadedSettings.comicDirectionOverrides ?? {};
        overrides[this.bookId] = this.comicDir;
        loadedSettings.comicDirectionOverrides = overrides;
      }
    }
    this.settings = loadedSettings;
    if (!this.modeTouched) {
      const mode = loadedSettings.comicMode;
      if (mode === 'single' || mode === 'double' || mode === 'webtoon') this.comicMode = mode;
    }
    if (!this.dirTouched) {
      let dir = loadedSettings.comicDirection === 'ltr' ? 'ltr' : 'rtl';
      if (this.manifestDirection === 'rtl' || this.manifestDirection === 'ltr') dir = this.manifestDirection;
      const overrides = loadedSettings.comicDirectionOverrides;
      if (overrides && this.bookId.length > 0) {
        const own = overrides[this.bookId];
        if (own === 'rtl' || own === 'ltr') dir = own;
      }
      this.comicDir = dir;
    }
    this.syncMode();
  }

  private persistPreference(modeChanged: boolean, dirChanged: boolean): void {
    if (modeChanged) this.modeTouched = true;
    if (dirChanged) this.dirTouched = true;
    if (this.settings === null) this.settings = new Settings();
    if (modeChanged) this.settings.comicMode = this.comicMode;
    if (dirChanged) {
      this.settings.comicDirection = this.comicDir;
      if (this.manifestDirection.length > 0 && this.bookId.length > 0) {
        const overrides: Record<string, string> = this.settings.comicDirectionOverrides ?? {};
        overrides[this.bookId] = this.comicDir;
        this.settings.comicDirectionOverrides = overrides;
      }
    }
    this.settingsDirty = true;
    this.flushSettings();
  }

  private async flushSettings(): Promise<void> {
    if (this.savingSettings || this.settings === null) return;
    this.savingSettings = true;
    try {
      while (this.settingsDirty && this.settings !== null) {
        this.settingsDirty = false;
        const args: SaveSettingsArgs = { settings: this.settings };
        await call<void>('save_settings', args);
      }
    } catch (e) {
      this.showError('偏好未保存：' + String(e));
    } finally {
      this.savingSettings = false;
    }
  }

  private changeMode(value: string): void {
    if (value !== 'single' && value !== 'double' && value !== 'webtoon') return;
    if (this.comicMode === value) return;
    this.comicMode = value;
    this.touchControl();
    this.syncMode();
    this.persistPreference(true, false);
  }

  private toggleDirection(): void {
    this.setDirection(this.comicDir === 'rtl' ? 'ltr' : 'rtl');
  }

  private setDirection(value: string): void {
    if (value !== 'rtl' && value !== 'ltr') return;
    if (this.comicDir === value) return;
    this.comicDir = value;
    this.touchControl();
    this.persistPreference(false, true);
  }

  private toggleShift(): void {
    this.setShift(!this.shift);
  }

  private setShift(value: boolean): void {
    if (this.shift === value) return;
    this.shift = value;
    this.touchControl();
  }

  private effectiveMode(): string {
    if (this.comicMode === 'webtoon') return 'webtoon';
    if (this.comicMode === 'single') return 'single';
    return (this.boundsW > 0 && this.boundsW < 600) ? 'single' : 'double';
  }

  private narrowDouble(): boolean {
    return this.comicMode === 'double' && this.boundsW > 0 && this.boundsW < 600;
  }

  private modeLabel(): string {
    const mode = this.effectiveMode();
    if (mode === 'webtoon') return '条漫';
    if (mode === 'single') return '单页';
    return '双页';
  }

  private isWideDock(): boolean {
    return this.boundsW >= 620 && this.boundsW > this.boundsH;
  }

  private railCount(): number {
    const mode = this.effectiveMode();
    let count = 3; // 阅读方式 + 书签 + 加书签
    if (mode !== 'webtoon') count++;
    if (mode === 'double') count++;
    return count;
  }

  private cancelRestore(): void {
    if (this.restoreTimer !== -1) {
      clearTimeout(this.restoreTimer);
      this.restoreTimer = -1;
    }
  }

  private syncMode(): void {
    const next = this.effectiveMode();
    if (next === this.lastMode) return;
    this.lastMode = next;
    this.resetZoom();
    this.cancelTap();
    this.cancelRestore();
    if (next === 'webtoon') {
      this.lastScrollTop = -1;
      this.updateRangeForCurrent();
      this.scheduleRestore(60);
    } else {
      this.webtoonSettling = false;
    }
    this.reportPosition(false);
  }

  // ---------- 尺寸 ----------

  private onArea(w: number, h: number): void {
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    const changedW = Math.abs(w - this.boundsW) > 0.5;
    const changedH = Math.abs(h - this.boundsH) > 0.5;
    if (!changedW && !changedH) return;
    this.boundsW = w;
    this.boundsH = h;
    const mode = this.effectiveMode();
    if (mode !== this.lastMode) {
      this.syncMode();
      return;
    }
    if (mode === 'webtoon') {
      this.updateRangeForCurrent();
      this.scheduleRestore(80);
      return;
    }
    this.panX = this.clampPanX(this.zoom, this.panX);
    this.panY = this.clampPanY(this.zoom, this.panY);
  }

  // ---------- 分组与画面 ----------

  private currentGroups(): number[][] {
    if (this.effectiveMode() === 'double') return buildGroups(this.pages, this.shift);
    const groups: number[][] = [];
    for (let i = 0; i < this.pages.length; i++) groups.push([i]);
    return groups;
  }

  private activeGroup(): number[] {
    const groups = this.currentGroups();
    if (groups.length === 0) return [];
    return groups[groupOf(groups, this.current)] ?? [];
  }

  private visualIndices(): number[] {
    const group = this.activeGroup();
    const out: number[] = [];
    for (let i = 0; i < group.length; i++) out.push(group[i]);
    if (this.comicDir === 'rtl' && out.length > 1) out.reverse();
    return out;
  }

  private aspectOf(index: number): number {
    if (index < 0 || index >= this.pages.length) return DEFAULT_ASPECT;
    return pageAspect(this.pages[index]);
  }

  private spreadHeight(): number {
    const group = this.activeGroup();
    let sum = 0;
    for (let i = 0; i < group.length; i++) sum += this.aspectOf(group[i]);
    if (sum <= 0) return 1;
    const availW = Math.max(1, this.boundsW - 48);
    const availH = Math.max(1, this.boundsH - 48);
    return Math.max(1, Math.min(availH, availW / sum));
  }

  private spreadWidth(): number {
    const group = this.activeGroup();
    let sum = 0;
    for (let i = 0; i < group.length; i++) sum += this.aspectOf(group[i]);
    return this.spreadHeight() * sum;
  }

  private pageWidth(index: number): number {
    return this.spreadHeight() * this.aspectOf(index);
  }

  private stripWidth(): number {
    const base = this.boundsW > 0 ? this.boundsW : 1;
    return Math.max(1, Math.min(800, base));
  }

  private pageHeights(): number[] {
    const width = this.stripWidth();
    const out: number[] = [];
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i];
      out.push(width * pageAspect(p));
    }
    return out;
  }

  private pageTops(): number[] {
    const heights = this.pageHeights();
    const tops: number[] = [];
    let total = 0;
    for (let i = 0; i < heights.length; i++) {
      tops.push(total);
      total += heights[i];
    }
    return tops;
  }

  private stripTotal(): number {
    const heights = this.pageHeights();
    let total = 0;
    for (let i = 0; i < heights.length; i++) total += heights[i];
    return total;
  }

  private webtoonHeight(index: number): number {
    const width = this.stripWidth();
    return width * this.aspectOf(index);
  }

  private webtoonIndices(): number[] {
    const out: number[] = [];
    const last = Math.min(this.pages.length - 1, this.rangeLast);
    for (let i = Math.max(0, this.rangeFirst); i <= last; i++) out.push(i);
    return out;
  }

  private webtoonTopSpace(): number {
    if (this.rangeFirst <= 0) return 0;
    const tops = this.pageTops();
    return tops[this.rangeFirst] ?? 0;
  }

  private webtoonBottomSpace(): number {
    const n = this.pages.length;
    if (n === 0 || this.rangeLast >= n - 1 || this.rangeLast < 0) return 0;
    const tops = this.pageTops();
    const heights = this.pageHeights();
    return Math.max(0, this.stripTotal() - (tops[this.rangeLast] ?? 0) - (heights[this.rangeLast] ?? 0));
  }

  private imageWidth(): number {
    if (this.boundsW <= 0) return 0;
    let base = this.boundsW;
    if (this.effectiveMode() === 'webtoon') {
      base = this.stripWidth();
    } else {
      const count = Math.max(1, this.activeGroup().length);
      base = this.boundsW / count;
    }
    let density = 1;
    try {
      density = this.getUIContext().vp2px(1);
    } catch (e) {
      density = 1;
    }
    const target = Math.ceil(base * Math.min(density, 1.5));
    return Math.max(1, Math.min(2000, target));
  }

  private pageUrl(index: number, thumb: boolean): string {
    if (index < 0 || index >= this.pages.length) return '';
    let base = this.resourceBase;
    if (base.length === 0) return '';
    if (!base.endsWith('/')) base += '/';
    const parts = this.pages[index].entryName.split('/');
    let encoded = '';
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) encoded += '/';
      encoded += encodeURIComponent(parts[i]);
    }
    const width = thumb ? 160 : this.imageWidth();
    return base + encoded + (width > 0 ? '?width=' + Math.round(width) : '');
  }

  private pageKey(index: number): string {
    if (index < 0 || index >= this.pages.length) return '';
    return this.pages[index].entryName;
  }

  private onPageLoaded(index: number, event?: ImageSizeEvent): void {
    if (!event) return;
    const w = event.width;
    const h = event.height;
    if (!(w > 0) || !(h > 0)) return;
    if (index < 0 || index >= this.pages.length) return;
    if (pageKnown(this.pages[index])) return;
    const next: ComicPage[] = [];
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i];
      if (i === index) {
        const measured: ComicPage = { index: p.index, entryName: p.entryName, width: w, height: h };
        next.push(measured);
      } else {
        next.push(p);
      }
    }
    this.pages = next;
    if (this.effectiveMode() === 'webtoon') {
      this.updateRangeForCurrent();
      this.scheduleRestore(50);
    } else {
      this.panX = this.clampPanX(this.zoom, this.panX);
      this.panY = this.clampPanY(this.zoom, this.panY);
    }
  }

  // ---------- 缩放与平移 ----------

  private safeScrollTo(options: ScrollOptions): void {
    try {
      this.scroller.scrollTo(options);
    } catch (e) {
      // Scroll 尚未挂载时忽略，下一次锚点恢复会再定位。
    }
  }

  private resetZoom(): void {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }

  private clampPanX(z: number, x: number): number {
    if (z <= 1) return 0;
    const max = Math.max(0, (this.spreadWidth() * z - this.boundsW) / 2);
    return clampNum(x, -max, max);
  }

  private clampPanY(z: number, y: number): number {
    if (z <= 1) return 0;
    const max = Math.max(0, (this.spreadHeight() * z - this.boundsH) / 2);
    return clampNum(y, -max, max);
  }

  private applyZoom(value: number): void {
    const z = clampNum(value, 0.5, 4);
    this.zoom = z;
    if (z <= 1) {
      this.panX = 0;
      this.panY = 0;
    } else {
      this.panX = this.clampPanX(z, this.panX);
      this.panY = this.clampPanY(z, this.panY);
    }
    this.scheduleAutoHide();
  }

  private zoomStep(delta: number): void {
    this.applyZoom(this.zoom + delta);
  }

  // ---------- 定位与上报 ----------

  private reportPosition(force: boolean): void {
    const n = this.pages.length;
    if (n === 0) return;
    const idx = clampNum(Math.round(this.current), 0, n - 1);
    const mode = this.effectiveMode();
    const within = mode === 'webtoon' ? clampNum(this.anchorWithin, 0, 1) : 0;
    const locator: ComicLocator = {
      kind: 'comic',
      pageIndex: idx,
      pageName: this.pages[idx].entryName,
      withinPage: within
    };
    const pct = mode === 'webtoon'
      ? clampNum((idx + within) / n, 0, 1)
      : (n <= 1 ? 1 : idx / (n - 1));
    const json = JSON.stringify(locator);
    const key = json + '|' + pct.toFixed(6);
    if (!force && key === this.lastReportedKey) return;
    this.lastReportedKey = key;
    this.onPosition(json, pct);
  }

  private goTo(index: number, within: number, user: boolean, force: boolean): void {
    const n = this.pages.length;
    if (n === 0) return;
    const next = clampNum(Math.round(index), 0, n - 1);
    const frac = clampNum(within, 0, 1);
    if (user) this.onIntent();
    this.current = next;
    this.anchorWithin = frac;
    this.resetZoom();
    if (this.effectiveMode() === 'webtoon') {
      this.cancelTap();
      this.cancelRestore();
      this.updateRangeForCurrent();
      this.scrollToAnchor(false);
    }
    this.reportPosition(force);
    this.scheduleAutoHide();
  }

  private turn(direction: number, user: boolean): void {
    const n = this.pages.length;
    if (n === 0) return;
    if (this.effectiveMode() === 'webtoon') {
      const idx = clampNum(this.current, 0, n - 1);
      const tops = this.pageTops();
      const heights = this.pageHeights();
      const base = (tops[idx] ?? 0) + clampNum(this.anchorWithin, 0, 1) * (heights[idx] ?? 0);
      const maxY = Math.max(0, this.stripTotal() - Math.max(1, this.boundsH));
      const target = clampNum(base + direction * Math.max(100, this.boundsH * 0.85), 0, maxY);
      const top = this.scroller.currentOffset().yOffset;
      if (Math.abs(target - top) < 1) return;
      if (user) this.onIntent();
      this.userScrollNotified = false;
      this.programmaticUntil = Date.now() + 560;
      this.safeScrollTo({
        xOffset: 0,
        yOffset: target,
        animation: { duration: 280, curve: Curve.EaseOut }
      });
      return;
    }
    const groups = this.currentGroups();
    if (groups.length === 0) return;
    const at = groupOf(groups, this.current);
    const next = clampNum(at + direction, 0, groups.length - 1);
    if (next === at) return;
    this.goTo(groups[next][0], 0, user, true);
  }

  private turnSpatial(spatial: number): void {
    this.turn(this.comicDir === 'rtl' ? -spatial : spatial, true);
  }

  private canPrev(): boolean {
    if (this.effectiveMode() === 'webtoon') return true;
    const groups = this.currentGroups();
    return groupOf(groups, this.current) > 0;
  }

  private canNext(): boolean {
    if (this.effectiveMode() === 'webtoon') return true;
    const groups = this.currentGroups();
    return groups.length > 0 && groupOf(groups, this.current) < groups.length - 1;
  }

  private updateRangeForCurrent(): void {
    const n = this.pages.length;
    if (n === 0) {
      this.rangeFirst = 0;
      this.rangeLast = -1;
      return;
    }
    const idx = clampNum(Math.round(this.current), 0, n - 1);
    const tops = this.pageTops();
    const first = Math.max(0, idx - 2);
    const last = Math.min(n - 1, pageIndexAt(tops, (tops[idx] ?? 0) + Math.max(1, this.boundsH)) + 2);
    if (first !== this.rangeFirst) this.rangeFirst = first;
    if (last !== this.rangeLast) this.rangeLast = last;
  }

  private scheduleRestore(delay: number): void {
    this.cancelRestore();
    this.webtoonSettling = true;
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = -1;
      if (this.effectiveMode() === 'webtoon' && this.pages.length > 0) {
        this.scrollToAnchor(false);
      } else {
        this.webtoonSettling = false;
      }
    }, delay);
  }

  private scrollToAnchor(animated: boolean): void {
    const n = this.pages.length;
    if (n === 0) return;
    const idx = clampNum(Math.round(this.current), 0, n - 1);
    const tops = this.pageTops();
    const heights = this.pageHeights();
    const maxY = Math.max(0, this.stripTotal() - Math.max(1, this.boundsH));
    const y = clampNum((tops[idx] ?? 0) + clampNum(this.anchorWithin, 0, 1) * (heights[idx] ?? 0), 0, maxY);
    this.webtoonSettling = false;
    this.programmaticUntil = Date.now() + (animated ? 560 : 240);
    this.lastScrollTop = y;
    this.safeScrollTo({
      xOffset: 0,
      yOffset: y,
      animation: animated ? { duration: 280, curve: Curve.EaseOut } : false
    });
  }

  private onWebtoonScroll(scrollState: ScrollState): void {
    if (this.webtoonSettling) return;
    const n = this.pages.length;
    if (n === 0) return;
    const top = this.scroller.currentOffset().yOffset;
    if (Math.abs(top - this.lastScrollTop) < 0.05) return;
    this.lastScrollTop = top;
    if (Date.now() > this.programmaticUntil) {
      if (scrollState === ScrollState.Scroll || scrollState === ScrollState.Fling) {
        if (!this.userScrollNotified) {
          this.userScrollNotified = true;
          this.onIntent();
        }
      }
    } else {
      this.userScrollNotified = false;
    }
    if (scrollState === ScrollState.Idle) this.userScrollNotified = false;
    const tops = this.pageTops();
    const heights = this.pageHeights();
    const idx = pageIndexAt(tops, top);
    const h = Math.max(1, heights[idx] ?? 1);
    const within = clampNum((top - (tops[idx] ?? 0)) / h, 0, 1);
    this.anchorWithin = within;
    if (idx !== this.current) this.current = idx;
    const first = Math.max(0, idx - 2);
    const last = Math.min(n - 1, pageIndexAt(tops, top + Math.max(1, this.boundsH)) + 2);
    if (first !== this.rangeFirst) this.rangeFirst = first;
    if (last !== this.rangeLast) this.rangeLast = last;
    this.reportPosition(false);
  }

  // ---------- 书签 ----------

  private async loadBookmarks(): Promise<void> {
    if (this.bookId.length === 0) return;
    try {
      const args: BookIdArgs = { bookId: this.bookId };
      const list = await call<Bookmark[]>('get_bookmarks', args);
      this.bookmarks = list;
    } catch (e) {
      this.showError('书签读取失败：' + String(e));
    }
  }

  private isBookmarked(): boolean {
    for (let i = 0; i < this.bookmarks.length; i++) {
      const loc = this.bookmarks[i].locator;
      if (loc.kind === 'comic' && (loc.pageIndex ?? -1) === this.current) return true;
    }
    return false;
  }

  private async toggleBookmark(): Promise<void> {
    const n = this.pages.length;
    if (n === 0 || this.bookId.length === 0 || this.togglingBookmark) return;
    this.togglingBookmark = true;
    const idx = clampNum(Math.round(this.current), 0, n - 1);
    const within = this.effectiveMode() === 'webtoon' ? clampNum(this.anchorWithin, 0, 1) : 0;
    const locator: ComicLocator = {
      kind: 'comic',
      pageIndex: idx,
      pageName: this.pages[idx].entryName,
      withinPage: within
    };
    try {
      const args: ToggleBookmarkArgs = { bookId: this.bookId, locator: locator };
      const list = await call<Bookmark[]>('toggle_bookmark', args);
      this.bookmarks = list;
      this.scheduleAutoHide();
    } catch (e) {
      this.showError('书签未保存：' + String(e));
    } finally {
      this.togglingBookmark = false;
    }
  }

  private comicBookmarks(): Bookmark[] {
    const out: Bookmark[] = [];
    for (let i = 0; i < this.bookmarks.length; i++) {
      const mark = this.bookmarks[i];
      if (mark.locator.kind !== 'comic') continue;
      const page = mark.locator.pageIndex ?? -1;
      if (page < 0 || page >= this.pages.length) continue;
      out.push(mark);
    }
    return out;
  }

  private bookmarkPage(mark: Bookmark): number {
    const n = this.pages.length;
    if (n === 0) return 0;
    return clampNum(Math.round(mark.locator.pageIndex ?? 0), 0, n - 1);
  }

  private bookmarkLabel(mark: Bookmark): string {
    const ex = mark.excerpt ?? '';
    const note = mark.note ?? '';
    if (ex.length > 0) return ex;
    if (note.length > 0) return note;
    return '第 ' + (this.bookmarkPage(mark) + 1) + ' 页';
  }

  private bookmarkHasCustomLabel(mark: Bookmark): boolean {
    return (mark.excerpt ?? '').length > 0 || (mark.note ?? '').length > 0;
  }

  private bookmarkThumb(mark: Bookmark): string {
    const n = this.pages.length;
    if (n === 0) return '';
    const idx = this.resolvePageIndex(mark.locator, n);
    return this.pageUrl(idx, true);
  }

  private selectBookmark(mark: Bookmark): void {
    const n = this.pages.length;
    if (n === 0) return;
    const idx = this.resolvePageIndex(mark.locator, n);
    const within = clampNum(mark.locator.withinPage ?? 0, 0, 1);
    this.sheet = '';
    this.goTo(idx, within, true, true);
  }

  // ---------- 覆盖层 ----------

  private showError(message: string): void {
    this.errorText = message;
    if (this.errorTimer !== -1) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => {
      this.errorTimer = -1;
      this.errorText = '';
    }, 4200);
  }

  private touchControl(): void {
    this.controlTouchAt = Date.now();
    this.scheduleAutoHide();
  }

  private cancelAutoHide(): void {
    if (this.hideTimer !== -1) {
      clearTimeout(this.hideTimer);
      this.hideTimer = -1;
    }
  }

  private scheduleAutoHide(): void {
    this.cancelAutoHide();
    if (!this.bars || this.sheet !== '') return;
    this.hideTimer = setTimeout(() => {
      this.hideTimer = -1;
      if (!this.bars || this.sheet !== '') return;
      if (Date.now() - this.controlTouchAt < 1500) {
        this.scheduleAutoHide();
        return;
      }
      this.bars = false;
    }, AUTO_HIDE_MS);
  }

  private toggleBars(): void {
    if (this.bars) {
      this.bars = false;
      this.cancelAutoHide();
      return;
    }
    this.bars = true;
    this.controlTouchAt = Date.now();
    this.scheduleAutoHide();
  }

  private openSheet(name: string): void {
    this.controlTouchAt = Date.now();
    this.scrubValue = -1;
    if (name === 'jump') {
      const n = this.pages.length;
      this.jumpText = String(clampNum(Math.round(this.current), 0, Math.max(0, n - 1)) + 1);
    }
    this.sheet = name;
    this.cancelAutoHide();
    if (name === 'bookmarks') this.loadBookmarks();
    if (name === 'jump') {
      setTimeout(() => {
        if (this.sheet !== 'jump') return;
        try {
          this.getUIContext().getFocusController().requestFocus('comicJumpInput');
        } catch (e) {
          // 自动聚焦失败不影响手动点输入框。
        }
      }, 120);
    }
  }

  private closeSheet(): void {
    this.sheet = '';
    this.scheduleAutoHide();
  }

  private onTool(id: string): void {
    this.controlTouchAt = Date.now();
    if (id === 'jump') {
      this.openSheet('jump');
      return;
    }
    if (id === 'bookmarks') {
      this.openSheet('bookmarks');
      return;
    }
    if (id === 'mode') {
      this.openSheet('mode');
      return;
    }
    if (id === 'bookmark') {
      this.toggleBookmark();
      return;
    }
  }

  private onRail(id: string): void {
    this.controlTouchAt = Date.now();
    if (id === 'mode') {
      this.openSheet('mode');
      return;
    }
    if (id === 'direction') {
      this.toggleDirection();
      return;
    }
    if (id === 'shift') {
      this.toggleShift();
      return;
    }
    if (id === 'bookmarks') {
      this.openSheet('bookmarks');
      return;
    }
    if (id === 'bookmark') {
      this.toggleBookmark();
    }
  }

  private onJumpInput(value: string): void {
    const digits = value.replace(/[^0-9]/g, '');
    if (digits !== this.jumpText) this.jumpText = digits;
  }

  private jumpPage(): number {
    if (!/^[0-9]+$/.test(this.jumpText)) return -1;
    const n = Number(this.jumpText);
    if (!Number.isInteger(n) || n < 1 || n > this.pages.length) return -1;
    return n - 1;
  }

  private commitJump(): void {
    const page = this.jumpPage();
    if (page < 0) return;
    this.sheet = '';
    this.goTo(page, 0, true, true);
  }

  private sliderValue(): number {
    const max = Math.max(0, this.pages.length - 1);
    if (this.scrubValue >= 0) return clampNum(this.scrubValue, 0, max);
    return clampNum(this.current, 0, max);
  }

  private onScrub(value: number, mode: SliderChangeMode): void {
    const n = this.pages.length;
    if (n === 0) return;
    const idx = clampNum(Math.round(value), 0, n - 1);
    this.controlTouchAt = Date.now();
    if (mode === SliderChangeMode.Begin || mode === SliderChangeMode.Moving) {
      if (this.scrubValue !== idx) this.scrubValue = idx;
      return;
    }
    const now = Date.now();
    this.scrubValue = -1;
    if (mode === SliderChangeMode.Click && now - this.lastScrubCommitAt < 100 && this.lastScrubIndex === idx) return;
    this.lastScrubCommitAt = now;
    this.lastScrubIndex = idx;
    this.touchControl();
    this.goTo(idx, 0, true, true);
  }

  private pageText(): string {
    const n = this.pages.length;
    if (n === 0) return '0';
    const target = clampNum(this.scrubValue >= 0 ? this.scrubValue : Math.round(this.current), 0, n - 1);
    if (this.effectiveMode() !== 'double') return String(target + 1);
    const groups = this.currentGroups();
    if (groups.length === 0) return String(target + 1);
    const group = groups[groupOf(groups, target)] ?? [target];
    const parts: string[] = [];
    for (let i = 0; i < group.length; i++) parts.push(String(group[i] + 1));
    return parts.join('–');
  }

  private emptySubtitle(): string {
    if (this.bookTitle.length > 0) return '《' + this.bookTitle + '》 · 漫画中没有可读取的图片。';
    return '漫画中没有可读取的图片。';
  }

  private dockWidth(): number {
    const avail = this.boundsW > 0 ? this.boundsW - 24 : 360;
    return Math.max(260, Math.min(640, avail));
  }

  private sheetWidth(): number {
    const avail = this.boundsW > 0 ? this.boundsW : 360;
    return Math.min(avail, 520);
  }

  private inControlArea(x: number, y: number): boolean {
    if (this.errorText.length > 0 && y >= 64 && y <= 150) return true;
    if (!this.bars) return false;
    if (this.isWideDock()) {
      if (y < 70 && x < 340) return true;
      const railBottom = 92 + 16 + this.railCount() * 52 + 4;
      if (x > this.boundsW - 84 && y > 84 && y < railBottom) return true;
      if (y > this.boundsH - 56) return true;
      return false;
    }
    if (y < 64) return true;
    if (y > this.boundsH - 194) return true;
    return false;
  }

  // ---------- 手势 ----------

  private cancelTap(): void {
    if (this.tapTimer !== -1) {
      clearTimeout(this.tapTimer);
      this.tapTimer = -1;
    }
  }

  private updateActive(event: TouchEvent): void {
    const changed = event.changedTouches;
    if (event.type === TouchType.Down) {
      if (changed.length === 0) {
        const ids: number[] = [];
        for (let i = 0; i < event.touches.length; i++) ids.push(event.touches[i].id);
        this.activeIds = ids;
        return;
      }
      for (let i = 0; i < changed.length; i++) {
        const id = changed[i].id;
        let found = false;
        for (let j = 0; j < this.activeIds.length; j++) {
          if (this.activeIds[j] === id) {
            found = true;
            break;
          }
        }
        if (!found) this.activeIds.push(id);
      }
      return;
    }
    if (event.type === TouchType.Up) {
      if (changed.length === 0) {
        this.activeIds = [];
        return;
      }
      for (let i = 0; i < changed.length; i++) {
        const id = changed[i].id;
        const next: number[] = [];
        for (let j = 0; j < this.activeIds.length; j++) {
          if (this.activeIds[j] !== id) next.push(this.activeIds[j]);
        }
        this.activeIds = next;
      }
      return;
    }
    if (event.type === TouchType.Cancel) this.activeIds = [];
  }

  private touchById(event: TouchEvent, id: number): TouchObject | null {
    for (let i = 0; i < event.touches.length; i++) {
      if (event.touches[i].id === id) return event.touches[i];
    }
    return null;
  }

  private activeDistance(event: TouchEvent): number {
    if (this.activeIds.length < 2) return 0;
    const a = this.touchById(event, this.activeIds[0]);
    const b = this.touchById(event, this.activeIds[1]);
    if (a !== null && b !== null) {
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      return Math.sqrt(dx * dx + dy * dy);
    }
    if (event.touches.length >= 2) {
      const dx = event.touches[0].x - event.touches[1].x;
      const dy = event.touches[0].y - event.touches[1].y;
      return Math.sqrt(dx * dx + dy * dy);
    }
    return 0;
  }

  private resetGesture(): void {
    this.gActive = false;
    this.gPinch = false;
    this.gMoved = false;
  }

  private onRootTouch(event: TouchEvent): void {
    if (!this.ready) return;
    if (event.type === TouchType.Cancel) {
      this.activeIds = [];
      this.gIgnored = false;
      this.resetGesture();
      return;
    }
    this.updateActive(event);
    if (event.type === TouchType.Down && this.activeIds.length === 1) {
      const t = event.changedTouches.length > 0 ? event.changedTouches[0]
        : (event.touches.length > 0 ? event.touches[0] : null);
      this.gIgnored = t !== null && this.inControlArea(t.x, t.y);
    }
    if (this.gIgnored) {
      if (event.type === TouchType.Up && this.activeIds.length === 0) {
        this.gIgnored = false;
        this.resetGesture();
      }
      return;
    }
    if (this.sheet !== '') return;
    if (this.effectiveMode() === 'webtoon') this.onWebtoonTouch(event);
    else this.onStageTouch(event);
  }

  private onWebtoonTouch(event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      if (this.activeIds.length === 1) {
        const t = event.changedTouches.length > 0 ? event.changedTouches[0]
          : (event.touches.length > 0 ? event.touches[0] : null);
        if (t !== null) {
          this.wTracking = true;
          this.wMoved = false;
          this.wDownAt = Date.now();
          this.wDownX = t.x;
          this.wDownY = t.y;
        }
      } else if (this.activeIds.length > 1) {
        this.wMoved = true;
      }
      return;
    }
    if (event.type === TouchType.Move) {
      if (!this.wTracking) return;
      if (this.activeIds.length !== 1) {
        this.wMoved = true;
        return;
      }
      const t = this.touchById(event, this.activeIds[0]);
      if (t !== null && Math.abs(t.x - this.wDownX) + Math.abs(t.y - this.wDownY) > 10) this.wMoved = true;
      return;
    }
    if (event.type === TouchType.Up) {
      if (this.activeIds.length > 0) {
        this.wMoved = true;
        return;
      }
      if (!this.wTracking) return;
      this.wTracking = false;
      const ct = event.changedTouches.length > 0 ? event.changedTouches[0] : null;
      const movedNow = ct !== null && (Math.abs(ct.x - this.wDownX) + Math.abs(ct.y - this.wDownY) > 10);
      if (!this.wMoved && !movedNow && Date.now() - this.wDownAt < 400) this.toggleBars();
    }
  }

  private onStageTouch(event: TouchEvent): void {
    const kind = event.type;
    if (kind === TouchType.Down) {
      if (this.activeIds.length >= 2) {
        this.gActive = true;
        this.gPinch = true;
        this.gMoved = true;
        this.cancelTap();
        this.gPinchDist = this.activeDistance(event);
        this.gPinchScale = this.zoom;
        return;
      }
      const t = event.changedTouches.length > 0 ? event.changedTouches[0]
        : (event.touches.length > 0 ? event.touches[0] : null);
      if (t === null) return;
      this.gActive = true;
      this.gPinch = false;
      this.gMoved = false;
      this.gStartX = t.x;
      this.gStartY = t.y;
      this.gPanX = this.panX;
      this.gPanY = this.panY;
      this.gScale = this.zoom;
      this.gPinchDist = 0;
      this.gPinchScale = this.zoom;
      return;
    }
    if (kind === TouchType.Move) {
      if (this.activeIds.length >= 2) {
        const d = this.activeDistance(event);
        if (!this.gPinch) {
          this.gPinch = true;
          this.gMoved = true;
          this.cancelTap();
          this.gPinchDist = d;
          this.gPinchScale = this.zoom;
          return;
        }
        if (this.gPinchDist > 0 && d > 0) this.applyZoom(this.gPinchScale * d / this.gPinchDist);
        return;
      }
      if (this.gPinch || this.activeIds.length === 0) return;
      const t = this.touchById(event, this.activeIds[0]);
      if (t === null) return;
      const dx = t.x - this.gStartX;
      const dy = t.y - this.gStartY;
      if (this.gScale > 1) {
        if (Math.abs(dx) + Math.abs(dy) > 3) {
          this.gMoved = true;
          this.panX = this.clampPanX(this.zoom, this.gPanX + dx);
          this.panY = this.clampPanY(this.zoom, this.gPanY + dy);
        }
      } else if (Math.abs(dx) + Math.abs(dy) > 12) {
        this.gMoved = true;
      }
      return;
    }
    if (kind === TouchType.Up) {
      if (this.activeIds.length > 0) return;
      const wasPinch = this.gPinch;
      const wasActive = this.gActive;
      this.gActive = false;
      this.gPinch = false;
      if (!wasActive) return;
      const ct = event.changedTouches.length > 0 ? event.changedTouches[0] : null;
      if (ct === null) return;
      const dx = ct.x - this.gStartX;
      const dy = ct.y - this.gStartY;
      if (wasPinch) {
        this.gMoved = false;
        return;
      }
      if (!this.gMoved) {
        if (Math.sqrt(dx * dx + dy * dy) <= 6) this.handleTap(ct.x, ct.y);
        return;
      }
      if (this.gScale > 1 || this.zoom > 1) return;
      if (Math.abs(dx) >= 32 && Math.abs(dx) > 1.25 * Math.abs(dy)) {
        this.turnSpatial(dx > 0 ? -1 : 1);
      }
    }
  }

  private handleTap(x: number, y: number): void {
    const now = Date.now();
    if (now - this.lastTapAt < DOUBLE_TAP_DELAY && Math.hypot(x - this.lastTapX, y - this.lastTapY) < 40) {
      this.lastTapAt = 0;
      this.cancelTap();
      this.applyZoom(this.zoom === 1 ? 2 : 1);
      this.panX = 0;
      this.panY = 0;
      return;
    }
    this.lastTapAt = now;
    this.lastTapX = x;
    this.lastTapY = y;
    this.cancelTap();
    this.tapTimer = setTimeout(() => {
      this.tapTimer = -1;
      if (this.gActive || this.sheet !== '' || this.zoom !== 1) return;
      if (this.effectiveMode() === 'webtoon') return;
      // 这一次单击已被消费，不再和下一次快速点按拼成双击。
      this.lastTapAt = 0;
      const zone = x / Math.max(1, this.boundsW);
      if (zone < 0.3) this.turnSpatial(-1);
      else if (zone > 0.7) this.turnSpatial(1);
      else this.toggleBars();
    }, TAP_DELAY);
  }

  // ---------- 视图 ----------

  @Builder
  emptyView() {
    Stack({ alignContent: Alignment.TopStart }) {
      Row() {
        Text('‹')
          .fontSize(30)
          .fontColor(COLOR_TEXT)
          .translate({ y: -2 })
      }
      .width(44)
      .height(44)
      .borderRadius(22)
      .backgroundColor(COLOR_PANEL)
      .border({ width: 1, color: COLOR_BORDER })
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
      .position({ x: 16, y: 12 })
      .onClick(() => {
        this.onExit();
      })
      .accessibilityText('返回书架')

      Column({ space: 10 }) {
        Text('▤')
          .fontSize(38)
          .fontColor(COLOR_ACCENT)
        Text('无法打开这本书')
          .fontSize(17)
          .fontWeight(FontWeight.Bold)
          .fontColor(COLOR_TEXT)
        Text(this.emptySubtitle())
          .fontSize(13)
          .lineHeight(19)
          .fontColor(COLOR_TEXT_MUTED)
          .textAlign(TextAlign.Center)
        Row() {
          Text('返回书架')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_ON_ACCENT)
        }
        .height(44)
        .padding({ left: 24, right: 24 })
        .borderRadius(22)
        .backgroundColor(COLOR_ACCENT)
        .margin({ top: 8 })
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.onExit();
        })
        .accessibilityText('返回书架')
      }
      .width('100%')
      .height('100%')
      .padding({ left: 32, right: 32 })
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  pagedView() {
    Stack({ alignContent: Alignment.Center }) {
      Row() {
        ForEach(this.visualIndices(), (idx: number) => {
          Image(this.pageUrl(idx, false))
            .width(this.pageWidth(idx))
            .height(this.spreadHeight())
            .objectFit(ImageFit.Contain)
            .onComplete((event?: ImageSizeEvent) => {
              this.onPageLoaded(idx, event);
            })
            .onError(() => {
              this.showError('第 ' + (idx + 1) + ' 页读取失败');
            })
            .accessibilityText('第 ' + (idx + 1) + ' 页')
        }, (idx: number) => 'comic-page-' + idx + '-' + this.pageKey(idx))
      }
      .height(this.spreadHeight())
      .alignItems(VerticalAlign.Center)
      .translate({ x: this.panX, y: this.panY })
      .scale({ x: this.zoom, y: this.zoom })
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  webtoonView() {
    Scroll(this.scroller) {
      Row() {
        Column() {
          Row()
            .width('100%')
            .height(this.webtoonTopSpace())
          ForEach(this.webtoonIndices(), (idx: number) => {
            Image(this.pageUrl(idx, false))
              .width(this.stripWidth())
              .height(this.webtoonHeight(idx))
              .objectFit(ImageFit.Contain)
              .onComplete((event?: ImageSizeEvent) => {
                this.onPageLoaded(idx, event);
              })
              .onError(() => {
                this.showError('第 ' + (idx + 1) + ' 页读取失败');
              })
              .accessibilityText('第 ' + (idx + 1) + ' 页')
          }, (idx: number) => 'comic-strip-' + idx + '-' + this.pageKey(idx))
          Row()
            .width('100%')
            .height(this.webtoonBottomSpace())
        }
        .width(this.stripWidth())
      }
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Top)
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .onDidScroll((xOffset: number, yOffset: number, scrollState: ScrollState) => {
      this.onWebtoonScroll(scrollState);
    })
  }

  @Builder
  pageHint() {
    Row() {
      Row() {
        Text(this.pageText() + ' / ' + this.pages.length)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_TEXT)
      }
      .height(32)
      .padding({ left: 13, right: 13 })
      .borderRadius(16)
      .backgroundColor(COLOR_PANEL)
      .border({ width: 1, color: COLOR_BORDER })
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .height(32)
    .padding({ right: 16 })
    .justifyContent(FlexAlign.End)
    .position({ x: 0, y: Math.max(0, this.boundsH - 48) })
    .hitTestBehavior(HitTestMode.None)
  }

  @Builder
  errorBanner() {
    Row() {
      Text(this.errorText)
        .fontSize(13)
        .fontColor(COLOR_TEXT)
        .layoutWeight(1)
        .maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text('×')
        .fontSize(18)
        .fontColor(COLOR_TEXT_MUTED)
        .margin({ left: 10 })
    }
    .width(Math.max(140, this.boundsW - 32))
    .padding({ left: 16, right: 12, top: 10, bottom: 10 })
    .borderRadius(18)
    .backgroundColor('#F226262B')
    .border({ width: 1, color: COLOR_BORDER })
    .position({ x: 16, y: 68 })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.errorText = '';
    })
  }

  @Builder
  toolButton(id: string, title: string, glyph: string, active: boolean) {
    Column() {
      Text(glyph)
        .fontSize(17)
        .fontColor(active ? COLOR_ACCENT : COLOR_TEXT)
      Text(title)
        .fontSize(11.5)
        .fontColor(active ? COLOR_ACCENT : COLOR_TEXT)
        .margin({ top: 2 })
        .maxLines(1)
    }
    .layoutWeight(1)
    .height(52)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .onClick(() => {
      this.onTool(id);
    })
    .accessibilityText(title)
  }

  @Builder
  bottomDock() {
    Column() {
      Row() {
        Text('第 ' + this.pageText() + ' / ' + this.pages.length + ' 页  ›')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_ACCENT)
      }
      .height(36)
      .padding({ left: 14, right: 14 })
      .borderRadius(18)
      .backgroundColor(COLOR_PILL)
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
      .onClick(() => {
        this.openSheet('jump');
      })
      .accessibilityText('跳转页码')

      Slider({
        value: this.sliderValue(),
        min: 0,
        max: Math.max(1, this.pages.length - 1),
        step: 1,
        style: SliderStyle.OutSet
      })
        .width('100%')
        .height(30)
        .trackColor('#33333A')
        .selectedColor(COLOR_ACCENT)
        .blockColor(COLOR_ACCENT)
        .trackThickness(4)
        .blockSize({ width: 18, height: 18 })
        .enabled(this.pages.length > 1)
        .onChange((value: number, mode: SliderChangeMode) => {
          this.onScrub(value, mode);
        })

      Row() {
        Row() {
          Text('上页')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT)
        }
        .height(44)
        .padding({ left: 10, right: 10 })
        .borderRadius(14)
        .opacity(this.canPrev() ? 1 : 0.35)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.turn(-1, true);
        })
        .accessibilityText('上一页')

        if (this.effectiveMode() !== 'webtoon') {
          Row() {
            Row() {
              Text('−')
                .fontSize(20)
                .fontColor(COLOR_ACCENT)
            }
            .width(40)
            .height(38)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .opacity(this.zoom <= 0.501 ? 0.35 : 1)
            .onClick(() => {
              this.zoomStep(-0.25);
            })
            .accessibilityText('缩小')

            Row() {
              Text(Math.round(this.zoom * 100) + '%')
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(COLOR_ACCENT)
            }
            .constraintSize({ minWidth: 54 })
            .height(38)
            .padding({ left: 4, right: 4 })
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .onClick(() => {
              this.resetZoom();
            })
            .accessibilityText('复位缩放')

            Row() {
              Text('+')
                .fontSize(18)
                .fontColor(COLOR_ACCENT)
            }
            .width(40)
            .height(38)
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .opacity(this.zoom >= 3.999 ? 0.35 : 1)
            .onClick(() => {
              this.zoomStep(0.25);
            })
            .accessibilityText('放大')
          }
          .height(40)
          .borderRadius(20)
          .backgroundColor(COLOR_PILL)
          .alignItems(VerticalAlign.Center)
        } else {
          Text('条漫')
            .fontSize(12)
            .fontColor(COLOR_TEXT_MUTED)
        }

        Row() {
          Text('下页')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT)
        }
        .height(44)
        .padding({ left: 10, right: 10 })
        .borderRadius(14)
        .opacity(this.canNext() ? 1 : 0.35)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.turn(1, true);
        })
        .accessibilityText('下一页')
      }
      .width('100%')
      .height(48)
      .justifyContent(FlexAlign.SpaceBetween)
      .alignItems(VerticalAlign.Center)

      Row() {
        this.toolButton('jump', '跳页', '⇥', false)
        this.toolButton('bookmarks', '书签', '☰', false)
        this.toolButton('bookmark', this.isBookmarked() ? '已添加' : '加书签', this.isBookmarked() ? '★' : '☆',
          this.isBookmarked())
        this.toolButton('mode', '阅读方式', '▤', false)
      }
      .width('100%')
      .height(52)
      .margin({ top: 2 })
      .alignItems(VerticalAlign.Center)
    }
    .width(this.dockWidth())
    .padding({ left: 14, right: 14, top: 8, bottom: 6 })
    .borderRadius(28)
    .backgroundColor(COLOR_PANEL)
    .border({ width: 1, color: COLOR_BORDER })
    .shadow({ radius: 24, color: '#59000000', offsetY: 6 })
  }

  @Builder
  railButton(id: string, label: string, tabStyle: boolean, active: boolean) {
    Row() {
      Text(label)
        .fontSize(11.5)
        .fontWeight(tabStyle || active ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(tabStyle || active ? COLOR_ACCENT : COLOR_TEXT)
        .maxLines(1)
        .textAlign(TextAlign.Center)
    }
    .width(52)
    .height(50)
    .borderRadius(tabStyle ? 20 : 14)
    .backgroundColor(tabStyle ? COLOR_PILL_ACTIVE : (active ? COLOR_PILL : Color.Transparent))
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .margin({ bottom: 2 })
    .onClick(() => {
      this.onRail(id);
    })
    .accessibilityText(label)
  }

  @Builder
  controlsLayer() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.isWideDock()) {
        Row() {
          Row() {
            Text('‹')
              .fontSize(30)
              .fontColor(COLOR_TEXT)
              .translate({ y: -2 })
          }
          .width(44)
          .height(44)
          .borderRadius(22)
          .backgroundColor(COLOR_PANEL)
          .border({ width: 1, color: COLOR_BORDER })
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .onClick(() => {
            this.onExit();
          })
          .accessibilityText('返回书架')

          Row() {
            Text(this.pageText() + ' / ' + this.pages.length + '  ›')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(COLOR_ACCENT)
          }
          .height(36)
          .padding({ left: 14, right: 14 })
          .borderRadius(18)
          .backgroundColor(COLOR_PANEL)
          .border({ width: 1, color: COLOR_BORDER })
          .margin({ left: 10 })
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .onClick(() => {
            this.openSheet('jump');
          })
          .accessibilityText('跳转页码')
        }
        .alignItems(VerticalAlign.Center)
        .position({ x: 16, y: 14 })

        Column() {
          this.railButton('mode', this.modeLabel(), true, false)
          if (this.effectiveMode() !== 'webtoon') {
            this.railButton('direction', this.comicDir === 'rtl' ? '右翻' : '左翻', false, false)
          }
          if (this.effectiveMode() === 'double') {
            this.railButton('shift', '+1', false, this.shift)
          }
          this.railButton('bookmarks', '书签', false, false)
          this.railButton('bookmark', this.isBookmarked() ? '已添加' : '加书签', false, this.isBookmarked())
        }
        .width(64)
        .padding({ left: 6, right: 6, top: 8, bottom: 8 })
        .borderRadius(32)
        .backgroundColor(COLOR_PANEL)
        .border({ width: 1, color: COLOR_BORDER })
        .alignItems(HorizontalAlign.Center)
        .position({ x: Math.max(0, this.boundsW - 76), y: 92 })

        Row() {
          Slider({
            value: this.sliderValue(),
            min: 0,
            max: Math.max(1, this.pages.length - 1),
            step: 1,
            style: SliderStyle.OutSet
          })
            .width('100%')
            .height(30)
            .trackColor('#33333A')
            .selectedColor(COLOR_ACCENT)
            .blockColor(COLOR_ACCENT)
            .trackThickness(4)
            .blockSize({ width: 16, height: 16 })
            .enabled(this.pages.length > 1)
            .onChange((value: number, mode: SliderChangeMode) => {
              this.onScrub(value, mode);
            })
        }
        .width(Math.max(120, this.boundsW - 24))
        .height(36)
        .position({ x: 12, y: Math.max(0, this.boundsH - 46) })
        .alignItems(VerticalAlign.Center)
      } else {
        Row() {
          Row() {
            Text('‹')
              .fontSize(30)
              .fontColor(COLOR_TEXT)
              .translate({ y: -2 })
          }
          .width(44)
          .height(44)
          .borderRadius(22)
          .backgroundColor(COLOR_PANEL)
          .border({ width: 1, color: COLOR_BORDER })
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .onClick(() => {
            this.onExit();
          })
          .accessibilityText('返回书架')

          Text(this.bookTitle)
            .fontSize(13)
            .fontColor(COLOR_TEXT_MUTED)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center)
            .layoutWeight(1)
            .margin({ left: 8, right: 8 })

          Row()
            .width(44)
            .height(44)
        }
        .width('100%')
        .height(52)
        .padding({ left: 16, right: 16 })
        .alignItems(VerticalAlign.Center)
        .position({ x: 0, y: 8 })

        Column() {
          this.bottomDock()
        }
        .width('100%')
        .alignItems(HorizontalAlign.Center)
        .position({ x: 0, y: this.boundsH - 190 })
      }
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  modeSegment(value: string, label: string, selected: boolean) {
    Row() {
      Text(label)
        .fontSize(14)
        .fontWeight(selected ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(selected ? COLOR_ON_ACCENT : COLOR_TEXT)
        .maxLines(1)
    }
    .layoutWeight(1)
    .height(38)
    .borderRadius(19)
    .backgroundColor(selected ? COLOR_ACCENT : Color.Transparent)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.changeMode(value);
    })
    .accessibilityText(label)
  }

  @Builder
  dirSegment(value: string, label: string, selected: boolean) {
    Row() {
      Text(label)
        .fontSize(14)
        .fontWeight(selected ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(selected ? COLOR_ON_ACCENT : COLOR_TEXT)
        .maxLines(1)
    }
    .layoutWeight(1)
    .height(38)
    .borderRadius(19)
    .backgroundColor(selected ? COLOR_ACCENT : Color.Transparent)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.setDirection(value);
    })
    .accessibilityText(label)
  }

  @Builder
  modeSheetBody() {
    Column() {
      Row() {
        Text('阅读方式')
          .fontSize(19)
          .fontWeight(FontWeight.Bold)
          .fontColor(COLOR_TEXT)
          .layoutWeight(1)
        Row() {
          Text('×')
            .fontSize(20)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(COLOR_PILL)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.closeSheet();
        })
        .accessibilityText('关闭')
      }
      .width('100%')
      .height(36)
      .alignItems(VerticalAlign.Center)

      Row() {
        this.modeSegment('single', '单页', this.comicMode === 'single')
        this.modeSegment('double', '双页', this.comicMode === 'double')
        this.modeSegment('webtoon', '条漫', this.comicMode === 'webtoon')
      }
      .width('100%')
      .height(44)
      .padding(3)
      .borderRadius(22)
      .backgroundColor(COLOR_TRACK)
      .margin({ top: 16 })
      .alignItems(VerticalAlign.Center)

      if (this.narrowDouble()) {
        Text('窄屏按单页显示，宽屏自动双页')
          .fontSize(11.5)
          .fontColor(COLOR_TEXT_MUTED)
          .width('100%')
          .margin({ top: 8 })
      }

      if (this.effectiveMode() !== 'webtoon') {
        Text('阅读方向')
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_TEXT)
          .width('100%')
          .margin({ top: 18, bottom: 10 })
        Row() {
          this.dirSegment('ltr', '左翻', this.comicDir === 'ltr')
          this.dirSegment('rtl', '右翻（日漫）', this.comicDir === 'rtl')
        }
        .width('100%')
        .height(44)
        .padding(3)
        .borderRadius(22)
        .backgroundColor(COLOR_TRACK)
        .alignItems(VerticalAlign.Center)
      }

      if (this.effectiveMode() === 'double') {
        Row() {
          Text('双页错位 +1')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT)
            .layoutWeight(1)
          Toggle({ type: ToggleType.Switch, isOn: this.shift })
            .selectedColor(COLOR_ACCENT)
            .switchPointColor('#FFFFFF')
            .onChange((isOn: boolean) => {
              this.setShift(isOn);
            })
        }
        .width('100%')
        .height(48)
        .margin({ top: 10 })
        .alignItems(VerticalAlign.Center)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  jumpSheetBody() {
    Column() {
      Row() {
        Text('跳转到指定页')
          .fontSize(19)
          .fontWeight(FontWeight.Bold)
          .fontColor(COLOR_TEXT)
          .layoutWeight(1)
        Row() {
          Text('×')
            .fontSize(20)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(COLOR_PILL)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.closeSheet();
        })
        .accessibilityText('关闭')
      }
      .width('100%')
      .height(36)
      .alignItems(VerticalAlign.Center)

      Row() {
        Text('页码')
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_TEXT)
          .layoutWeight(1)
        TextInput({ text: this.jumpText, placeholder: String(Math.round(this.current) + 1) })
          .id('comicJumpInput')
          .type(InputType.Number)
          .maxLength(9)
          .width(110)
          .height(44)
          .textAlign(TextAlign.End)
          .fontSize(19)
          .fontWeight(FontWeight.Bold)
          .fontColor(COLOR_ACCENT)
          .placeholderColor(COLOR_TEXT_DIM)
          .caretColor(COLOR_ACCENT)
          .backgroundColor(Color.Transparent)
          .padding({ left: 4, right: 4 })
          .onChange((value: string) => {
            this.onJumpInput(value);
          })
          .onSubmit(() => {
            this.commitJump();
          })
        Text('/ ' + this.pages.length)
          .fontSize(14)
          .fontColor(COLOR_TEXT_MUTED)
          .margin({ left: 6 })
      }
      .width('100%')
      .height(58)
      .padding({ left: 16, right: 16 })
      .margin({ top: 14 })
      .borderRadius(20)
      .backgroundColor(COLOR_PILL)
      .alignItems(VerticalAlign.Center)

      Row({ space: 12 }) {
        Row() {
          Text('取消')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_ACCENT)
        }
        .layoutWeight(1)
        .height(44)
        .borderRadius(22)
        .backgroundColor(COLOR_PILL)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.closeSheet();
        })
        .accessibilityText('取消')

        Row() {
          Text('跳转')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.jumpPage() >= 0 ? COLOR_ON_ACCENT : COLOR_TEXT_MUTED)
        }
        .layoutWeight(1)
        .height(44)
        .borderRadius(22)
        .backgroundColor(this.jumpPage() >= 0 ? COLOR_ACCENT : COLOR_PILL)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.commitJump();
        })
        .accessibilityText('跳转')
      }
      .width('100%')
      .margin({ top: 16 })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  bookmarksSheetBody() {
    Column() {
      Row() {
        Text('漫画书签')
          .fontSize(19)
          .fontWeight(FontWeight.Bold)
          .fontColor(COLOR_TEXT)
          .layoutWeight(1)
        Row() {
          Text('×')
            .fontSize(20)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(COLOR_PILL)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.closeSheet();
        })
        .accessibilityText('关闭')
      }
      .width('100%')
      .height(36)
      .alignItems(VerticalAlign.Center)

      if (this.comicBookmarks().length === 0) {
        Row() {
          Text('还没有书签')
            .fontSize(14)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width('100%')
        .height(92)
        .margin({ top: 14 })
        .borderRadius(20)
        .backgroundColor(COLOR_PILL)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
      } else {
        Scroll() {
          Column() {
            ForEach(this.comicBookmarks(), (mark: Bookmark, index: number) => {
              Row() {
                Image(this.bookmarkThumb(mark))
                  .width(52)
                  .height(64)
                  .borderRadius(8)
                  .objectFit(ImageFit.Cover)
                  .backgroundColor('#26262B')
                Column() {
                  Text(this.bookmarkLabel(mark))
                    .fontSize(15)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(COLOR_TEXT)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                  if (this.bookmarkHasCustomLabel(mark)) {
                    Text('第 ' + (this.bookmarkPage(mark) + 1) + ' 页')
                      .fontSize(12)
                      .fontColor(COLOR_TEXT_MUTED)
                      .margin({ top: 3 })
                  }
                }
                .layoutWeight(1)
                .margin({ left: 12, right: 8 })
                .alignItems(HorizontalAlign.Start)
                Text('›')
                  .fontSize(20)
                  .fontColor(COLOR_TEXT_MUTED)
              }
              .width('100%')
              .height(84)
              .padding({ left: 10, right: 12 })
              .alignItems(VerticalAlign.Center)
              .onClick(() => {
                this.selectBookmark(mark);
              })
              .accessibilityText(this.bookmarkLabel(mark))
            }, (mark: Bookmark) => mark.id)
          }
          .width('100%')
        }
        .width('100%')
        .constraintSize({ maxHeight: Math.min(420, Math.max(160, this.boundsH * 0.45)) })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.None)
        .clip(true)
        .margin({ top: 10 })
        .borderRadius(20)
        .backgroundColor(COLOR_PILL)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  sheetLayer() {
    Column() {
      Column() {
        Row()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor('#4DFFFFFF')
          .margin({ bottom: 12 })
        if (this.sheet === 'mode') {
          this.modeSheetBody()
        } else if (this.sheet === 'jump') {
          this.jumpSheetBody()
        } else {
          this.bookmarksSheetBody()
        }
      }
      .width(this.sheetWidth())
      .padding({ left: 20, right: 20, top: 10, bottom: 26 })
      .backgroundColor(COLOR_PANEL_SOLID)
      .borderRadius({ topLeft: 28, topRight: 28 })
      .border({ width: 1, color: COLOR_BORDER })
      .onClick(() => {
        // 吸收面板空白处的点击，避免关闭面板。
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_BACKDROP)
    .justifyContent(FlexAlign.End)
    .alignItems(HorizontalAlign.Center)
    .onClick(() => {
      this.closeSheet();
    })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (!this.ready) {
        this.emptyView()
      } else if (this.effectiveMode() === 'webtoon') {
        this.webtoonView()
      } else {
        this.pagedView()
      }

      if (this.ready && this.sheet === '') {
        if (this.bars) {
          this.controlsLayer()
        } else if (this.errorText.length === 0) {
          this.pageHint()
        }
      }

      if (this.sheet !== '') {
        this.sheetLayer()
      }

      if (this.errorText.length > 0) {
        this.errorBanner()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_CANVAS)
    .onAreaChange((oldValue: Area, newValue: Area) => {
      this.onArea(Number(newValue.width), Number(newValue.height));
    })
    .onTouch((event: TouchEvent) => {
      this.onRootTouch(event);
    })
  }
}
