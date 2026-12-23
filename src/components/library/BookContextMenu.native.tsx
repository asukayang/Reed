import { useEffect, useMemo, useState } from 'react';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { cloudBadge, formatBytes } from '../../core/webdav-types';
import type { LibraryBook, ReaderTheme } from '../../core/types';
import { isAndroid, type NativePalette } from '../../theme/native';
import { Glass, Icon, useGlassPreferences } from '../mobile-ui';
import { BookCover, dangerColor } from './BookCover.native';

function makeStyles(p: NativePalette, dark: boolean, danger: string, solid: boolean) {
  return StyleSheet.create({
    backdrop: {
      backgroundColor: dark
        ? (solid ? 'rgba(0, 0, 0, 0.72)' : 'rgba(0, 0, 0, 0.56)')
        : (solid ? 'rgba(11, 10, 9, 0.56)' : 'rgba(11, 10, 9, 0.42)'),
    },
    stage: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 20,
      gap: 20,
    },
    stageLandscape: {
      flexDirection: 'row',
      gap: 24,
    },
    menuGlass: {
      flexDirection: 'column',
      alignItems: 'stretch',
      justifyContent: 'flex-start',
      borderRadius: 24,
      paddingVertical: 6,
      paddingHorizontal: 8,
    },
    menuScroll: { width: '100%' },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      minHeight: 44,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    headerTitle: { flex: 1, minWidth: 0, fontSize: 15, fontWeight: '600', color: p.text },
    headerBadge: { fontSize: 12, color: p.textMuted },
    errorRow: {
      paddingHorizontal: 10,
      paddingVertical: 10,
      minHeight: 42,
      justifyContent: 'center',
    },
    errorText: { fontSize: 13.5, lineHeight: 19, color: danger, fontWeight: '500' },
    actionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 48,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 16,
      borderCurve: 'continuous',
    },
    actionPressed: { backgroundColor: p.accentSoft },
    actionText: { flex: 1, minWidth: 0, fontSize: 15, fontWeight: '500', color: p.text },
    actionAccent: { color: p.accent, fontWeight: '600' },
    actionDanger: { color: danger },
    actionMeta: { fontSize: 12.5, color: p.textMuted, fontVariant: ['tabular-nums'] },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: p.border,
      marginHorizontal: 10,
    },
    destructiveSectionDivider: {
      height: 1,
      backgroundColor: dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(31, 30, 28, 0.12)',
      marginHorizontal: 6,
      marginVertical: 6,
    },
  });
}

export interface BookContextMenuProps {
  book: LibraryBook | null;
  p: NativePalette;
  theme: ReaderTheme;
  canClearCache: boolean;
  onClose: () => void;
  onOpen: (book: LibraryBook) => void;
  onSyncLocal: (book: LibraryBook) => void;
  onRetryTransfer: (book: LibraryBook) => void;
  onClearCache: (book: LibraryBook) => void;
  onRemoveLocal: (book: LibraryBook) => void;
  onRemoveSynced: (book: LibraryBook) => void;
}

