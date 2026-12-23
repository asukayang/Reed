import { useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { motion as androidMotion } from '../../theme/android';
import { motion } from '../../../src/shared/design/ios-liquid-glass/ios-liquid-glass-tokens.json';
import { isAndroid, type NativePalette } from '../../theme/native';
import { Glass, Icon, IconButton, Segment, Sheet } from '../mobile-ui';
import { ComicScrubber } from './ComicScrubber.native';
import { ReaderActions, useWideDock, wideDockStyle } from '../ReaderActions.native';

export type ComicMode = 'single' | 'double' | 'webtoon';

const MODE_LABEL: Record<ComicMode, string> = { single: '单页', double: '双页', webtoon: '条漫' };
const MODE_ITEMS = [
  { value: 'single', label: '单页' },
  { value: 'double', label: '双页' },
  { value: 'webtoon', label: '条漫' },
] as const;
const PILL_BG = 'rgba(255, 255, 255, 0.08)';
const PILL_PRESSED = 'rgba(255, 255, 255, 0.14)';

export interface ComicControlsProps {
  title: string;
  p: NativePalette;
  insets: { top: number; bottom: number; left: number; right: number };
  visible: boolean;
  overlayOpen: boolean;
  mode: ComicMode;
  comicModeSetting: ComicMode;
  narrowDouble: boolean;
  rtl: boolean;
  shift: boolean;
  saved: boolean;
  page: number;
  count: number;
  pageText: string;
  previewText: (pageIndex: number) => string;
  canPrev: boolean;
  canNext: boolean;
  zoom: number;
  onBack: () => void;
  onHide: () => void;
  onChangeMode: (mode: ComicMode) => void;
  onToggleDirection: () => void;
  onToggleShift: () => void;
  onToggleBookmark: () => void;
  onOpenBookmarks: () => void;
  onOpenJump: () => void;
  onScrubCommit: (pageIndex: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onZoomIn: () => void;
}

function ComicBarLayer(props: Omit<ComicControlsProps, 'visible' | 'overlayOpen'>) {
  const {
    p, insets, mode, comicModeSetting, narrowDouble, rtl, shift, saved,
    page, count, pageText, previewText, canPrev, canNext, zoom,
    onBack, onChangeMode, onToggleDirection, onToggleShift, onToggleBookmark,
    onOpenBookmarks, onOpenJump, onScrubCommit, onPrev, onNext, onZoomOut, onResetZoom, onZoomIn,
  } = props;
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [previewPage, setPreviewPage] = useState<number | null>(null);
  const [screenReader, setScreenReader] = useState(true);
  const [touching, setTouching] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isScreenReaderEnabled().then(v => { if (live) setScreenReader(v); });
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => { live = false; sub.remove(); };
  }, []);
  const { onHide } = props;
  useEffect(() => {
    if (screenReader || touching || modeMenuOpen || previewPage !== null) return;
    const timer = setTimeout(onHide, isAndroid ? androidMotion.readerAutoHideMs : motion.readerAutoHideMs);
    return () => clearTimeout(timer);
  }, [screenReader, touching, modeMenuOpen, previewPage, onHide, page, zoom, saved, rtl, shift]);
  const touch = { onTouchStart: () => setTouching(true), onTouchEnd: () => setTouching(false), onTouchCancel: () => setTouching(false) };

  const displayPageText = previewPage === null ? pageText : previewText(previewPage);
  const topOffset = insets.top + 8;
  const bottomOffset = insets.bottom + 12;
  const leftOffset = insets.left + 16;
  const rightOffset = insets.right + 16;
  const wide = useWideDock(leftOffset + rightOffset);
  const scrubber = <ComicScrubber p={p} page={page} count={count} onPreview={setPreviewPage} onCommit={onScrubCommit} />;

  return (
    <>
      <View {...touch} pointerEvents="box-none" style={[s.topRow, { top: topOffset, left: leftOffset, right: rightOffset }]}>
        <Glass p={p} comic style={s.orb}>
          <IconButton p={p} name="chevron.left" label="返回书架" onPress={onBack} />
        </Glass>
        <Text numberOfLines={1} style={{ flex: 1, marginRight: 54, color: p.textMuted, textAlign: 'center', fontSize: 13 }}>{props.title}</Text>
      </View>

      {modeMenuOpen ? (
        <Sheet p={p} comic title={isAndroid ? '阅读方式' : '阅读模式'} fraction={isAndroid ? .55 : .32} onClose={() => setModeMenuOpen(false)}>
            <Segment
              p={p}
              items={MODE_ITEMS}
              value={comicModeSetting}
              onChange={value => {
                setModeMenuOpen(false);
                onChangeMode(value as ComicMode);
              }}
            />
            {narrowDouble ? (
              <Text style={[s.narrowHint, { color: p.textMuted }]}>窄屏按单页显示，宽屏自动双页</Text>
            ) : null}
            {mode !== 'webtoon' && <View style={s.actionRow}>
              <Pressable accessibilityRole="button" onPress={onToggleDirection} style={s.topTextBtn}><Text style={{ color: p.text }}>{rtl ? '右翻（日漫）' : '左翻'} ⇄</Text></Pressable>
              {mode === 'double' && <Pressable accessibilityRole="button" accessibilityState={{selected: shift}} onPress={onToggleShift} style={s.topTextBtn}><Text style={{ color: shift ? p.accent : p.text }}>双页错位 +1</Text></Pressable>}
            </View>}
            {isAndroid && mode !== 'webtoon' && <View style={s.actionRow}>
              <Text style={{ color: p.text, paddingLeft: 10 }}>缩放</Text>
              <View style={[s.zoomPill, { backgroundColor: p.accentSoft }]}>
                <IconButton p={p} name="minus" label="缩小" disabled={zoom <= .501} onPress={onZoomOut} />
                <Pressable accessibilityRole="button" accessibilityLabel="复位缩放" onPress={onResetZoom} style={s.zoomReset}>
                  <Text style={[s.zoomText, { color: p.onAccentSoft ?? p.text }]}>{Math.round(zoom * 100)}%</Text>
                </Pressable>
                <IconButton p={p} name="plus" label="放大" disabled={zoom >= 3.999} onPress={onZoomIn} />
              </View>
            </View>}
        </Sheet>
      ) : null}

      <View {...touch} pointerEvents="box-none" style={[s.bottomWrap, { bottom: bottomOffset, left: leftOffset, right: rightOffset }]}>
        <Glass p={p} comic style={[s.bottomCard, wide && wideDockStyle.panel]}>
          <View style={wide ? wideDockStyle.navigation : undefined}>
          <View style={[s.scrubRow, {justifyContent: 'space-between'}]}>
            {!isAndroid && scrubber}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${displayPageText} / ${count}，跳转页码`}
              hitSlop={4}
              onPress={() => { setModeMenuOpen(false); onOpenJump(); }}
              style={({ pressed }) => [s.pagePill, { backgroundColor: pressed ? PILL_PRESSED : PILL_BG }]}
            >
              <Text style={[s.pagePillText, { color: isAndroid ? p.text : p.accent }]}>{isAndroid ? `第 ${displayPageText} / ${count} 页` : `${displayPageText} / ${count}`}</Text>
            </Pressable>
            {isAndroid && <Pressable accessibilityRole="button" accessibilityLabel="切换阅读方式" style={s.topTextBtn} onPress={() => setModeMenuOpen(true)}>
              <Text style={{ color: p.onAccentSoft ?? p.text, backgroundColor: p.accentSoft, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 18 }}>{MODE_LABEL[mode]}</Text>
            </Pressable>}
          </View>

          <View style={s.actionRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="上一页"
              accessibilityState={{ disabled: !canPrev }}
              disabled={!canPrev}
              onPress={() => { setModeMenuOpen(false); onPrev(); }}
              style={({ pressed }) => [s.navBtn, !canPrev && s.disabled, pressed && s.pressed]}
            >
              <Text style={[s.navText, { color: p.text }]}>上一页</Text>
            </Pressable>

            {isAndroid ? scrubber : mode !== 'webtoon' ? (
              <View style={s.zoomPill}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="缩小"
                  accessibilityState={{ disabled: zoom <= 0.501 }}
                  disabled={zoom <= 0.501}
                  hitSlop={{ top: 3, bottom: 3, left: 4, right: 0 }}
                  onPress={() => { setModeMenuOpen(false); onZoomOut(); }}
                  style={({ pressed }) => [s.zoomStep, zoom <= 0.501 && s.disabled, pressed && s.zoomPressed]}
                >
                  <Icon name="minus" color={p.accent} size={14} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="复位缩放"
                  hitSlop={{ top: 3, bottom: 3 }}
                  onPress={() => { setModeMenuOpen(false); onResetZoom(); }}
                  style={({ pressed }) => [s.zoomReset, pressed && s.zoomPressed]}
                >
                  <Text style={[s.zoomText, { color: p.accent }]}>{Math.round(zoom * 100)}%</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="放大"
                  accessibilityState={{ disabled: zoom >= 3.999 }}
                  disabled={zoom >= 3.999}
                  hitSlop={{ top: 3, bottom: 3, left: 0, right: 4 }}
                  onPress={() => { setModeMenuOpen(false); onZoomIn(); }}
                  style={({ pressed }) => [s.zoomStep, zoom >= 3.999 && s.disabled, pressed && s.zoomPressed]}
                >
                  <Icon name="plus" color={p.accent} size={14} />
                </Pressable>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="下一页"
              accessibilityState={{ disabled: !canNext }}
              disabled={!canNext}
              onPress={() => { setModeMenuOpen(false); onNext(); }}
              style={({ pressed }) => [s.navBtn, !canNext && s.disabled, pressed && s.pressed]}
            >
              <Text style={[s.navText, { color: p.text }]}>下一页</Text>
            </Pressable>
          </View>
          </View>
          <ReaderActions p={p} wide={wide} actions={[
            { icon: 'book', title: '跳页', run: onOpenJump },
            { icon: 'bookmark.square', title: '书签', run: onOpenBookmarks },
            { icon: saved ? 'bookmark.fill' : 'bookmark', title: saved ? '已添加' : '加书签', active: saved,
              label: saved ? '移除当前书签' : '添加当前书签', run: onToggleBookmark },
            { icon: 'rectangle.split.2x1', title: '阅读方式', label: `阅读方式：${MODE_LABEL[mode]}`, run: () => setModeMenuOpen(true) },
          ]} />
        </Glass>
      </View>
    </>
  );
}

export function ComicControls(props: ComicControlsProps) {
  const { visible, overlayOpen, p, insets, pageText, count, ...barProps } = props;

  if (!visible && !overlayOpen) {
    return (
      <View pointerEvents="none" style={[s.hintWrap, { bottom: insets.bottom + 6, right: insets.right + 16 }]}>
        <Glass p={p} comic style={s.hint}>
          <Text style={[s.hintText, { color: p.text }]}>{pageText} / {count}</Text>
        </Glass>
      </View>
    );
  }

  if (!visible || overlayOpen) return null;
  return <ComicBarLayer p={p} insets={insets} pageText={pageText} count={count} {...barProps} />;
}

const s = StyleSheet.create({
  hintWrap: { position: 'absolute', zIndex: 10 },
  hint: { minHeight: 32, paddingHorizontal: 13 },
  hintText: { fontSize: 12, fontWeight: '500', fontVariant: ['tabular-nums'] },
  topRow: { position: 'absolute', zIndex: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  orb: { width: isAndroid ? 48 : 44, height: isAndroid ? 48 : 44 },
  topTextBtn: { minHeight: isAndroid ? 48 : 44, minWidth: isAndroid ? 48 : 44, paddingHorizontal: 10, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  narrowHint: { fontSize: 11.5, textAlign: 'center', paddingBottom: 2 },
  bottomWrap: { position: 'absolute', zIndex: 20, alignItems: 'center' },
  bottomCard: { width: '100%', maxWidth: 660, flexDirection: 'column', alignItems: 'stretch', borderRadius: isAndroid ? 28 : 26, paddingHorizontal: 16, paddingTop: isAndroid ? 5 : 10, paddingBottom: 8, gap: 4 },
  scrubRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  pagePill: { minHeight: isAndroid ? 48 : 36, paddingHorizontal: 13, borderRadius: 999, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  pagePillText: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  actionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  navBtn: { minHeight: isAndroid ? 48 : 44, minWidth: 52, paddingHorizontal: 6, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  navText: { fontSize: 14, fontWeight: '500' },
  zoomPill: { flexDirection: 'row', alignItems: 'center', borderRadius: 999, borderCurve: 'continuous', backgroundColor: PILL_BG, overflow: 'hidden' },
  zoomStep: { width: isAndroid ? 48 : 40, height: isAndroid ? 48 : 38, alignItems: 'center', justifyContent: 'center' },
  zoomReset: { minWidth: 50, height: isAndroid ? 48 : 38, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  zoomPressed: { backgroundColor: PILL_PRESSED },
  zoomText: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  disabled: { opacity: 0.38 },
  pressed: { opacity: 0.7 },
});
