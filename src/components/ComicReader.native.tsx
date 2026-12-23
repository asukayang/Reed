import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, PixelRatio, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { GestureResponderEvent, ImageLoadEvent, LayoutChangeEvent, NativeScrollEvent, ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { EbookReaderProps } from '../core/types';
import { clamp, comicGroups, comicOffsets, groupContaining, pageAtOffset } from '../core/comic';
import { resourceUrl } from '../adapters/platform';
import { nativePalette } from '../theme/native';
import { Glass, Icon, IconButton } from './mobile-ui';
import { ComicControls, type ComicMode } from './comic/ComicControls.native';
import { ReaderBackEdge } from './ReaderBackEdge.native';
import { ReturnPosition } from './ReaderActions.native';
import { ComicBookmarksSheet, ComicJumpSheet } from './comic/ComicSheets.native';

type Gesture = { x: number; y: number; panX: number; panY: number; scale: number; moved: boolean; pinch: boolean; dist: number; lastTap: number; tapX: number; tapY: number };
const TAP_DELAY = 260;

/** Image onLoad 的宽高字段随 RN 版本位置不同，两种都认。 */
function loadedSize(event: ImageLoadEvent) {
  const native = event.nativeEvent as unknown as { width?: unknown; height?: unknown; source?: { width?: unknown; height?: unknown } };
  const width = native.source?.width ?? native.width;
  const height = native.source?.height ?? native.height;
  return typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 ? { width, height } : null;
}
const distance = (event: GestureResponderEvent) => {
  const [a, b] = event.nativeEvent.touches;
  return a && b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
};

const s = StyleSheet.create({
  root: { flex: 1 },
  body: { flex: 1 },
  stage: { flex: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  spread: { alignItems: 'center', justifyContent: 'center' },
  sheet: { width: '100%', height: '100%' },
  sheetScroll: { flex: 1 },
  sheetBody: { alignItems: 'center' },
  emptyRoot: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 10 },
  emptyBack: { position: 'absolute', zIndex: 10 },
  orb: { width: 44, height: 44 },
  emptyTitle: { fontSize: 17, fontWeight: '600', marginTop: 6 },
  emptySub: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  emptyAction: { marginTop: 10, minHeight: 44, paddingHorizontal: 22, borderRadius: 999, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  emptyActionText: { fontSize: 14, fontWeight: '600' },
  pressed: { opacity: 0.72 },
});

export default function ComicReader({ book, manifest, initialProgress, settings, onSettingsChange, onProgress, bookmarks, onToggleBookmark, onBack, onError }: EbookReaderProps) {
  const insets = useSafeAreaInsets();
  const p = nativePalette(settings.theme);
  const canvas = p.bg;
  const [original] = useState(() => initialProgress?.bookId === book.id && initialProgress.locator.kind === 'comic' ? initialProgress.locator : null);
  const [requestedPage, setPage] = useState(original?.pageIndex ?? 0);
  const [bars, setBars] = useState(false);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [shift, setShift] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [jumpOpen, setJumpOpen] = useState(false);
  const [bounds, setBounds] = useState({ width: 1000, height: 720 });
  const [dimensions, setDimensions] = useState<Record<string, { width: number; height: number }>>({});
  const [scrollTop, setScrollTop] = useState(0);
  const strip = useRef<ScrollViewInstance>(null);
  const anchor = useRef({ pageIndex: original?.pageIndex ?? 0, withinPage: original?.withinPage ?? 0 });
  const gesture = useRef<Gesture>({ x: 0, y: 0, panX: 0, panY: 0, scale: 1, moved: false, pinch: false, dist: 0, lastTap: 0, tapX: 0, tapY: 0 });
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drag = useRef({ dragged: false, at: 0, x: 0, y: 0 });

  const narrowDouble = settings.comicMode === 'double' && bounds.width < 600;
  const mode: ComicMode = narrowDouble ? 'single' : settings.comicMode;
  const pages = useMemo(() => (manifest.pages ?? []).map(item => ({ ...item, ...dimensions[item.entryName] })), [manifest.pages, dimensions]);
  const count = pages.length;
  const page = clamp(requestedPage, 0, Math.max(0, count - 1));
  const groups = useMemo(() => mode === 'double' ? comicGroups(pages, shift) : pages.map((_, index) => [index]), [pages, mode, shift]);
  const groupIndex = groupContaining(groups, page);
  const active = useMemo(() => groups[groupIndex] ?? [], [groups, groupIndex]);
  const stripWidth = Math.max(1, Math.min(800, bounds.width));
  const offsets = useMemo(() => comicOffsets(pages, stripWidth), [pages, stripWidth]);
  const range = useMemo(() => ({
    first: Math.max(0, pageAtOffset(offsets.tops, scrollTop) - 2),
    last: Math.min(count - 1, pageAtOffset(offsets.tops, scrollTop + bounds.height) + 2),
  }), [offsets, scrollTop, bounds.height, count]);
  const imageWidth = Math.min(2000, Math.ceil((mode === 'webtoon' ? stripWidth : bounds.width / (active.length || 1)) * Math.min(PixelRatio.get(), 1.5)));
  const url = useCallback((index: number) => resourceUrl(manifest.resourceBaseUrl, pages[index]?.entryName ?? '', imageWidth), [manifest.resourceBaseUrl, pages, imageWidth]);
  const thumbUrl = useCallback((index: number) => pages[index] ? resourceUrl(manifest.resourceBaseUrl, pages[index].entryName, 160) : null, [manifest.resourceBaseUrl, pages]);
  const rtl = settings.comicDirection === 'rtl';
  const overlayOpen = bookmarksOpen || jumpOpen;
  const hideBars = useCallback(() => setBars(false), []);

  const currentLocator = useCallback(() => ({ kind: 'comic' as const, pageIndex: page, pageName: pages[page]?.entryName ?? '', withinPage: mode === 'webtoon' ? anchor.current.withinPage : 0 }), [page, pages, mode]);
  const saved = bookmarks.some(mark => mark.locator.kind === 'comic' && mark.locator.pageIndex === page);
  const [origin, setOrigin] = useState<ReturnType<typeof currentLocator> | null>(null);
  useEffect(() => {
    if (!origin) return;
    const timeout = setTimeout(() => setOrigin(null), 6500);
    return () => clearTimeout(timeout);
  }, [origin]);

  const report = useCallback(() => { if (count) onProgress(currentLocator(), mode === 'webtoon' ? clamp((page + anchor.current.withinPage) / count, 0, 1) : count <= 1 ? 1 : page / (count - 1)); }, [count, currentLocator, mode, onProgress, page]);
  // 打开时上报一次初始定位；条漫没有滚动事件也要报，否则首次真实滚动会被当成打开上报吞掉。
  useEffect(() => { report(); }, [mode, report]);

  const goTo = useCallback((index: number, withinPage = 0) => {
    const next = clamp(index, 0, Math.max(0, count - 1));
    anchor.current = { pageIndex: next, withinPage };
    setPage(next); setZoom(1); setPan({ x: 0, y: 0 });
    if (mode === 'webtoon') {
      const y = (offsets.tops[next] ?? 0) + withinPage * (offsets.heights[next] ?? 0);
      setScrollTop(y);
      strip.current?.scrollTo({ y, animated: false });
    }
  }, [count, mode, offsets]);
  const jump = (index: number, withinPage = 0) => {
    if (index !== page) setOrigin(currentLocator());
    goTo(index, withinPage);
  };
  const turn = useCallback((direction: number) => {
    if (mode === 'webtoon') {
      const base = (offsets.tops[anchor.current.pageIndex] ?? 0) + anchor.current.withinPage * (offsets.heights[anchor.current.pageIndex] ?? 0);
      strip.current?.scrollTo({ y: base + direction * Math.max(100, bounds.height * .85), animated: true });
      return;
    }
    const next = clamp(groupContaining(groups, page) + direction, 0, groups.length - 1);
    if (groups[next]) goTo(groups[next][0]);
  }, [mode, groups, page, goTo, bounds.height, offsets]);
  const turnSpatial = useCallback((direction: number) => turn(rtl ? -direction : direction), [rtl, turn]);

  // 尺寸或模式变化后回到同一锚点；切模式复位缩放。条漫页内位置按比例恢复。
  const previousMode = useRef(mode);
  useEffect(() => {
    if (mode === 'webtoon') {
      const y = (offsets.tops[anchor.current.pageIndex] ?? 0) + anchor.current.withinPage * (offsets.heights[anchor.current.pageIndex] ?? 0);
      strip.current?.scrollTo({ y, animated: false });
      setScrollTop(y);
    }
    if (previousMode.current !== mode) { setZoom(1); setPan({ x: 0, y: 0 }); previousMode.current = mode; }
  }, [mode, offsets]);
  // 手势只用 ref 里的过程值和“最近一次渲染值”，全部在事件回调里读写，不参与渲染。
  const live = useRef({ zoom, panX: pan.x, panY: pan.y, width: bounds.width, blocked: overlayOpen, turnSpatial });
  useEffect(() => { live.current = { zoom, panX: pan.x, panY: pan.y, width: bounds.width, blocked: overlayOpen, turnSpatial }; });
  useEffect(() => () => { if (tapTimer.current) clearTimeout(tapTimer.current); }, []);

  const tap = (x: number, y: number) => {
    const g = gesture.current; const now = live.current;
    const at = Date.now();
    if (at - g.lastTap < 320 && Math.hypot(x - g.tapX, y - g.tapY) < 40) {
      // 双击：在 1x 与 2x 间切换并复位。
      g.lastTap = 0;
      if (tapTimer.current) { clearTimeout(tapTimer.current); tapTimer.current = null; }
      setZoom(now.zoom === 1 ? 2 : 1); setPan({ x: 0, y: 0 });
      return;
    }
    g.lastTap = at; g.tapX = x; g.tapY = y;
    if (tapTimer.current) clearTimeout(tapTimer.current);
    // 单击延迟到确认不是双击后才翻页。
    tapTimer.current = setTimeout(() => {
      tapTimer.current = null;
      if (now.blocked || now.zoom !== 1) return;
      const zone = x / Math.max(1, now.width);
      if (zone < .3) now.turnSpatial(-1); else if (zone > .7) now.turnSpatial(1); else setBars(value => !value);
    }, TAP_DELAY);
  };
  const gestureStart = (event: GestureResponderEvent) => {
    const g = gesture.current; const now = live.current;
    g.x = event.nativeEvent.pageX; g.y = event.nativeEvent.pageY; g.panX = now.panX; g.panY = now.panY; g.scale = now.zoom;
    g.moved = false; g.pinch = event.nativeEvent.touches.length >= 2; g.dist = 0;
  };
  const gestureMove = (event: GestureResponderEvent) => {
    const g = gesture.current;
    if (event.nativeEvent.touches.length >= 2) {
      const d = distance(event);
      // 初始距离和起始缩放固定到本次手势结束，缩放始终相对起点，不会跳回。
      if (g.dist === 0) { g.dist = d; g.scale = live.current.zoom; return; }
      setZoom(clamp(g.scale * d / g.dist, .5, 4)); return;
    }
    if (g.pinch) return;
    const dx = event.nativeEvent.pageX - g.x; const dy = event.nativeEvent.pageY - g.y;
    if (g.scale > 1) { g.moved = true; setPan({ x: g.panX + dx, y: g.panY + dy }); }
    else if (Math.abs(dx) + Math.abs(dy) > 12) g.moved = true;
  };
  const gestureEnd = (event: GestureResponderEvent) => {
    const g = gesture.current;
    // 双指还有一指没抬起时不算结束。
    if (event.nativeEvent.touches.length > 0) return;
    if (g.pinch) return;
    const dx = event.nativeEvent.pageX - g.x; const dy = event.nativeEvent.pageY - g.y;
    if (!g.moved) {
      // 按下到抬起都没有位移才算点按。
      if (Math.hypot(dx, dy) <= 6) tap(event.nativeEvent.locationX, event.nativeEvent.locationY);
      return;
    }
    if (g.scale > 1) return;
    if (Math.abs(dx) >= 32 && Math.abs(dx) > 1.25 * Math.abs(dy)) live.current.turnSpatial(dx > 0 ? -1 : 1);
  };

  const onScroll = (event: { nativeEvent: NativeScrollEvent }) => {
    const top = event.nativeEvent.contentOffset.y;
    if (!count) return;
    setScrollTop(top);
    const index = pageAtOffset(offsets.tops, top);
    const withinPage = clamp((top - offsets.tops[index]) / offsets.heights[index], 0, 1);
    anchor.current = { pageIndex: index, withinPage };
    if (index !== page) setPage(index);
    onProgress({ kind: 'comic', pageIndex: index, pageName: pages[index]?.entryName ?? '', withinPage }, clamp((index + withinPage) / count, 0, 1));
  };
  const toggleMark = () => onToggleBookmark(currentLocator());
  const resetZoom = () => { setZoom(1); setPan({ x: 0, y: 0 }); };
  const changeMode = (value: ComicMode) => onSettingsChange({ comicMode: value });
  const previewText = useCallback((index: number) => {
    const target = clamp(index, 0, Math.max(0, count - 1));
    if (mode !== 'double') return String(target + 1);
    const group = groups[groupContaining(groups, target)] ?? [target];
    return group.map(item => item + 1).join('–');
  }, [count, mode, groups]);

  if (!count) {
    return (
      <View style={[s.emptyRoot, { backgroundColor: canvas, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={[s.emptyBack, { top: insets.top + 8, left: insets.left + 16 }]}>
          <Glass p={p} comic style={s.orb}>
            <IconButton p={p} name="chevron.left" label="返回书架" onPress={onBack} />
          </Glass>
        </View>
        <Icon name="doc" color={p.accent} size={36} />
        <Text style={[s.emptyTitle, { color: p.text }]}>无法打开这本书</Text>
        <Text style={[s.emptySub, { color: p.textMuted }]}>{book.title} · 漫画中没有可读取的图片。</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回书架"
          onPress={onBack}
          style={({ pressed }) => [s.emptyAction, { backgroundColor: p.accent }, pressed && s.pressed]}
        >
          <Text style={[s.emptyActionText, { color: p.onAccent }]}>返回书架</Text>
        </Pressable>
      </View>
    );
  }

  const height = Math.max(1, Math.min(bounds.height - 48, (bounds.width - 48) / (active.reduce((sum, index) => sum + (pages[index].width ?? 1000) / (pages[index].height ?? 1500), 0) || 1)));
  const pageText = mode === 'double' ? active.map(index => index + 1).join('–') : String(page + 1);

  // 画面视口避开刘海、底部横条和横屏左右安全区；页宽高按这个视口算，控制层和抽屉悬浮其上。
  return (
    <View style={[s.root, { backgroundColor: canvas }]}>
      <View
        style={[s.body, { marginTop: insets.top, marginBottom: insets.bottom, marginLeft: insets.left, marginRight: insets.right }]}
        onLayout={(event: LayoutChangeEvent) => setBounds({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
      >
        {mode === 'webtoon' ? (
          <ScrollView
            ref={strip}
            style={[s.sheetScroll, { backgroundColor: canvas }]}
            scrollEventThrottle={16}
            onScroll={onScroll}
            contentContainerStyle={{
              ...s.sheetBody,
              paddingTop: offsets.tops[range.first] ?? 0,
              paddingBottom: Math.max(0, offsets.total - (offsets.tops[range.last] ?? 0) - (offsets.heights[range.last] ?? 0)),
            }}
            onTouchStart={event => { drag.current = { dragged: false, at: Date.now(), x: event.nativeEvent.pageX, y: event.nativeEvent.pageY }; }}
            onTouchMove={event => { if (Math.hypot(event.nativeEvent.pageX - drag.current.x, event.nativeEvent.pageY - drag.current.y) > 8) drag.current.dragged = true; }}
            onTouchEnd={event => {
              const moved = Math.hypot(event.nativeEvent.pageX - drag.current.x, event.nativeEvent.pageY - drag.current.y) > 8;
              if (!drag.current.dragged && !moved && Date.now() - drag.current.at < 400 && !overlayOpen) setBars(value => !value);
            }}
          >
            {pages.slice(range.first, range.last + 1).map((item, relative) => {
              const index = relative + range.first;
              return (
                <View key={item.entryName} style={{ width: stripWidth, height: offsets.heights[index] }}>
                  <Image
                    source={{ uri: url(index) }}
                    style={s.sheet}
                    resizeMode="contain"
                    accessible={false}
                    onLoad={event => { const size = loadedSize(event); if (size && (!pages[index].width || !pages[index].height)) setDimensions(previous => previous[item.entryName] ? previous : { ...previous, [item.entryName]: size }); }}
                    onError={() => onError(`第 ${index + 1} 页读取失败`)}
                  />
                </View>
              );
            })}
          </ScrollView>
        ) : (
          <View style={s.stage} onTouchStart={gestureStart} onTouchMove={gestureMove} onTouchEnd={gestureEnd}>
            <View pointerEvents="none" style={[s.spread, { height, flexDirection: rtl ? 'row-reverse' : 'row', transform: [{ translateX: pan.x }, { translateY: pan.y }, { scale: zoom }] }]}>
              {active.map(index => (
                <Image
                  key={pages[index].entryName}
                  source={{ uri: url(index) }}
                  resizeMode="contain"
                  accessible
                  accessibilityLabel={`第 ${index + 1} 页`}
                  style={{ height, width: height * (pages[index].width ?? 1000) / (pages[index].height ?? 1500) }}
                  onLoad={event => { const size = loadedSize(event); if (size && (!pages[index].width || !pages[index].height)) setDimensions(previous => previous[pages[index].entryName] ? previous : { ...previous, [pages[index].entryName]: size }); }}
                  onError={() => onError(`第 ${index + 1} 页读取失败`)}
                />
              ))}
            </View>
          </View>
        )}
      </View>

      {!overlayOpen && zoom <= 1 ? <ReaderBackEdge onBack={onBack} /> : null}
      {origin && !overlayOpen && origin.pageIndex !== page && <ReturnPosition p={p} bottom={insets.bottom + (bars ? 205 : 50)}
        onPress={() => { goTo(origin.pageIndex, origin.withinPage); setOrigin(null); }} />}
      <ComicControls
        title={book.title}
        p={p}
        insets={insets}
        visible={bars}
        onHide={hideBars}
        overlayOpen={overlayOpen}
        mode={mode}
        comicModeSetting={settings.comicMode}
        narrowDouble={narrowDouble}
        rtl={rtl}
        shift={shift}
        saved={saved}
        page={page}
        count={count}
        pageText={pageText}
        previewText={previewText}
        canPrev={mode === 'webtoon' || groupIndex > 0}
        canNext={mode === 'webtoon' || groupIndex < groups.length - 1}
        zoom={zoom}
        onBack={onBack}
        onChangeMode={changeMode}
        onToggleDirection={() => onSettingsChange({ comicDirection: rtl ? 'ltr' : 'rtl' })}
        onToggleShift={() => setShift(value => !value)}
        onToggleBookmark={toggleMark}
        onOpenBookmarks={() => setBookmarksOpen(true)}
        onOpenJump={() => setJumpOpen(true)}
        onScrubCommit={index => jump(index)}
        onPrev={() => turn(-1)}
        onNext={() => turn(1)}
        onZoomOut={() => setZoom(value => clamp(value - .25, .5, 4))}
        onResetZoom={resetZoom}
        onZoomIn={() => setZoom(value => clamp(value + .25, .5, 4))}
      />

      {bookmarksOpen ? (
        <ComicBookmarksSheet
          p={p}
          bookmarks={bookmarks}
          thumbUrl={thumbUrl}
          onSelect={(pageIndex, withinPage) => { jump(pageIndex, withinPage); setBookmarksOpen(false); }}
          onClose={() => setBookmarksOpen(false)}
        />
      ) : null}

      {jumpOpen ? (
        <ComicJumpSheet
          p={p}
          currentPage={page}
          count={count}
          onCommit={index => { jump(index); setJumpOpen(false); }}
          onClose={() => setJumpOpen(false)}
        />
      ) : null}
    </View>
  );
}
