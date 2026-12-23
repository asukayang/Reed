import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FlatList,
  ActionSheetIOS,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { COVER_REVEAL_MS, createShelfDownloads } from '../core/shelf-download';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LibrarySearch from './LibrarySearch.native';
import { chooseFileSelection, readerPlatform } from '../adapters/platform';
import { useReaderStore } from '../store/reader';
import { useDavStore } from '../store/dav';
import { cloudBadge } from '../core/webdav-types';
import type { LibraryBook } from '../core/types';
import { isAndroid, nativePalette, type NativePalette } from '../theme/native';
import { useAppTheme } from '../theme/appearance.native';
import { Glass, Icon, IconButton, Segment, useGlassPreferences } from './mobile-ui';
import { BookCover, ContinueReadingCard, dangerColor, formatLabel, readAt, shelfStatus } from './library/BookCover.native';
import { Fab } from './m3e/Fab';
import { layout } from '../theme/android';
import { ImportMenu } from './library/ImportMenu.native';
import { BookContextMenu } from './library/BookContextMenu.native';

const APPEARANCES = { system: '跟随系统', dark: '深色', light: '浅色' } as const;
const appearanceKeys = Object.keys(APPEARANCES) as (keyof typeof APPEARANCES)[];
const FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'ebook', label: '电子书' },
  { value: 'comic', label: '漫画' },
] as const;
type Filter = (typeof FILTERS)[number]['value'];

const PAGE_X = 18;
const GRID_GAP_X = 12;
const SCROLL_COLLAPSE_THRESHOLD = 24;

function makeStyles(p: NativePalette, dark: boolean, danger: string) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    chrome: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: 'transparent',
    },
    chromeScrolled: {
      borderBottomColor: p.border,
    },
    header: {
      paddingHorizontal: PAGE_X,
      minHeight: isAndroid ? 62 : 54,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    titleLarge: {
      fontSize: isAndroid ? 32 : 28,
      lineHeight: isAndroid ? 40 : 34,
      fontWeight: '700',
      color: p.text,
      letterSpacing: -0.3,
    },
    titleInline: {
      fontSize: 17,
      lineHeight: 22,
      fontWeight: '600',
      color: p.text,
    },
    capsule: { paddingHorizontal: 4, minHeight: 44 },
    filterWrap: {
      paddingHorizontal: PAGE_X,
      paddingTop: 2,
      paddingBottom: 10,
    },
    errorBanner: {
      marginHorizontal: PAGE_X,
      marginTop: 4,
      marginBottom: 8,
      minHeight: isAndroid ? 48 : 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderRadius: 16,
      borderCurve: 'continuous',
      backgroundColor: p.card,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: p.border,
      borderLeftWidth: 3,
      borderLeftColor: danger,
    },
    errorText: { flex: 1, color: p.text, fontSize: 13, lineHeight: 18 },
    list: { flex: 1, paddingHorizontal: PAGE_X },
    listContent: { flexGrow: 1, paddingTop: 4 },
    sectionLabel: {
      fontSize: 12,
      lineHeight: 16,
      letterSpacing: 0.4,
      fontWeight: '600',
      color: p.textMuted,
      marginTop: 14,
      marginBottom: 10,
      fontVariant: ['tabular-nums'],
    },
    recentSection: { marginBottom: 6 },
    item: { marginBottom: 20 },
    bookTitle: {
      fontSize: 12.5,
      lineHeight: 16.5,
      fontWeight: '600',
      color: p.text,
      marginTop: 8,
      marginBottom: 2,
    },
    bookStatus: {
      fontSize: 11.5,
      lineHeight: 15,
      color: p.textMuted,
      fontVariant: ['tabular-nums'],
    },
    bookStatusAccent: { color: p.accent, fontWeight: '500' },
    bookStatusDanger: { color: danger, fontWeight: '500' },
    centerState: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: PAGE_X,
      paddingTop: 32,
      gap: 8,
    },
    emptyIcon: { marginBottom: 10 },
    emptyTitle: {
      fontSize: 20,
      lineHeight: 26,
      fontWeight: '600',
      color: p.text,
      textAlign: 'center',
    },
    emptySubtitle: {
      fontSize: 13,
      lineHeight: 19,
      color: p.textMuted,
      textAlign: 'center',
    },
    emptyActions: {
      alignItems: 'center',
      gap: 6,
      marginTop: 14,
    },
    primaryPill: {
      backgroundColor: p.accent,
      borderRadius: 999,
      borderCurve: 'continuous',
      minHeight: isAndroid ? 48 : 44,
      paddingHorizontal: 24,
      justifyContent: 'center',
      alignItems: 'center',
      boxShadow: dark ? 'none' : '0 3px 10px rgba(184, 93, 59, 0.24)',
    },
    primaryPillText: {
      color: p.onAccent,
      fontSize: 14,
      fontWeight: '600',
    },
    secondaryAction: {
      minHeight: isAndroid ? 48 : 44,
      paddingHorizontal: 18,
      borderRadius: 999,
      borderCurve: 'continuous',
      justifyContent: 'center',
      alignItems: 'center',
    },
    secondaryActionText: {
      color: p.accent,
      fontSize: 14,
      fontWeight: '500',
    },
    disabled: { opacity: 0.45 },
  });
}

