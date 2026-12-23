import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '../mobile-ui';
import { readerPlatform } from '../../adapters/platform';
import { useDavStore } from '../../store/dav';
import { useReaderStore } from '../../store/reader';
import type { BookCache, DownloadTask, LibraryStatus, SyncStatus } from '../../core/webdav-types';
import { isAndroid, nativePalette, type NativePalette } from '../../theme/native';

export const STATUS_LABEL: Record<DownloadTask['status'], string> = {
  queued: '排队中',
  downloading: '下载中',
  indexing: '校验中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export const SYNC_LABEL: Record<SyncStatus['state'], string> = {
  disabled: '未启用',
  pending: '待同步',
  syncing: '同步中',
  synced: '已同步',
  error: '同步失败',
};

export const SCAN_LABEL: Record<LibraryStatus['scanState'], string> = {
  idle: '待扫描',
  running: '扫描中',
  complete: '扫描完成',
  error: '扫描失败',
};

export const normPath = (path: string) => path.replace(/\/+$/, '');

export function parentPath(path: string): string {
  const trimmed = normPath(path);
  const idx = trimmed.lastIndexOf('/');
  return idx < 0 ? '' : trimmed.slice(0, idx);
}

export interface Breadcrumb {
  label: string;
  path: string;
}

export function buildBreadcrumbs(rootPath: string, currentPath: string): Breadcrumb[] {
  const root = normPath(rootPath);
  const current = normPath(currentPath);
  const rootParts = root.split('/').filter(Boolean);
  const rootLabel = rootParts.length ? rootParts[rootParts.length - 1] : '根目录';
  const crumbs: Breadcrumb[] = [{ label: rootLabel, path: rootPath }];
  if (!current || current === root) return crumbs;
  const leadingSlash = current.startsWith('/');
  let rest = current;
  if (root && (current === root || current.startsWith(`${root}/`))) {
    rest = current.slice(root.length);
  }
  const segments = rest.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i += 1) {
    const joined = segments.slice(0, i + 1).join('/');
    const target = root
      ? `${root}/${joined}`
      : leadingSlash
        ? `/${joined}`
        : joined;
    crumbs.push({ label: segments[i], path: target });
  }
  return crumbs;
}

