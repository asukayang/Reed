import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import type { GestureResponderEvent, LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isAndroid, type NativePalette } from '../../theme/native';
import { Glass, IconButton, useGlassPreferences } from '../mobile-ui';
import { chapterText, clamp, previewChapter, type ChapterInfo, type SectionHint } from './EbookTypes.native';
import { ReaderActions, useWideDock, wideDockStyle } from '../ReaderActions.native';

export interface EbookControlsProps {
  p: NativePalette;
  visible: boolean;
  ready: boolean;
  isPdf: boolean;
  chapter: string;
  bookTitle: string;
  percentage: number;
  pageCount: number;
  currentPdfPage: number;
  pdfZoom: number;
  marked: boolean;
  canBookmark: boolean;
  onBack: () => void;
  onSearch: () => void;
  onToggleBookmark: () => void;
  onOpenContents: () => void;
  onOpenAppearance: () => void;
  onNavigate: (direction: 'previous' | 'next') => void;
  info: ChapterInfo | null;
  sections: SectionHint[];
  onOpenBookmarks: () => void;
  onChapter: (direction: 'previous' | 'next') => void;
  onSeek: (percentage: number, withinChapter: boolean) => void;
  onScrubChange: (scrubbing: boolean) => void;
  onZoom: (zoom: number) => void;
  onOpenPageJump: () => void;
  onInteract: () => void;
}

const KNOB_SIZE = isAndroid ? 10 : 20;
const TRACK_INSET = KNOB_SIZE / 2;