export interface LibraryScreenProps {
  active?: boolean;
  searching?: boolean;
  query?: string;
  bottomClearance?: number;
  androidWidth?: number;
  androidWindowWidth?: number;
  androidWide?: boolean;
  androidSearchHeader?: ReactNode;
  androidFullText?: boolean;
  onFullTextChange?: (full: boolean) => void;
  onOpenSearch?: () => void;
}

export default function LibraryScreen({
  active = true,
  searching = false,
  query = '',
  bottomClearance, androidWidth, androidWindowWidth, androidWide, androidSearchHeader, onOpenSearch,
  androidFullText, onFullTextChange,
}: LibraryScreenProps = {}) {
  const { books, settings, busy, error, ready } = useReaderStore();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { reduced } = useGlassPreferences();

  const listRef = useRef<FlatList<LibraryBook>>(null);
  const scrollYRef = useRef(0);
  const savedScrollYRef = useRef<number | null>(null);
  const pendingRestoreYRef = useRef<number | null>(null);
  const wasSearchingRef = useRef(searching);
  const menuSeqRef = useRef(0);

  const [filter, setFilter] = useState<Filter>('all');
  const [scrolled, setScrolled] = useState(false);
  const [headerHeight, setHeaderHeight] = useState(54);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [menuBookId, setMenuBookId] = useState<string | null>(null);
  const [cacheMenuId, setCacheMenuId] = useState<string | null>(null);

  const theme = useAppTheme();
  const appearance = settings.appAppearance ?? 'system';
  const dark = theme === 'dark';
  const danger = dangerColor(theme);
  const p = nativePalette(theme);
  const s = useMemo(() => makeStyles(p, dark, danger), [p, dark, danger]);

  const safeWidth = androidWidth ?? width - insets.left - insets.right;
  const windowWidth = androidWindowWidth ?? safeWidth;
  const {compactMax, mediumMax, gridColumns} = layout.windowSizeClasses;
  const columns = isAndroid
    ? windowWidth < compactMax ? gridColumns.compact : windowWidth < mediumMax ? gridColumns.medium : gridColumns.expanded
    : safeWidth < 480 ? 3 : safeWidth < 900 ? 5 : 6;
  const coverWidth = Math.max(isAndroid ? 42 : 72, Math.floor((safeWidth - PAGE_X * 2 - (columns - 1) * GRID_GAP_X) / columns));
  // 留白默认遵循 safeAreaBottom + 浮栏高度(58) + 底边距(12) + 余量(16)，优先采用父级传入的实测值。
  const clearance = bottomClearance ?? (insets.bottom + 86);

  const trimmedQuery = androidFullText ? '' : query.trim();
  const needle = trimmedQuery.toLocaleLowerCase();
  const hideContinue = searching || trimmedQuery.length > 0;

  const scope = androidSearchHeader ? 'all' : filter;
  const filtered = useMemo(() => (
    books.filter(book =>
      (scope === 'all' || book.mediaType === scope)
      && `${book.title} ${book.author ?? ''}`.toLocaleLowerCase().includes(needle),
    )
  ), [books, scope, needle]);

  const recent = useMemo(() => (
    books
      .filter(book => book.progress && readAt(book))
      .sort((a, b) => readAt(b).localeCompare(readAt(a)))
      .slice(0, 1)
  ), [books]);

  const activeMenuBook = useMemo(
    () => (menuBookId ? books.find(b => b.id === menuBookId) ?? null : null),
    [books, menuBookId],
  );

  // 搜索态切换：进入搜索时保存当前书架滚动并收起续读回顶；退出搜索后恢复原滚动位置与筛选。
  useEffect(() => {
    const prev = wasSearchingRef.current;
    wasSearchingRef.current = searching;
    if (searching === prev) return;

    if (searching) {
      pendingRestoreYRef.current = null;
      savedScrollYRef.current = scrollYRef.current;
      scrollYRef.current = 0;
      const frame = requestAnimationFrame(() => {
        setImportMenuOpen(false);
        setMenuBookId(null);
        setCacheMenuId(null);
        setScrolled(false);
        listRef.current?.scrollToOffset({ offset: 0, animated: false });
      });
      return () => cancelAnimationFrame(frame);
    }

    const restoreY = savedScrollYRef.current ?? 0;
    savedScrollYRef.current = null;
    pendingRestoreYRef.current = restoreY;
    scrollYRef.current = restoreY;

    const frame = requestAnimationFrame(() => {
      setScrolled(restoreY > SCROLL_COLLAPSE_THRESHOLD);
      if (pendingRestoreYRef.current === null) return;
      listRef.current?.scrollToOffset({ offset: restoreY, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [searching]);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = Math.max(0, event.nativeEvent.contentOffset.y);
    scrollYRef.current = y;
    const nextScrolled = y > SCROLL_COLLAPSE_THRESHOLD;
    setScrolled(prev => (prev === nextScrolled ? prev : nextScrolled));
  }, []);

  const handleContentSizeChange = useCallback((_w: number, contentHeight: number) => {
    const target = pendingRestoreYRef.current;
    if (target === null || contentHeight <= 0) return;
    listRef.current?.scrollToOffset({ offset: target, animated: false });
    if (target === 0 || contentHeight >= target) {
      pendingRestoreYRef.current = null;
    }
  }, []);

  const handleScrollBeginDrag = useCallback(() => {
    pendingRestoreYRef.current = null;
  }, []);

  const downloads = useMemo(() => createShelfDownloads(
    id => readerPlatform.ensureBook(id),
    () => useReaderStore.getState().refresh(),
    book => router.push({
      pathname: book.mediaType === 'comic' ? '/reader/comic/[id]' : '/reader/ebook/[id]',
      params: { id: book.id },
    }),
    error => useReaderStore.setState({ error: String(error) }),
    reduced ? undefined : () => new Promise<void>(resolve => {
      requestAnimationFrame(() => setTimeout(resolve, COVER_REVEAL_MS));
    }),
  ), [reduced]);
  useFocusEffect(useCallback(() => downloads.leave, [downloads]));
  useEffect(() => { if (!active) downloads.leave(); }, [active, downloads]);
  const openBook = useCallback((book: LibraryBook) => {
    void downloads.select(book, true);
  }, [downloads]);

  const importBooks = useCallback(async (directory = false) => {
    setImportMenuOpen(false);
    try {
      // 选择器已复制成功的路径与逐项失败一起交给 store：失败项显示，不静默丢弃。
      const selection = await chooseFileSelection(directory);
      await useReaderStore.getState().importPaths(selection.paths, selection.errors);
    } catch (e) {
      useReaderStore.setState({ error: String(e) });
    }
  }, []);

  const run = useCallback(async (work: () => Promise<unknown>) => {
    try {
      await work();
      await useReaderStore.getState().refresh();
    } catch (e) {
      useReaderStore.setState({ error: String(e) });
    }
  }, []);

  const showMenu = useCallback((book: LibraryBook) => {
    setImportMenuOpen(false);
    const seq = ++menuSeqRef.current;
    setCacheMenuId(null);
    setMenuBookId(book.id);
    if (!book.id.startsWith('cloud:')) {
      void readerPlatform.getBookCache(book.id)
        .then(cache => {
          if (menuSeqRef.current === seq && cache.cached && cache.hasRemote) {
            setCacheMenuId(book.id);
          }
        })
        .catch(() => {});
    }
  }, []);

  const closeMenu = useCallback(() => {
    menuSeqRef.current += 1;
    setMenuBookId(null);
    setCacheMenuId(null);
  }, []);

  const retryTransfer = useCallback((book: LibraryBook) => {
    if (!book.cloud?.localAvailable) {
      void downloads.select(book, false);
      return;
    }
    void run(() => useDavStore.getState().syncLibrary());
  }, [downloads, run]);

  const openAppearance = useCallback(() => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({
        title: `应用外观：${APPEARANCES[appearance]}`,
        userInterfaceStyle: dark ? 'dark' : 'light',
        options: [...Object.values(APPEARANCES), '取消'], cancelButtonIndex: appearanceKeys.length,
      }, index => {
        if (appearanceKeys[index]) useReaderStore.getState().updateSettings({ appAppearance: appearanceKeys[index] });
      });
      return;
    }
    setAppearanceOpen(true);
  }, [appearance, dark]);
  const isSearchNoMatch = hideContinue && filtered.length === 0 && (books.length > 0 || trimmedQuery.length > 0);
  const showInitialEmpty = books.length === 0 && !isSearchNoMatch;

  const listHeader = useMemo(() => {
    if (isSearchNoMatch || books.length === 0) return null;
    if (hideContinue) {
      return (
        <Text style={s.sectionLabel}>
          {trimmedQuery.length > 0 ? `搜索结果（${filtered.length}）` : `藏书（${filtered.length}）`}
        </Text>
      );
    }
    return (
      <View>
        {recent.length > 0 ? (
          <View style={s.recentSection}>
            <Text style={s.sectionLabel}>继续阅读</Text>
            {recent.map(book => (
              <ContinueReadingCard
                key={book.contentHash || book.id}
                book={book}
                p={p}
                theme={theme}
                onPress={() => openBook(book)}
                onLongPress={() => showMenu(book)}
              />
            ))}
          </View>
        ) : null}
        <Text style={s.sectionLabel}>藏书（{filtered.length}）</Text>
      </View>
    );
  }, [
    isSearchNoMatch,
    books.length,
    hideContinue,
    trimmedQuery.length,
    filtered.length,
    recent,
    p,
    theme,
    s,
    openBook,
    showMenu,
  ]);

  const listEmpty = useMemo(() => {
    if (isSearchNoMatch) {
      return (
        <View style={[s.centerState, { paddingBottom: clearance }]}>
          <View style={s.emptyIcon}>
            <Icon name="magnifyingglass" color={p.accent} size={36} />
          </View>
          <Text style={s.emptyTitle}>没有找到相关书籍</Text>
          <Text style={s.emptySubtitle}>试试其他书名或作者。</Text>
        </View>
      );
    }
    if (books.length > 0) {
      return (
        <View style={[s.centerState, { paddingBottom: clearance }]}>
          <Text style={s.emptySubtitle}>当前分类暂无书籍</Text>
        </View>
      );
    }
    return null;
  }, [isSearchNoMatch, books.length, clearance, p.accent, s]);

  return (
    <View style={[s.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[s.chrome, scrolled && s.chromeScrolled]}>
        <View
          style={s.header}
          onLayout={event => {
            const h = Math.round(event.nativeEvent.layout.height);
            if (h > 0 && h !== headerHeight) setHeaderHeight(h);
          }}
        >
          {androidSearchHeader ?? <>
          <Text accessibilityRole="header" style={scrolled ? s.titleInline : s.titleLarge}>
            书架
          </Text>
          <Glass p={p} style={[s.capsule, isAndroid && { backgroundColor: 'transparent', gap: 4, paddingHorizontal: 0 }]}>
            <IconButton
              p={p}
              name="circle.lefthalf.filled"
              label={`应用外观：${APPEARANCES[appearance]}`}
              disabled={!ready}
              onPress={openAppearance}
            />
            {isAndroid && onOpenSearch ? <IconButton p={p} name="magnifyingglass" label="搜索书架" onPress={onOpenSearch} /> : <IconButton
              p={p}
              name="plus"
              label={busy ? '正在导入书籍' : '导入书籍'}
              active={importMenuOpen}
              disabled={busy}
              onPress={() => setImportMenuOpen(open => !open)}
            />}
          </Glass>
          </>}
        </View>
        <View style={s.filterWrap}>
          {androidSearchHeader ? <Segment p={p} value={androidFullText ? 'body' : 'title'}
            items={[{value:'title',label:'书名 / 作者'},{value:'body',label:'全文搜索'}]}
            onChange={v => onFullTextChange?.(v === 'body')} /> : <Segment
            p={p}
            items={FILTERS}
            value={filter}
            onChange={next => {
              if (next === 'all' || next === 'ebook' || next === 'comic') setFilter(next);
            }}
          />}
        </View>
      </View>

      {error ? (
        <Pressable
          style={s.errorBanner}
          accessibilityRole="alert"
          accessibilityHint="轻点关闭错误提示"
          onPress={() => useReaderStore.getState().dismissError()}
        >
          <Text style={s.errorText}>{error}</Text>
          <Icon name="xmark" color={p.textMuted} size={15} />
        </Pressable>
      ) : null}

      {androidFullText ? <LibrarySearch p={p} query={query} clearance={clearance} /> : showInitialEmpty ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[s.centerState, { flexGrow: 1, paddingBottom: clearance }]}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          bounces={false}
        >
          <View style={s.emptyIcon}>
            <Icon name="book" color={p.accent} size={38} />
          </View>
          <Text style={s.emptyTitle}>{ready ? '书架还是空的' : '正在打开书库…'}</Text>
          {ready ? (
            <>
              <Text style={s.emptySubtitle}>从本机选择书籍或图片文件夹。</Text>
              <View style={s.emptyActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="导入本地文件"
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  onPress={() => void importBooks(false)}
                  style={({ pressed }) => [
                    s.primaryPill,
                    busy && s.disabled,
                    pressed && !busy && { opacity: 0.85 },
                  ]}
                >
                  <Text style={s.primaryPillText}>{busy ? '导入中…' : '导入本地文件'}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="导入图片文件夹"
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  onPress={() => void importBooks(true)}
                  style={({ pressed }) => [
                    s.secondaryAction,
                    busy && s.disabled,
                    pressed && !busy && { opacity: 0.7 },
                  ]}
                >
                  <Text style={s.secondaryActionText}>导入图片文件夹</Text>
                </Pressable>
              </View>
            </>
          ) : null}
        </ScrollView>
      ) : (
        <FlatList
          ref={listRef}
          style={s.list}
          contentContainerStyle={[s.listContent, { paddingBottom: clearance }]}
          scrollIndicatorInsets={{ bottom: clearance }}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          data={filtered}
          keyExtractor={book => book.contentHash || book.id}
          // 列数变化（旋转）时用新 key 重建网格；切换主题与搜索不重建以保持滚动位置。
          numColumns={columns}
          key={`grid-${columns}`}
          columnWrapperStyle={columns > 1 ? { gap: GRID_GAP_X } : undefined}
          onScroll={handleScroll}
          onScrollBeginDrag={handleScrollBeginDrag}
          onContentSizeChange={handleContentSizeChange}
          scrollEventThrottle={16}
          ListHeaderComponent={listHeader ?? undefined}
          ListEmptyComponent={listEmpty ?? undefined}
          renderItem={({ item: book }) => {
            const badge = cloudBadge(book.cloud);
            const status = shelfStatus(badge);
            const readPct = book.progress ? Math.round(book.progress.percentage * 100) : null;
            return (
              <View style={[s.item, { width: coverWidth }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${book.title}${book.author ? `，${book.author}` : ''}，${formatLabel(book)}，${status.label}${readPct !== null ? `，已读 ${readPct}%` : ''}`}
                  accessibilityHint="轻点阅读，长按打开操作菜单"
                  onPress={() => openBook(book)}
                  onLongPress={() => showMenu(book)}
                  style={({ pressed }) => [
                    pressed && !reduced ? { transform: [{ scale: 0.97 }] } : null,
                    pressed && reduced ? { opacity: 0.8 } : null,
                  ]}
                >
                  <BookCover book={book} p={p} theme={theme} />
                  <Text style={s.bookTitle} numberOfLines={2}>{book.title}</Text>
                  <Text
                    style={[
                      s.bookStatus,
                      status.tone === 'accent' && s.bookStatusAccent,
                      status.tone === 'danger' && s.bookStatusDanger,
                    ]}
                    numberOfLines={1}
                  >
                    {status.label}
                  </Text>
                </Pressable>
              </View>
            );
          }}
        />
      )}

      {isAndroid && active && !searching && <Fab p={p} icon="plus" label="导入书籍" disabled={busy} expanded={false} onPress={() => setImportMenuOpen(true)}
        style={[{position: 'absolute', right: Math.max(16, insets.right + 12)}, androidWide ? {top: insets.top + 4, right: insets.right + 16, marginRight: 108} : {bottom: 16}]} />}
      {isAndroid && appearanceOpen && <Modal transparent statusBarTranslucent navigationBarTranslucent onRequestClose={() => setAppearanceOpen(false)}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={() => setAppearanceOpen(false)} />
        <View style={{position: 'absolute', top: insets.top + headerHeight + 2, right: insets.right + PAGE_X,
          backgroundColor: p.surface, borderRadius: 16, elevation: 6, paddingVertical: 8, minWidth: 180}}>
          {appearanceKeys.map(key => <Pressable key={key} accessibilityRole="radio" accessibilityState={{checked: appearance === key}}
            onPress={() => { setAppearanceOpen(false); useReaderStore.getState().updateSettings({appAppearance: key}); }}
            style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 16,
              backgroundColor: pressed ? p.surfaceHover : 'transparent'})}>
            <Text style={{flex: 1, fontSize: 16, color: p.text}}>{APPEARANCES[key]}</Text>
            {appearance === key && <Icon name="checkmark" color={p.accent} />}
          </Pressable>)}
        </View>
      </Modal>}
      <ImportMenu
        visible={importMenuOpen}
        top={insets.top + headerHeight + 2}
        bottom={isAndroid && !androidWide ? insets.bottom + 78 : undefined}
        right={PAGE_X}
        p={p}
        busy={busy}
        onClose={() => setImportMenuOpen(false)}
        onImportFiles={() => void importBooks(false)}
        onImportFolder={() => void importBooks(true)}
      />

      <BookContextMenu
        book={activeMenuBook}
        p={p}
        theme={theme}
        canClearCache={activeMenuBook !== null && cacheMenuId === activeMenuBook.id}
        onClose={closeMenu}
        onOpen={openBook}
        onSyncLocal={book => void downloads.select(book, false)}
        onRetryTransfer={retryTransfer}
        onClearCache={book => void run(() => useDavStore.getState().clearCache(book.id))}
        onRemoveLocal={book => void run(() => readerPlatform.removeBook(book.id))}
        onRemoveSynced={book => void run(() => useDavStore.getState().removeLibraryBook(book.id))}
      />
    </View>
  );
}