export function hostLabel(endpointUrl: string): string {
  try {
    const parsed = new URL(endpointUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return cleanPath && cleanPath !== '/' ? `${parsed.host}${cleanPath}` : parsed.host;
  } catch {
    return endpointUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
}

export function formatShortTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const diffMs = Date.now() - date.getTime();
  if (diffMs >= 0 && diffMs < 60_000) return '刚刚';
  if (diffMs >= 60_000 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前`;
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (date.toDateString() === now.toDateString()) return `${hh}:${mm}`;
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
}

export function isTaskActive(status: DownloadTask['status']): boolean {
  return status === 'queued' || status === 'downloading' || status === 'indexing';
}

export function taskPercent(task: DownloadTask): number | null {
  if (task.totalBytes == null || task.totalBytes <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((task.downloadedBytes / task.totalBytes) * 100)));
}

export function matchEntryTask(
  downloads: DownloadTask[],
  sourceId: string,
  entryPath: string,
): DownloadTask | null {
  const target = normPath(entryPath);
  for (let i = downloads.length - 1; i >= 0; i -= 1) {
    const item = downloads[i];
    if (item.sourceId === sourceId && normPath(item.remotePath) === target && isTaskActive(item.status)) {
      return item;
    }
  }
  for (let i = downloads.length - 1; i >= 0; i -= 1) {
    const item = downloads[i];
    if (item.sourceId === sourceId && normPath(item.remotePath) === target) {
      return item;
    }
  }
  return null;
}

export function isDarkPalette(p: NativePalette): boolean {
  return p === nativePalette('dark');
}

export function dangerColor(p: NativePalette): string {
  return isDarkPalette(p) ? '#FF9586' : '#AF3B2D';
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function makeSourcesStyles(p: NativePalette) {
  const danger = dangerColor(p);
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    sectionLabel: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '600',
      letterSpacing: 0.4,
      color: p.textMuted,
      marginTop: 18,
      marginBottom: 8,
      paddingHorizontal: 4,
    },
    card: {
      backgroundColor: isAndroid ? p.surface : p.card,
      borderRadius: isAndroid ? 24 : 22,
      borderCurve: 'continuous',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: p.border,
      overflow: 'hidden',
    },
    sheetCard: {
      backgroundColor: isAndroid ? p.surface : p.card,
      borderRadius: 20,
      borderCurve: 'continuous',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: p.border,
      overflow: 'hidden',
    },
    row: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    rowBody: { flex: 1, minWidth: 0, gap: 2 },
    rowTitle: { fontSize: 15, lineHeight: 20, fontWeight: '500', color: p.text },
    rowTitleStrong: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: p.text },
    rowMeta: {
      fontSize: 11.5,
      lineHeight: 16,
      color: p.textMuted,
      fontVariant: ['tabular-nums'],
    },
    rowDanger: {
      fontSize: 12,
      lineHeight: 17,
      color: danger,
    },
    rowAccentText: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '500',
      color: p.accent,
      fontVariant: ['tabular-nums'],
    },
    divider: {
      height: isAndroid ? 3 : StyleSheet.hairlineWidth,
      backgroundColor: isAndroid ? p.bg : p.border,
      marginLeft: isAndroid ? 0 : 14,
    },
    dividerFull: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: p.border,
    },
    pill: {
      minHeight: isAndroid ? 48 : 34,
      paddingHorizontal: 13,
      paddingVertical: 6,
      borderRadius: 999,
      borderCurve: 'continuous',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      backgroundColor: p.surface,
    },
    pillPrimary: {
      backgroundColor: p.accent,
    },
    pillCompact: {
      minHeight: isAndroid ? 48 : 30,
      paddingHorizontal: 11,
      paddingVertical: 4,
    },
    pillDisabled: { opacity: 0.45 },
    pillText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '600',
      color: p.accent,
      fontVariant: ['tabular-nums'],
    },
    pillTextPrimary: { color: p.onAccent },
    pillTextDanger: { color: danger },
    pillTextNeutral: { color: p.text },
    textAction: {
      minHeight: isAndroid ? 48 : 44,
      minWidth: isAndroid ? 48 : 44,
      paddingHorizontal: 6,
      alignItems: 'center',
      justifyContent: 'center',
    },
    track: {
      height: 5,
      backgroundColor: p.surface,
      borderRadius: 3,
      overflow: 'hidden',
      marginTop: 8,
    },
    fill: {
      height: '100%',
      backgroundColor: p.accent,
      borderRadius: 3,
    },
    alert: {
      marginTop: 12,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderRadius: 14,
      borderCurve: 'continuous',
      backgroundColor: p.surface,
      borderLeftWidth: 3,
      borderLeftColor: danger,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    alertText: { flex: 1, fontSize: 13, lineHeight: 18, color: p.text },
    dangerColor: { color: danger },
    accentColor: { color: p.accent },
    mutedColor: { color: p.textMuted },
  });
}

export type SourcesStyles = ReturnType<typeof makeSourcesStyles>;

export function SectionLabel({ text, s }: { text: string; s: SourcesStyles }) {
  return <Text accessibilityRole="header" style={s.sectionLabel}>{text}</Text>;
}

export function Card({
  children,
  s,
  inSheet,
  style,
}: {
  children: ReactNode;
  s: SourcesStyles;
  inSheet?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[inSheet ? s.sheetCard : s.card, style]}>{children}</View>;
}

export function Divider({ s, full }: { s: SourcesStyles; full?: boolean }) {
  return <View style={full ? s.dividerFull : s.divider} />;
}

export function PillButton({
  label,
  onPress,
  p,
  s,
  primary,
  danger,
  neutral,
  disabled,
  compact,
  icon,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  p: NativePalette;
  s: SourcesStyles;
  primary?: boolean;
  danger?: boolean;
  neutral?: boolean;
  disabled?: boolean;
  compact?: boolean;
  icon?: string;
  accessibilityLabel?: string;
}) {
  const color = primary
    ? p.onAccent
    : danger
      ? dangerColor(p)
      : neutral
        ? p.text
        : p.accent;
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={{ disabled: !!disabled }}
    disabled={disabled}
    hitSlop={compact ? { top: 7, bottom: 7, left: 4, right: 4 } : { top: 5, bottom: 5, left: 4, right: 4 }}
    onPress={onPress}
    style={({ pressed }) => [
      s.pill,
      primary && s.pillPrimary,
      compact && s.pillCompact,
      disabled && s.pillDisabled,
      pressed && !disabled && { opacity: 0.78 },
    ]}
  >
    {icon ? <Icon name={icon} color={color} size={compact ? 14 : 15} /> : null}
    <Text style={[
      s.pillText,
      primary && s.pillTextPrimary,
      danger && !primary && s.pillTextDanger,
      neutral && !primary && !danger && s.pillTextNeutral,
    ]}>
      {label}
    </Text>
  </Pressable>;
}

export function ProgressBar({ percent, s }: { percent: number | null; s: SourcesStyles }) {
  const width = percent === null ? '18%' : `${Math.max(2, percent)}%`;
  return <View style={s.track} accessibilityRole="progressbar" accessibilityValue={percent === null ? undefined : { min: 0, max: 100, now: percent }}>
    <View style={[s.fill, { width, opacity: percent === null ? 0.55 : 1 }]} />
  </View>;
}

export function ErrorAlert({
  message,
  onDismiss,
  s,
}: {
  message: string;
  onDismiss?: () => void;
  s: SourcesStyles;
}) {
  if (!onDismiss) {
    return <View style={s.alert} accessibilityRole="alert">
      <Text style={s.alertText}>{message}</Text>
    </View>;
  }
  return <Pressable
    style={({ pressed }) => [s.alert, pressed && { opacity: 0.8 }]}
    accessibilityRole="alert"
    accessibilityHint="轻点关闭错误提示"
    onPress={onDismiss}
  >
    <Text style={s.alertText}>{message}</Text>
    <Text style={s.rowMeta}>轻点关闭</Text>
  </Pressable>;
}

export function useBookCache(bookId: string | null) {
  const [record, setRecord] = useState<{ bookId: string; value: BookCache } | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    if (!bookId) return;
    let cancelled = false;
    readerPlatform.getBookCache(bookId)
      .then(value => { if (!cancelled) setRecord({ bookId, value }); })
      .catch(() => { if (!cancelled) setRecord(prev => (prev?.bookId === bookId ? null : prev)); });
    return () => { cancelled = true; };
  }, [bookId]);

  const cache = bookId && record?.bookId === bookId ? record.value : null;

  const clear = useCallback(async () => {
    if (!bookId || clearing) return;
    setClearing(true);
    try {
      await useDavStore.getState().clearCache(bookId);
      const refreshed = await readerPlatform.getBookCache(bookId);
      setRecord({ bookId, value: refreshed });
      void useReaderStore.getState().refresh();
    } catch (e) {
      useDavStore.setState({ error: errorText(e) });
    } finally {
      setClearing(false);
    }
  }, [bookId, clearing]);

  return { cache, clearing, clear };
}