export function EbookControls(props: EbookControlsProps) {
  const {
    p,
    visible,
    ready,
    isPdf,
    chapter,
    bookTitle,
    percentage,
    pageCount,
    currentPdfPage,
    pdfZoom,
    marked,
    canBookmark,
    onBack,
    onToggleBookmark,
    onOpenContents,
    onOpenAppearance,
    onNavigate,
    onSeek,
    onScrubChange,
    onZoom,
    onOpenPageJump,
    onInteract,
  } = props;

  const insets = useSafeAreaInsets();
  const wide = useWideDock(Math.max(16, insets.left) + Math.max(16, insets.right));
  const { reduced } = useGlassPreferences();
  const [rendered, setRendered] = useState(visible);
  if (visible && !rendered) setRendered(true);
  const [scrub, setScrub] = useState<number | null>(null);
  const [whole, setWhole] = useState(false);
  if (!visible && whole) setWhole(false);
  const { info, sections } = props;
  const local = !!info && !whole;
  const progress = local ? info.ratio : percentage;
  const [trackWidth, setTrackWidth] = useState(1);
  const [anim] = useState(() => new Animated.Value(visible ? 1 : 0));

  const visibleRef = useRef(visible);
  useLayoutEffect(() => {
    visibleRef.current = visible;
  });
  const trackWidthRef = useRef(1);
  const originX = useRef(0);
  const scrubbing = useRef(false);

  useEffect(() => {
    const animation = reduced
      ? Animated.timing(anim, { toValue: visible ? 1 : 0, duration: 150, useNativeDriver: true })
      : Animated.spring(anim, { toValue: visible ? 1 : 0, damping: 22, stiffness: 280, mass: 1, useNativeDriver: true });
    animation.start(({ finished }) => {
      if (finished && !visibleRef.current) setRendered(false);
    });
    return () => animation.stop();
  }, [anim, reduced, visible]);

  useEffect(() => {
    return () => {
      if (scrubbing.current) {
        scrubbing.current = false;
        onScrubChange(false);
      }
    };
  }, [onScrubChange]);

  const topTranslateY = useMemo(
    () => (reduced ? 0 : anim.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] })),
    [anim, reduced],
  );
  const bottomTranslateY = useMemo(
    () => (reduced ? 0 : anim.interpolate({ inputRange: [0, 1], outputRange: [8, 0] })),
    [anim, reduced],
  );

  if (!rendered) return null;

  const ratioFromPageX = (pageX: number) => clamp((pageX - originX.current) / Math.max(1, trackWidthRef.current), 0, 1);

  const handleSliderGrant = (event: GestureResponderEvent) => {
    if (!ready) return;
    originX.current = event.nativeEvent.pageX - event.nativeEvent.locationX + TRACK_INSET;
    const ratio = ratioFromPageX(event.nativeEvent.pageX);
    scrubbing.current = true;
    setScrub(ratio);
    onScrubChange(true);
  };

  const handleSliderMove = (event: GestureResponderEvent) => {
    if (!scrubbing.current) return;
    setScrub(ratioFromPageX(event.nativeEvent.pageX));
  };

  const handleSliderRelease = (event: GestureResponderEvent) => {
    if (!scrubbing.current) return;
    const ratio = ratioFromPageX(event.nativeEvent.pageX);
    scrubbing.current = false;
    setScrub(null);
    onScrubChange(false);
    onSeek(ratio, local);
  };

  const handleSliderCancel = () => {
    if (!scrubbing.current) return;
    scrubbing.current = false;
    setScrub(null);
    onScrubChange(false);
  };

  const handleTrackLayout = (event: LayoutChangeEvent) => {
    const inner = Math.max(1, event.nativeEvent.layout.width - TRACK_INSET * 2);
    trackWidthRef.current = inner;
    setTrackWidth(inner);
  };

  const displayPct = clamp(scrub ?? progress, 0, 1);
  const percent = `${Math.round((local ? percentage : displayPct) * 100)}%`;
  const preview = scrub === null || !info ? '' : local ? chapterText(info, scrub)
    : `${previewChapter(sections, scrub)}  ${percent}`;
  const step = (next: boolean) => {
    const disabled = !ready || (info ? !(next ? info.next : info.previous) : isPdf && (next ? currentPdfPage >= pageCount : currentPdfPage <= 1));
    const unit = info ? '章' : '页';
    return <Pressable accessibilityRole="button" accessibilityLabel={`${next ? '下' : '上'}一${unit}`} disabled={disabled}
      style={({ pressed }) => [s.step, disabled && s.disabled, pressed && s.pressed]}
      onPress={() => { onInteract(); (info ? props.onChapter : onNavigate)(next ? 'next' : 'previous'); }}>
      <Text style={{ color: p.text, fontSize: 13 }}>{next ? '下' : '上'}{unit}</Text>
    </Pressable>;
  };
  const displayPdfPage =
    pageCount > 0
      ? scrub === null
        ? clamp(currentPdfPage, 1, pageCount)
        : Math.round(displayPct * Math.max(0, pageCount - 1)) + 1
      : 0;

  const sideLeft = Math.max(16, insets.left);
  const sideRight = Math.max(16, insets.right);
  const pointer = visible ? 'box-none' : 'none';
  const zoomMin = pdfZoom <= 0.5;
  const zoomMax = pdfZoom >= 4;

  return (
    <>
      {/* 顶栏总高 48pt（安全区 +6 至 +54），为安全区 +64 下方的跨设备接力留出 10pt 间距。 */}
      <Animated.View
        pointerEvents={pointer}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? 'yes' : 'no-hide-descendants'}
        style={[s.topBar, { top: insets.top + 6, left: sideLeft, right: sideRight, opacity: anim, transform: [{ translateY: topTranslateY }] }]}
      >
        <Glass p={p} style={s.orb}>
          <IconButton p={p} name="chevron.left" label="返回书架" onPress={onBack} />
        </Glass>
        <Glass p={p} style={s.orb}>
          <IconButton p={p} name="magnifyingglass" label="全文搜索" disabled={!ready || !props.canBookmark} onPress={props.onSearch} />
        </Glass>
      </Animated.View>

      <Animated.View
        pointerEvents={pointer}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? 'yes' : 'no-hide-descendants'}
        style={[s.bottomWrap, { bottom: insets.bottom + 12, left: sideLeft, right: sideRight, opacity: anim, transform: [{ translateY: bottomTranslateY }] }]}
      >
        {!!preview && <View pointerEvents="none" style={{ maxWidth: '95%', marginBottom: 10 }}>
          <Glass p={p} style={{ paddingVertical: 11, paddingHorizontal: 18 }}>
            <Text numberOfLines={1} style={[s.tabular, { color: p.text, fontSize: 14 }]}>{preview}</Text>
          </Glass>
        </View>}
        <Glass p={p} style={[s.bottomGlass, wide && wideDockStyle.panel]}>
          <View style={wide ? wideDockStyle.navigation : undefined}>
          <View style={s.bottomHead}>
            {isPdf ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={pageCount > 0 ? `第 ${displayPdfPage} / ${pageCount} 页，点按跳转到指定页` : 'PDF 页码'}
                  disabled={!ready || pageCount <= 0}
                  onPress={() => {
                    onInteract();
                    onOpenPageJump();
                  }}
                  style={({ pressed }) => [s.pageJumpBtn, pressed && s.pressed, (!ready || pageCount <= 0) && s.disabled]}
                >
                  <Text style={[s.chapterText, s.tabular, { color: p.text }]} numberOfLines={1}>
                    {pageCount > 0 ? `第 ${displayPdfPage} / ${pageCount} 页` : chapter || bookTitle}
                  </Text>
                </Pressable>
                <View style={[s.zoomPill, { backgroundColor: p.accentSoft }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="缩小 PDF"
                    disabled={!ready || zoomMin}
                    hitSlop={6}
                    onPress={() => {
                      onInteract();
                      onZoom(Number((pdfZoom - 0.25).toFixed(2)));
                    }}
                    style={({ pressed }) => [s.zoomStep, pressed && s.pressed, (!ready || zoomMin) && s.disabled]}
                  >
                    <Text style={[s.zoomGlyph, { color: p.accent }]}>−</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="适合页面"
                    disabled={!ready}
                    hitSlop={4}
                    onPress={() => {
                      onInteract();
                      onZoom(1);
                    }}
                    style={({ pressed }) => [s.zoomValueBtn, pressed && s.pressed, !ready && s.disabled]}
                  >
                    <Text style={[s.zoomValue, s.tabular, { color: p.accent }]}>{Math.round(pdfZoom * 100)}%</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="放大 PDF"
                    disabled={!ready || zoomMax}
                    hitSlop={6}
                    onPress={() => {
                      onInteract();
                      onZoom(Number((pdfZoom + 0.25).toFixed(2)));
                    }}
                    style={({ pressed }) => [s.zoomStep, pressed && s.pressed, (!ready || zoomMax) && s.disabled]}
                  >
                    <Text style={[s.zoomGlyph, { color: p.accent }]}>+</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <Pressable accessibilityRole="button" accessibilityLabel="打开章节目录" style={s.pageJumpBtn} onPress={onOpenContents}>
                  <Text numberOfLines={1} style={{ color: p.text, fontWeight: '600', fontSize: 14 }}>{whole ? '全书进度' : chapter || bookTitle}  ›</Text>
                </Pressable>
                {local && <Text style={[s.percentText, s.tabular, { color: p.textMuted }]}>{chapterText(info, displayPct)}</Text>}
                <Pressable accessibilityRole="button" accessibilityLabel={local ? '切换到全书进度' : '切换到本章进度'}
                  disabled={!info || scrub !== null} style={s.step} onPress={() => { setWhole(!whole); onInteract(); }}>
                  <Text style={[s.percentText, s.tabular, { color: p.onAccentSoft ?? p.accent, backgroundColor: p.accentSoft, borderRadius: 16, overflow: 'hidden', paddingHorizontal: 9, paddingVertical: 5 }]}>{isAndroid && whole ? `全书 ${percent}` : percent}</Text>
                </Pressable>
              </>
            )}
          </View>

          <View style={s.scrubRow}>
            {info || isAndroid ? step(false) : <IconButton
              p={p}
              name="chevron.left"
              label="上一页"
              disabled={!ready}
              onPress={() => {
                onInteract();
                onNavigate('previous');
              }}
            />}
            <View
              accessibilityRole="adjustable"
              accessibilityLabel="阅读进度"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(displayPct * 100) }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={event => {
                if (!ready) return;
                onInteract();
                const delta = local && info.pages ? 1 / Math.max(1, info.pages - 1) : 0.05;
                onSeek(clamp(progress + (event.nativeEvent.actionName === 'increment' ? delta : -delta), 0, 1), local);
              }}
              style={[s.slider, !ready && s.disabled]}
              onLayout={handleTrackLayout}
              onStartShouldSetResponder={() => ready}
              onMoveShouldSetResponder={() => ready}
              onResponderTerminationRequest={() => false}
              onResponderGrant={handleSliderGrant}
              onResponderMove={handleSliderMove}
              onResponderRelease={handleSliderRelease}
              onResponderTerminate={handleSliderCancel}
            >
              <View pointerEvents="none" style={[s.track, { backgroundColor: p.border }]}>
                {isAndroid && <View style={{position: 'absolute', right: 2, top: 3, width: 4, height: 4, borderRadius: 2, backgroundColor: p.accent}} />}
                <View style={[s.fill, { backgroundColor: p.accent, width: `${displayPct * 100}%` }]} />
              </View>
              <View
                pointerEvents="none"
                style={[
                  s.knob,
                  {
                    backgroundColor: isAndroid ? p.accent : p.card,
                    borderColor: isAndroid ? p.accent : p.border,
                    left: displayPct * trackWidth,
                    transform: [{ scale: scrub === null ? 1 : 1.12 }],
                  },
                ]}
              />
            </View>
            {info || isAndroid ? step(true) : <IconButton
              p={p}
              name="chevron.right"
              label="下一页"
              disabled={!ready}
              onPress={() => {
                onInteract();
                onNavigate('next');
              }}
            />}
          </View>
          </View>
          <ReaderActions p={p} wide={wide} actions={[
            { icon: 'list.bullet', title: '目录', run: onOpenContents },
            { icon: 'bookmark.square', title: '书签', run: props.onOpenBookmarks },
            { icon: marked ? 'bookmark.fill' : 'bookmark', title: marked ? '已添加' : '加书签', active: marked,
              label: marked ? '移除当前书签' : '添加当前书签', disabled: !ready || !canBookmark,
              run: () => { onInteract(); onToggleBookmark(); } },
            { icon: isPdf ? 'circle.lefthalf.filled' : 'textformat.size', title: isPdf ? '主题' : '排版', run: onOpenAppearance },
          ]} />
        </Glass>
      </Animated.View>
    </>
  );
}

