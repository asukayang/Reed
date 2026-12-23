import { useEffect, useMemo, useState } from 'react';
import { Animated, AppState, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { ensureReaderResources } from '../../adapters/platform.native';
import { useGlassPreferences } from '../mobile-ui';
import { COVER_REVEAL_MS, needsDownload } from '../../core/shelf-download';
import { useReaderStore } from '../../store/reader';
import { cloudBadge, type CloudBadge } from '../../core/webdav-types';
import type { LibraryBook, ReaderTheme } from '../../core/types';
import type { NativePalette } from '../../theme/native';

export const formatLabel = (book: LibraryBook) =>
  book.format === 'folder' ? '图片夹' : book.format.toUpperCase();

export const readAt = (book: LibraryBook) =>
  book.lastReadAt ?? book.progress?.updatedAt ?? '';

export function dangerColor(theme: ReaderTheme): string {
  switch (theme) {
    case 'dark': return '#FF9586';
    case 'sepia': return '#A63426';
    case 'sage': return '#A83228';
    case 'paper': return '#AF3B2D';
  }
}

export type StatusTone = 'muted' | 'accent' | 'danger';

export interface ShelfStatus {
  label: string;
  tone: StatusTone;
}

const pctSuffix = (value: number | null) =>
  value === null ? '' : ` ${Math.round(value * 100)}%`;

/** 书架状态文案（对应图版 07 / 14 / 15）：传输百分比写在书名下，封面细线只表示阅读位置。 */
export function shelfStatus(badge: CloudBadge): ShelfStatus {
  switch (badge.kind) {
    case 'local': return { label: '本机可读', tone: 'muted' };
    case 'cloud': return { label: '仅云端', tone: 'muted' };
    case 'ready': return { label: '已同步', tone: 'muted' };
    case 'uploadPending': return { label: '待同步', tone: 'muted' };
    case 'uploading': return { label: `上传中${pctSuffix(badge.progress)}`, tone: 'accent' };
    case 'downloading': return { label: `下载中${pctSuffix(badge.progress)}`, tone: 'accent' };
    case 'error': return { label: badge.direction === 'upload' ? '上传失败' : '下载失败', tone: 'danger' };
  }
}

function makeStyles(p: NativePalette, dark: boolean, danger: string) {
  return StyleSheet.create({
    coverShell: {
      aspectRatio: 2 / 3,
      borderRadius: 8,
      borderCurve: 'continuous',
      boxShadow: dark ? '0 4px 10px rgba(0, 0, 0, 0.34)' : '0 4px 9px rgba(21, 18, 11, 0.14)',
    },
    coverClip: {
      flex: 1,
      borderRadius: 8,
      borderCurve: 'continuous',
      backgroundColor: p.surface,
      overflow: 'hidden',
    },
    coverImage: { width: '100%', height: '100%' },
    coverShade: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      backgroundColor: '#141416',
    },
    formatTag: {
      position: 'absolute',
      top: 6,
      left: 6,
      backgroundColor: 'rgba(22, 22, 19, 0.72)',
      borderRadius: 5,
      borderCurve: 'continuous',
      paddingHorizontal: 6,
      minHeight: 18,
      justifyContent: 'center',
    },
    formatText: { color: '#FAF9F6', fontSize: 9.5, fontWeight: '600', letterSpacing: 0.2 },
    progressTrack: {
      position: 'absolute',
      left: 8,
      right: 8,
      bottom: 8,
      height: 4,
      borderRadius: 999,
      backgroundColor: 'rgba(255, 255, 255, 0.62)',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(0, 0, 0, 0.16)',
      overflow: 'hidden',
    },
    progressFill: { height: '100%', borderRadius: 999, backgroundColor: p.accent },
    generated: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
      paddingVertical: 14,
      backgroundColor: p.generatedCover,
    },
    generatedTitle: {
      fontFamily: 'serif',
      fontSize: 15,
      lineHeight: 22,
      fontWeight: '500',
      color: p.generatedInk,
      textAlign: 'center',
    },
    generatedSub: {
      fontFamily: 'serif',
      fontSize: 10.5,
      opacity: 0.68,
      color: p.generatedInk,
      marginTop: 10,
      textAlign: 'center',
    },
    recentCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      padding: 14,
      backgroundColor: p.card,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: p.border,
      borderRadius: 22,
      borderCurve: 'continuous',
      boxShadow: dark ? 'none' : '0 3px 12px rgba(41, 31, 16, 0.06)',
    },
    recentCardPressed: { backgroundColor: p.surfaceHover },
    recentThumbWrap: { width: 66 },
    recentInfo: { flex: 1, minWidth: 0, justifyContent: 'center', gap: 5 },
    recentMeta: {
      fontSize: 12,
      lineHeight: 16,
      color: p.textMuted,
      fontVariant: ['tabular-nums'],
    },
    recentTitle: { fontSize: 16, lineHeight: 21, fontWeight: '600', color: p.text },
    recentTrack: {
      height: 5,
      borderRadius: 999,
      backgroundColor: p.surface,
      overflow: 'hidden',
      marginVertical: 4,
    },
    recentFill: { height: '100%', borderRadius: 999, backgroundColor: p.accent },
    recentHint: { fontSize: 12, lineHeight: 16, color: p.textMuted },
    accentText: { color: p.accent, fontWeight: '500' },
    dangerText: { color: danger, fontWeight: '500' },
  });
}

