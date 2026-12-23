import { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Bookmark, Locator } from '../../core/types';
import type { NativePalette } from '../../theme/native';
import { Icon, Sheet } from '../mobile-ui';

type ComicBookmark = Bookmark & { locator: Extract<Locator, { kind: 'comic' }> };

const PILL_BG = 'rgba(255, 255, 255, 0.08)';
const ROW_PRESSED = 'rgba(255, 255, 255, 0.06)';

export interface ComicBookmarksSheetProps {
  p: NativePalette;
  bookmarks: Bookmark[];
  thumbUrl: (pageIndex: number) => string | null;
  onSelect: (pageIndex: number, withinPage: number) => void;
  onClose: () => void;
}

/** 漫画书签列表抽屉：展示缩略图与页码，点按直接跳转。 */
export function ComicBookmarksSheet({ p, bookmarks, thumbUrl, onSelect, onClose }: ComicBookmarksSheetProps) {
  const items = bookmarks.filter((mark): mark is ComicBookmark => mark.locator.kind === 'comic');

  return (
    <Sheet p={p} comic title="漫画书签" fraction={0.52} onClose={onClose}>
      {items.length ? (
        <View style={[s.card, { backgroundColor: p.surface, borderColor: p.border }]}>
          {items.map((mark, index) => {
            const { pageIndex, withinPage } = mark.locator;
            const label = mark.excerpt || mark.note || `第 ${pageIndex + 1} 页`;
            const hasCustomLabel = !!(mark.excerpt || mark.note);
            const uri = thumbUrl(pageIndex);
            return (
              <Pressable
                key={mark.id}
                accessibilityRole="button"
                accessibilityLabel={hasCustomLabel ? `${label}，第 ${pageIndex + 1} 页` : label}
                onPress={() => onSelect(pageIndex, withinPage)}
                style={({ pressed }) => [
                  s.markRow,
                  index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.border },
                  pressed && { backgroundColor: ROW_PRESSED },
                ]}
              >
                <View style={[s.thumbWrap, { backgroundColor: p.surfaceHover }]}>
                  {uri ? <Image source={{ uri }} style={s.thumb} resizeMode="cover" accessible={false} /> : null}
                </View>
                <View style={s.markBody}>
                  <Text style={[s.markTitle, { color: p.text }]} numberOfLines={2}>{label}</Text>
                  {hasCustomLabel ? (
                    <Text style={[s.markMeta, { color: p.textMuted }]}>第 {pageIndex + 1} 页</Text>
                  ) : null}
                </View>
                <Icon name="chevron.right" color={p.textMuted} size={15} />
              </Pressable>
            );
          })}
        </View>
      ) : (
        <View style={[s.emptyCard, { backgroundColor: p.surface, borderColor: p.border }]}>
          <Text style={[s.emptyText, { color: p.textMuted }]}>还没有书签</Text>
        </View>
      )}
    </Sheet>
  );
}

export interface ComicJumpSheetProps {
  p: NativePalette;
  currentPage: number;
  count: number;
  onCommit: (pageIndex: number) => void;
  onClose: () => void;
}

/** 漫画页码跳转抽屉：随数字键盘抬起，仅确认后跳转。 */
export function ComicJumpSheet({ p, currentPage, count, onCommit, onClose }: ComicJumpSheetProps) {
  const [value, setValue] = useState(() => String(currentPage + 1));
  const parsed = Number(value);
  const valid = value.length > 0 && Number.isInteger(parsed) && parsed >= 1 && parsed <= count;

  const commit = () => {
    if (!valid) return;
    onCommit(parsed - 1);
  };

  return (
    <Sheet p={p} comic title="跳转到指定页" fraction={0.34} onClose={onClose}>
      <View style={[s.inputCard, { backgroundColor: p.surface, borderColor: p.border }]}>
        <Text style={[s.inputLabel, { color: p.text }]}>页码</Text>
        <View style={s.inputGroup}>
          <TextInput
            style={[s.pageInput, { color: p.accent }]}
            accessibilityLabel="漫画页码"
            value={value}
            onChangeText={text => setValue(text.replace(/[^0-9]/g, ''))}
            keyboardType="number-pad"
            returnKeyType="go"
            autoFocus
            selectTextOnFocus
            placeholder={String(currentPage + 1)}
            placeholderTextColor={p.textFaint}
            selectionColor={p.accent}
            onSubmitEditing={commit}
          />
          <Text style={[s.totalText, { color: p.textMuted }]}>/ {count}</Text>
        </View>
      </View>

      <View style={s.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消"
          onPress={onClose}
          style={({ pressed }) => [s.cancelBtn, pressed && s.pressed]}
        >
          <Text style={[s.cancelText, { color: p.accent }]}>取消</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`跳转到第 ${value || '1'} 页`}
          accessibilityState={{ disabled: !valid }}
          disabled={!valid}
          onPress={commit}
          style={({ pressed }) => [
            s.confirmBtn,
            { backgroundColor: p.accent },
            !valid && s.disabled,
            pressed && s.pressed,
          ]}
        >
          <Text style={[s.confirmText, { color: p.onAccent }]}>跳转</Text>
        </Pressable>
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  card: { marginTop: 6, borderRadius: 20, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  markRow: { minHeight: 76, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  thumbWrap: { width: 52, height: 64, borderRadius: 8, borderCurve: 'continuous', overflow: 'hidden' },
  thumb: { width: '100%', height: '100%' },
  markBody: { flex: 1, minWidth: 0, gap: 3 },
  markTitle: { fontSize: 15, fontWeight: '500', fontVariant: ['tabular-nums'] },
  markMeta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  emptyCard: { marginTop: 6, borderRadius: 20, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, paddingVertical: 28, alignItems: 'center' },
  emptyText: { fontSize: 14 },
  inputCard: {
    marginTop: 6,
    minHeight: 58,
    borderRadius: 20,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  inputLabel: { fontSize: 15, fontWeight: '500' },
  inputGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pageInput: {
    minWidth: 72,
    height: 44,
    textAlign: 'right',
    fontSize: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    paddingVertical: 0,
  },
  totalText: { fontSize: 14, fontVariant: ['tabular-nums'] },
  actions: { marginTop: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cancelBtn: {
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 999,
    borderCurve: 'continuous',
    backgroundColor: PILL_BG,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: { fontSize: 14, fontWeight: '600' },
  confirmBtn: {
    minHeight: 44,
    paddingHorizontal: 24,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmText: { fontSize: 14, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.72 },
});