const s = StyleSheet.create({
  step: { minWidth: isAndroid ? 48 : 44, minHeight: isAndroid ? 48 : 44, justifyContent: 'center', alignItems: 'center' },
  topBar: {
    position: 'absolute',
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  orb: {
    width: 48,
    height: 48,
    padding: isAndroid ? 0 : 2,
  },
  bottomWrap: {
    position: 'absolute',
    zIndex: 20,
    alignItems: 'center',
  },
  bottomGlass: {
    width: '100%',
    maxWidth: 640,
    flexDirection: 'column',
    alignItems: 'stretch',
    borderRadius: isAndroid ? 28 : 26,
    paddingHorizontal: 14,
    paddingTop: 5,
    paddingBottom: 6,
    gap: 2,
  },
  bottomHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 4,
    minHeight: isAndroid ? 48 : 34,
  },
  chapterText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  percentText: {
    fontSize: 12.5,
  },
  pageJumpBtn: {
    flex: 1,
    minHeight: isAndroid ? 48 : 40,
    justifyContent: 'center',
  },
  zoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 999,
    borderCurve: 'continuous',
    paddingHorizontal: 2,
    height: isAndroid ? 48 : 36,
  },
  zoomStep: {
    width: isAndroid ? 48 : 34,
    height: isAndroid ? 48 : 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomGlyph: {
    fontSize: 16,
    fontWeight: '500',
  },
  zoomValueBtn: {
    minWidth: isAndroid ? 48 : 46,
    height: isAndroid ? 48 : 36,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomValue: {
    fontSize: 13,
    fontWeight: '600',
  },
  scrubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginHorizontal: -4,
  },
  slider: {
    flex: 1,
    height: isAndroid ? 48 : 44,
    justifyContent: 'center',
    paddingHorizontal: TRACK_INSET,
  },
  track: {
    height: isAndroid ? 10 : 4,
    borderRadius: isAndroid ? 6 : 2,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 2,
  },
  knob: {
    position: 'absolute',
    width: KNOB_SIZE,
    height: isAndroid ? 32 : KNOB_SIZE,
    borderRadius: KNOB_SIZE / 2,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.18)',
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  pressed: {
    opacity: 0.65,
  },
  disabled: {
    opacity: 0.38,
  },
});