export interface BookCoverProps {
  book: LibraryBook;
  p: NativePalette;
  theme: ReaderTheme;
  showFormat?: boolean;
  showProgress?: boolean;
  radius?: number;
  elevated?: boolean;
}

function CoverImage({ uri, style }: { uri: string; style: ReturnType<typeof makeStyles>['coverImage'] }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed) return;
    const retry = () => { setAttempt(0); setFailed(false); };
    const unsubscribe = useReaderStore.subscribe((state, previous) => {
      if (previous.busy && !state.busy) retry();
    });
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') retry(); });
    let cancelled = false;
    const timer = attempt < 3 && !useReaderStore.getState().busy ? setTimeout(() => {
      void ensureReaderResources().catch(() => {}).then(() => {
        if (!cancelled) { setAttempt(attempt + 1); setFailed(false); }
      });
    }, 300 * 3 ** attempt) : undefined;
    return () => { cancelled = true; clearTimeout(timer); subscription.remove(); unsubscribe(); };
  }, [failed, attempt]);
  if (failed) return null;
  return <Image key={attempt} source={{ uri }} style={[style, StyleSheet.absoluteFill]}
    onError={() => setFailed(true)} resizeMode="cover" />;
}

export function BookCover({
  book,
  p,
  theme,
  showFormat = true,
  showProgress = true,
  radius = 8,
  elevated = false,
}: BookCoverProps) {
  const dark = theme === 'dark';
  const danger = dangerColor(theme);
  const s = useMemo(() => makeStyles(p, dark, danger), [p, dark, danger]);
  const { reduced } = useGlassPreferences();
  const badge = cloudBadge(book.cloud);
  const remote = needsDownload(book);
  const fraction = badge.kind === 'downloading' || badge.kind === 'uploading' ? badge.progress ?? 0 : remote ? 0 : 1;
  const [level] = useState(() => new Animated.Value(fraction));
  useEffect(() => {
    if (reduced || !fraction) { level.setValue(fraction); return; }
    const animation = Animated.timing(level, { toValue: fraction, duration: COVER_REVEAL_MS, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [level, fraction, reduced]);
  const shadeHeight = level.interpolate({ inputRange: [0, 1], outputRange: ['100%', '0%'] });
  const readPct = book.progress ? Math.max(0, Math.min(1, book.progress.percentage)) : 0;

  return (
    <View
      style={[
        s.coverShell,
        { borderRadius: radius },
        elevated && { boxShadow: dark ? '0 14px 32px rgba(0, 0, 0, 0.58)' : '0 12px 28px rgba(15, 12, 8, 0.34)' },
      ]}
    >
      <View style={[s.coverClip, { borderRadius: radius }]}>
        <View style={s.generated} accessibilityElementsHidden={!!book.coverPath}>
          <Text style={s.generatedTitle} numberOfLines={3}>{book.title}</Text>
          <Text style={s.generatedSub} numberOfLines={1}>{book.author ?? formatLabel(book)}</Text>
        </View>
        {book.coverPath ? <CoverImage key={book.coverPath} uri={book.coverPath} style={s.coverImage} /> : null}

        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no"
          style={[s.coverShade, { opacity: 0.52, height: shadeHeight }]}
        />

        {showFormat ? (
          <View pointerEvents="none" style={s.formatTag}>
            <Text style={s.formatText}>{formatLabel(book)}</Text>
          </View>
        ) : null}

        {showProgress && readPct > 0 ? (
          <View pointerEvents="none" style={s.progressTrack}>
            <View style={[s.progressFill, { width: `${readPct * 100}%` }]} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

export interface ContinueReadingCardProps {
  book: LibraryBook;
  p: NativePalette;
  theme: ReaderTheme;
  onPress: () => void;
  onLongPress: () => void;
}

export function ContinueReadingCard({ book, p, theme, onPress, onLongPress }: ContinueReadingCardProps) {
  const dark = theme === 'dark';
  const danger = dangerColor(theme);
  const s = useMemo(() => makeStyles(p, dark, danger), [p, dark, danger]);
  const badge = cloudBadge(book.cloud);
  const status = shelfStatus(badge);
  const pct = Math.round(Math.max(0, Math.min(1, book.progress?.percentage ?? 0)) * 100);
  const comicPage = book.progress?.locator.kind === 'comic'
    ? `第 ${book.progress.locator.pageIndex + 1} 页 · `
    : '';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`继续阅读 ${book.title}，${formatLabel(book)}，${status.label}，${comicPage}已读 ${pct}%`}
      accessibilityHint="轻点继续阅读，长按打开操作菜单"
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [s.recentCard, pressed && s.recentCardPressed]}
    >
      <View style={s.recentThumbWrap}>
        <BookCover book={book} p={p} theme={theme} showFormat={false} showProgress={false} radius={8} />
      </View>
      <View style={s.recentInfo}>
        <Text style={s.recentMeta} numberOfLines={1}>
          <Text style={s.accentText}>{formatLabel(book)}</Text>
          {' · '}
          <Text style={status.tone === 'danger' ? s.dangerText : status.tone === 'accent' ? s.accentText : undefined}>
            {status.label}
          </Text>
          {` · ${comicPage}已读 ${pct}%`}
        </Text>
        <Text style={s.recentTitle} numberOfLines={1}>{book.title}</Text>
        <View style={s.recentTrack}>
          <View style={[s.recentFill, { width: `${pct}%` }]} />
        </View>
        <Text style={s.recentHint}>继续阅读</Text>
      </View>
    </Pressable>
  );
}
