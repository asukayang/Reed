import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { GestureResponderEvent } from 'react-native';
import type { Bookmark, Locator, ReaderTheme } from '../../core/types';
import type { NativePalette } from '../../theme/native';
import { Icon, Segment, Sheet, useGlassPreferences } from '../mobile-ui';
import { clamp, dangerColor, locatorText, type TocEntry } from './EbookTypes.native';

export interface EbookContentsSheetProps {
  p: NativePalette;
  theme: ReaderTheme;
  tab: 'toc' | 'bookmarks';
  toc: TocEntry[];
  tocHref: string | null;
  chapter: string;
  bookmarks: Bookmark[];
  onTabChange: (tab: 'toc' | 'bookmarks') => void;
  onSelectToc: (href: string) => void;
  onJumpBookmark: (locator: Locator) => void;
  onRemoveBookmark: (locator: Locator) => void;
  onClose: () => void;
}

const DELETE_WIDTH = 76;

function BookmarkRow({
  p,
  danger,
  mark,
  index,
  isOpen,
  anyOpen,
  reduced,
  onOpen,
  onCloseSwipe,
  onJump,
  onRemove,
}: {
  p: NativePalette;
  danger: string;
  mark: Bookmark;
  index: number;
  isOpen: boolean;
  anyOpen: boolean;
  reduced: boolean;
  onOpen: (id: string) => void;
  onCloseSwipe: () => void;
  onJump: (locator: Locator) => void;
  onRemove: (locator: Locator) => void;
}) {
  const [tx] = useState(() => new Animated.Value(isOpen ? -DELETE_WIDTH : 0));
  const openRef = useRef(isOpen);
  useLayoutEffect(() => {
    openRef.current = isOpen;
  });
  const touch = useRef({ startX: 0, startY: 0, startOffset: 0, lastX: 0, lastAt: 0 });
  const title = mark.excerpt || mark.note || `书签 ${index + 1}`;

  useEffect(() => {
    const target = isOpen ? -DELETE_WIDTH : 0;
    if (reduced) {
      tx.setValue(target);
      return;
    }
    const anim = Animated.spring(tx, { toValue: target, damping: 24, stiffness: 280, mass: 1, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [isOpen, reduced, tx]);

  const animateTo = (target: number) => {
    if (reduced) tx.setValue(target);
    else Animated.spring(tx, { toValue: target, damping: 24, stiffness: 280, mass: 1, useNativeDriver: true }).start();
  };

  const snapBack = () => {
    animateTo(openRef.current ? -DELETE_WIDTH : 0);
  };

  const handleTouchStart = (event: GestureResponderEvent) => {
    const { pageX, pageY } = event.nativeEvent;
    touch.current = { startX: pageX, startY: pageY, startOffset: openRef.current ? -DELETE_WIDTH : 0, lastX: pageX, lastAt: Date.now() };
  };

  const shouldSwipe = (event: GestureResponderEvent) => {
    const dx = event.nativeEvent.pageX - touch.current.startX;
    const dy = event.nativeEvent.pageY - touch.current.startY;
    return Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.5;
  };

  const handleGrant = (event: GestureResponderEvent) => {
    touch.current.startOffset = openRef.current ? -DELETE_WIDTH : 0;
    touch.current.lastX = event.nativeEvent.pageX;
    touch.current.lastAt = Date.now();
  };

  const handleMove = (event: GestureResponderEvent) => {
    const pageX = event.nativeEvent.pageX;
    const dx = pageX - touch.current.startX;
    tx.setValue(clamp(touch.current.startOffset + dx, -DELETE_WIDTH, 0));
    touch.current.lastX = pageX;
    touch.current.lastAt = Date.now();
  };

  const handleRelease = (event: GestureResponderEvent) => {
    const pageX = event.nativeEvent.pageX;
    const dx = pageX - touch.current.startX;
    const dt = Math.max(1, Date.now() - touch.current.lastAt);
    const vx = (pageX - touch.current.lastX) / dt;
    const end = touch.current.startOffset + dx;
    const willOpen = end < -DELETE_WIDTH / 2 || vx < -0.35;
    animateTo(willOpen ? -DELETE_WIDTH : 0);
    if (willOpen) onOpen(mark.id);
    else onCloseSwipe();
  };

  return (
    <View style={[s.bookmarkWrap, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.border }]}>
      <View style={[s.deleteTray, { borderLeftColor: p.border }]} pointerEvents={isOpen ? 'auto' : 'none'}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`删除${title}`}
          onPress={() => {
            onCloseSwipe();
            onRemove(mark.locator);
          }}
          style={({ pressed }) => [s.deleteBtn, pressed && { opacity: 0.6 }]}
        >
          <Text style={[s.deleteText, { color: danger }]}>删除</Text>
        </Pressable>
      </View>

      <Animated.View
        onTouchStart={handleTouchStart}
        onMoveShouldSetResponder={shouldSwipe}
        onResponderTerminationRequest={() => false}
        onResponderGrant={handleGrant}
        onResponderMove={handleMove}
        onResponderRelease={handleRelease}
        onResponderTerminate={snapBack}
        style={[s.bookmarkForeground, { backgroundColor: p.card, transform: [{ translateX: tx }] }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityHint="点按跳转，左滑或长按可删除"
          accessibilityActions={[{ name: 'delete', label: '删除书签' }]}
          onAccessibilityAction={event => {
            if (event.nativeEvent.actionName === 'delete') onRemove(mark.locator);
          }}
          onPress={() => {
            if (anyOpen) {
              onCloseSwipe();
              return;
            }
            onJump(mark.locator);
          }}
          onLongPress={() => onOpen(mark.id)}
          style={({ pressed }) => [s.bookmarkRow, pressed && { backgroundColor: p.surfaceHover }]}
        >
          <View style={s.bookmarkBody}>
            <Text style={[s.itemTitle, { color: p.text }]} numberOfLines={2}>
              {title}
            </Text>
            <Text style={[s.itemMeta, { color: p.textMuted }]} numberOfLines={1}>
              {locatorText(mark.locator)}
            </Text>
          </View>
          <Icon name="chevron.right" color={p.textFaint} size={15} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

export function EbookContentsSheet({
  p,
  theme,
  tab,
  toc,
  tocHref,
  chapter,
  bookmarks,
  onTabChange,
  onSelectToc,
  onJumpBookmark,
  onRemoveBookmark,
  onClose,
}: EbookContentsSheetProps) {
  const { reduced } = useGlassPreferences();
  const [swipedId, setSwipedId] = useState<string | null>(null);
  const danger = dangerColor(theme);

  const activeSwipedId = tab === 'bookmarks' && swipedId && bookmarks.some(mark => mark.id === swipedId) ? swipedId : null;

  const trimmedChapter = chapter.trim();
  const activeTocIndex = tocHref != null ? toc.findIndex(item => item.href === tocHref)
    : trimmedChapter ? toc.findIndex(item => item.label.trim() === trimmedChapter) : -1;
  const list = useRef<FlatList<TocEntry>>(null);
  const [height, setHeight] = useState(0);
  const rowHeight = Math.ceil(40 * Math.max(1, useWindowDimensions().fontScale)) + 16;
  useLayoutEffect(() => {
    if (tab !== 'toc' || !height || activeTocIndex < 0) return;
    const offset = clamp((activeTocIndex + 0.5) * rowHeight - height / 2, 0, Math.max(0, toc.length * rowHeight - height));
    list.current?.scrollToOffset({ offset, animated: false });
  }, [tab, activeTocIndex, height, rowHeight, toc.length]);
  const tabItems = useMemo(
    () =>
      [
        { value: 'toc', label: '目录' },
        { value: 'bookmarks', label: `书签 · ${bookmarks.length}` },
      ] as const,
    [bookmarks.length],
  );

  return (
    <Sheet p={p} title={tab === 'toc' ? '目录' : '书签'} onClose={onClose} fraction={0.75} scroll={tab !== 'toc'}>
      <View style={s.segmentWrap}>
        <Segment
          p={p}
          items={tabItems}
          value={tab}
          onChange={value => {
            setSwipedId(null);
            onTabChange(value as 'toc' | 'bookmarks');
          }}
        />
      </View>

      <View style={[s.card, tab === 'toc' && { flexShrink: 1 }, { backgroundColor: p.card }]}>
        {tab === 'toc' ? (
          toc.length > 0 ? (
            <FlatList
              ref={list}
              data={toc}
              keyExtractor={(item, index) => `${item.href}-${index}`}
              onLayout={event => setHeight(event.nativeEvent.layout.height)}
              getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
              renderItem={({ item, index }) => {
              const active = index === activeTocIndex;
              const indent = 16 + Math.min(Math.max(0, item.depth), 6) * 16;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onSelectToc(item.href)}
                  style={({ pressed }) => [
                    s.tocRow,
                    { paddingLeft: indent, height: rowHeight },
                    active && { backgroundColor: p.surfaceHover },
                    index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.border },
                    pressed && { backgroundColor: p.surfaceHover },
                  ]}
                >
                  <Text
                    style={[
                      s.tocLabel,
                      item.depth > 0 && s.tocChildLabel,
                      { color: active ? p.accent : p.text, fontWeight: active ? '600' : '400' },
                    ]}
                    numberOfLines={2}
                  >
                    {item.label || `章节 ${index + 1}`}
                  </Text>
                  {active && <Text style={[s.reading, { color: p.accent }]}>正在读</Text>}
                </Pressable>
              );
              }}
            />
          ) : (
            <Text style={[s.empty, { color: p.textMuted }]}>暂无目录</Text>
          )
        ) : bookmarks.length > 0 ? (
          bookmarks.map((mark, index) => (
            <BookmarkRow
              key={mark.id}
              p={p}
              danger={danger}
              mark={mark}
              index={index}
              isOpen={activeSwipedId === mark.id}
              anyOpen={activeSwipedId !== null}
              reduced={reduced}
              onOpen={setSwipedId}
              onCloseSwipe={() => setSwipedId(null)}
              onJump={onJumpBookmark}
              onRemove={onRemoveBookmark}
            />
          ))
        ) : (
          <View style={s.emptyBox}>
            <Text style={[s.empty, { color: p.textMuted }]}>还没有书签</Text>
            <Text style={[s.emptySub, { color: p.textFaint }]}>点按右上角书签按钮收藏当前位置</Text>
          </View>
        )}
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  segmentWrap: {
    marginTop: 4,
    marginBottom: 12,
  },
  card: {
    borderRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  tocRow: {
    paddingRight: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reading: { fontSize: 12, fontWeight: '600' },
  tocLabel: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
  },
  tocChildLabel: {
    fontSize: 14,
  },
  bookmarkWrap: {
    position: 'relative',
    overflow: 'hidden',
  },
  deleteTray: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    width: DELETE_WIDTH,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  deleteBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteText: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  bookmarkForeground: {
    width: '100%',
  },
  bookmarkRow: {
    minHeight: 58,
    paddingVertical: 12,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  bookmarkBody: {
    flex: 1,
    gap: 3,
  },
  itemTitle: {
    fontSize: 15,
    lineHeight: 20,
  },
  itemMeta: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  emptyBox: {
    paddingVertical: 28,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 6,
  },
  empty: {
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 26,
    paddingHorizontal: 16,
  },
  emptySub: {
    fontSize: 12.5,
    textAlign: 'center',
    marginTop: -20,
  },
});