export function BookContextMenu({
  book,
  p,
  theme,
  canClearCache,
  onClose,
  onOpen,
  onSyncLocal,
  onRetryTransfer,
  onClearCache,
  onRemoveLocal,
  onRemoveSynced,
}: BookContextMenuProps) {
  const { solid, reduced } = useGlassPreferences();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const dark = theme === 'dark';
  const danger = dangerColor(theme);
  const s = useMemo(() => makeStyles(p, dark, danger, solid), [p, dark, danger, solid]);
  const [progress] = useState(() => new Animated.Value(0));
  const menuId = book?.id;

  useEffect(() => {
    if (!menuId) {
      progress.setValue(0);
      return;
    }
    if (reduced) {
      Animated.timing(progress, { toValue: 1, duration: 120, useNativeDriver: true }).start();
    } else {
      progress.setValue(0);
      Animated.spring(progress, { toValue: 1, damping: 22, stiffness: 280, useNativeDriver: true }).start();
    }
  }, [menuId, reduced, progress]);

  if (!book) return null;

  const cloud = book.cloud;
  const badge = cloudBadge(cloud);
  const isError = badge.kind === 'error';
  const localAvailable = cloud ? cloud.localAvailable : true;
  const showRead = !isError || localAvailable;
  const showRemoveSynced = Boolean(cloud?.remoteAvailable && cloud.indexed);
  const cacheSizeLabel = book.byteSize > 0 ? formatBytes(book.byteSize) : null;

  const usableHeight = Math.max(240, height - insets.top - insets.bottom - 32);
  const landscape = width > height && height < 560;
  const coverWidth = landscape
    ? Math.max(88, Math.min(120, Math.floor((usableHeight - 12) * (2 / 3))))
    : height >= 740
      ? 152
      : height >= 600
        ? 130
        : 106;
  const coverHeight = Math.round(coverWidth * 1.5);
  const menuWidth = isAndroid && !landscape ? Math.min(620, width - insets.left - insets.right) : Math.max(200, Math.min(landscape ? width - insets.left - insets.right - coverWidth - 72 : width - 48, 272));
  const menuMaxHeight = landscape
    ? usableHeight
    : Math.max(168, usableHeight - coverHeight - 24);

  const errorLine = badge.kind === 'error'
    ? `${badge.direction === 'upload' ? '上传失败' : '下载失败'}${badge.error ? ` · ${badge.error}` : ''}`
    : null;

  const coverAnimStyle = reduced
    ? { opacity: progress }
    : {
        opacity: progress,
        transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.04] }) }],
      };

  const menuAnimStyle = reduced
    ? { opacity: progress }
    : {
        opacity: progress,
        transform: [
          { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) },
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) },
        ],
      };

  type PrimaryAction = {
    key: string;
    label: string;
    icon?: string;
    right?: string | null;
    accent?: boolean;
    onPress: () => void;
  };

  const primaryActions: PrimaryAction[] = [];
  if (!localAvailable && !isError && badge.kind !== 'downloading') {
    primaryActions.push({
      key: 'sync-local', label: '同步到本地',
      onPress: () => { onClose(); onSyncLocal(book); },
    });
  }
  if (badge.kind === 'error') {
    primaryActions.push({
      key: 'retry',
      label: badge.direction === 'upload' ? '重试上传' : '重试下载',
      accent: true,
      onPress: () => { onClose(); onRetryTransfer(book); },
    });
  }
  if (showRead) {
    primaryActions.push({
      key: 'read',
      label: '继续阅读',
      icon: 'book',
      onPress: () => { onClose(); onOpen(book); },
    });
  }
  if (canClearCache) {
    primaryActions.push({
      key: 'clear-cache',
      label: '清理本地缓存',
      right: cacheSizeLabel,
      onPress: () => { onClose(); onClearCache(book); },
    });
  }
  primaryActions.push({
    key: 'remove-local',
    label: '本机隐藏',
    onPress: () => { onClose(); onRemoveLocal(book); },
  });

  return (
    <Modal
      transparent
      visible
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent={isAndroid}
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right', 'portrait-upside-down']}
    >
      <Animated.View style={[StyleSheet.absoluteFill, s.backdrop, { opacity: progress }]} pointerEvents="none" />

      <View
        style={[
          s.stage,
          landscape && s.stageLandscape,
          isAndroid && !landscape && {justifyContent: 'flex-end', gap: 14},
          {
            paddingTop: insets.top + 16,
            paddingBottom: isAndroid && !landscape ? 0 : insets.bottom + 16,
            paddingLeft: Math.max(20, insets.left + 12),
            paddingRight: Math.max(20, insets.right + 12),
          },
        ]}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityRole="button"
          accessibilityLabel="关闭书籍菜单"
          onPress={onClose}
        />

        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no"
          style={[{ width: coverWidth }, coverAnimStyle]}
        >
          <BookCover
            book={book}
            p={p}
            theme={theme}
            showFormat={false}
            showProgress={false}
            radius={10}
            elevated
          />
        </Animated.View>

        <Animated.View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={[{ width: menuWidth }, menuAnimStyle]}
        >
          <Glass p={p} style={[s.menuGlass, { maxHeight: menuMaxHeight }, isAndroid && {backgroundColor: p.surface, borderRadius: 28, borderBottomLeftRadius: landscape ? 28 : 0, borderBottomRightRadius: landscape ? 28 : 0, paddingHorizontal: 16, paddingBottom: landscape ? 10 : Math.max(12, insets.bottom)}]}>
            {isAndroid && <View style={{width: 36, height: 4, borderRadius: 4, backgroundColor: p.textMuted, alignSelf: 'center', marginVertical: 6}} />}
            <ScrollView style={s.menuScroll} bounces={false} keyboardShouldPersistTaps="handled">
              {isError || isAndroid ? (
                <>
                  <View style={s.headerRow}>
                    <Text style={s.headerTitle} numberOfLines={1}>{book.title}</Text>
                    <Text style={s.headerBadge}>{isAndroid && cacheSizeLabel ? cacheSizeLabel + ' · ' : ''}{localAvailable ? '本机可读' : '仅云端'}</Text>
                  </View>
                  <View style={s.divider} />
                  {errorLine ? (
                    <>
                      <View style={s.errorRow}>
                        <Text style={s.errorText} numberOfLines={4}>{errorLine}</Text>
                      </View>
                      <View style={s.divider} />
                    </>
                  ) : null}
                </>
              ) : null}

              {primaryActions.map((item, idx) => (
                <View key={item.key}>
                  {idx > 0 ? <View style={isAndroid ? {height: 3} : s.divider} /> : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.right ? `${item.label}，${item.right}` : item.label}
                    onPress={item.onPress}
                    style={({ pressed }) => [s.actionRow, isAndroid && {backgroundColor: p.controlSurface, borderRadius: 6,
                      borderTopLeftRadius: idx === 0 ? 20 : 6, borderTopRightRadius: idx === 0 ? 20 : 6,
                      borderBottomLeftRadius: idx === primaryActions.length - 1 ? 20 : 6, borderBottomRightRadius: idx === primaryActions.length - 1 ? 20 : 6}, pressed && s.actionPressed]}
                  >
                    {item.icon || isAndroid ? <Icon name={item.icon ?? ({'sync-local':'icloud.and.arrow.down', retry:'arrow.clockwise', 'clear-cache':'trash', 'remove-local':'eye.slash'} as Record<string,string>)[item.key] ?? 'book'} color={item.accent ? p.accent : p.text} size={19} /> : null}
                    <Text style={[s.actionText, item.accent && s.actionAccent]}>{item.label}</Text>
                    {item.right ? <Text style={s.actionMeta}>{item.right}</Text> : null}
                  </Pressable>
                </View>
              ))}

              {showRemoveSynced ? (
                <>
                  <View style={s.destructiveSectionDivider} />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="从同步书库移除"
                    onPress={() => { onClose(); onRemoveSynced(book); }}
                    style={({ pressed }) => [s.actionRow, isAndroid && {backgroundColor: p.errorContainer}, pressed && s.actionPressed]}
                  >
                    {isAndroid && <Icon name="trash" color={p.onErrorContainer ?? danger} size={19} />}
                    <Text style={[s.actionText, s.actionDanger, isAndroid && {color: p.onErrorContainer}]}>从同步书库移除</Text>
                  </Pressable>
                </>
              ) : null}
            </ScrollView>
          </Glass>
        </Animated.View>
      </View>
    </Modal>
  );
}
