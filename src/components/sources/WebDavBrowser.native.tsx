import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Glass, Icon, IconButton, useGlassPreferences } from '../mobile-ui';
import { useDavStore } from '../../store/dav';
import { useAppTheme } from '../../theme/appearance.native';
import {
  formatBytes,
  isDownloadableFile,
  type DavEntry,
  type DownloadTask,
} from '../../core/webdav-types';
import { isAndroid, nativePalette, type NativePalette } from '../../theme/native';
import {
  Card,
  Divider,
  ErrorAlert,
  PillButton,
  ProgressBar,
  STATUS_LABEL,
  SectionLabel,
  buildBreadcrumbs,
  errorText,
  isTaskActive,
  makeSourcesStyles,
  matchEntryTask,
  normPath,
  parentPath,
  taskPercent,
  useBookCache,
  type SourcesStyles,
} from './shared.native';

export interface WebDavBrowserProps {
  id: string;
  onBack: () => void;
  onQueue: () => void;
}

function FolderEntryRow({
  entry,
  task,
  busy,
  p,
  s,
  onOpen,
  onDownload,
  onRetry,
  onQueue,
}: {
  entry: DavEntry;
  task: DownloadTask | null;
  busy: boolean;
  p: NativePalette;
  s: SourcesStyles;
  onOpen: () => void;
  onDownload: () => void;
  onRetry: (taskId: string) => void;
  onQueue: () => void;
}) {
  const active = !!task && isTaskActive(task.status);
  const completed = task?.status === 'completed';
  const failed = task?.status === 'failed';
  const cancelled = task?.status === 'cancelled';
  const pct = task ? taskPercent(task) : null;
  const { cache, clearing, clear } = useBookCache(completed ? task.bookId : null);
  const canClear = completed && !!cache?.cached && !!cache.hasRemote;

  return <View style={localStyles.entryRow}>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`打开文件夹 ${entry.name}`}
      onPress={onOpen}
      style={({ pressed }) => [localStyles.entryMain, pressed && { opacity: 0.72 }]}
    >
      <Icon name="folder" color={p.textMuted} size={18} />
      <View style={s.rowBody}>
        <Text style={s.rowTitle} numberOfLines={1}>{entry.name}</Text>
        {failed ? <Text style={s.rowDanger} numberOfLines={1}>{task.error || STATUS_LABEL.failed}</Text> : null}
        {completed && cache?.cached ? <Text style={s.rowMeta} numberOfLines={1}>本地已缓存 · 漫画目录</Text> : null}
      </View>
    </Pressable>

    {active ? <Pressable
      accessibilityRole="button"
      accessibilityLabel={`查看 ${entry.name} 下载进度`}
      onPress={onQueue}
      style={({ pressed }) => [s.textAction, pressed && { opacity: 0.65 }]}
    >
      <Text style={s.rowAccentText}>{pct !== null ? `${pct}%` : STATUS_LABEL[task.status]}</Text>
    </Pressable> : failed || cancelled ? <PillButton
      label="重试"
      compact
      p={p}
      s={s}
      onPress={() => onRetry(task.id)}
    /> : canClear ? <PillButton
      label={clearing ? '清理中…' : '清缓存'}
      compact
      disabled={clearing}
      p={p}
      s={s}
      onPress={() => void clear()}
    /> : <PillButton
      label={busy ? '加入中…' : '作为漫画下载'}
      compact
      disabled={busy}
      p={p}
      s={s}
      onPress={onDownload}
    />}

    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`进入 ${entry.name}`}
      hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
      onPress={onOpen}
      style={({ pressed }) => [localStyles.chevronHit, pressed && { opacity: 0.6 }]}
    >
      <Icon name="chevron.right" color={p.textFaint} size={14} />
    </Pressable>
  </View>;
}

function BookEntryRow({
  entry,
  task,
  busy,
  p,
  s,
  onDownload,
  onRetry,
  onQueue,
}: {
  entry: DavEntry;
  task: DownloadTask | null;
  busy: boolean;
  p: NativePalette;
  s: SourcesStyles;
  onDownload: () => void;
  onRetry: (taskId: string) => void;
  onQueue: () => void;
}) {
  const active = !!task && isTaskActive(task.status);
  const completed = task?.status === 'completed';
  const failed = task?.status === 'failed';
  const cancelled = task?.status === 'cancelled';
  const pct = task ? taskPercent(task) : null;
  const { cache, clearing, clear } = useBookCache(completed ? task.bookId : null);

  const bytes = entry.byteSize ?? task?.totalBytes ?? null;
  const sizeText = bytes != null ? formatBytes(bytes) : null;
  const canClear = completed && !!cache?.cached && !!cache.hasRemote;
  const cachedNoRemote = completed && !!cache?.cached && !cache.hasRemote;

  let subtitle: string | null = sizeText;
  let subtitleDanger = false;
  if (active && task) {
    subtitle = `${STATUS_LABEL[task.status]}${sizeText ? ` · ${sizeText}` : ''}`;
  } else if (failed && task) {
    subtitle = task.error || STATUS_LABEL.failed;
    subtitleDanger = true;
  } else if (cancelled) {
    subtitle = STATUS_LABEL.cancelled;
  } else if (completed) {
    if (cache?.cached) {
      subtitle = `本地已缓存${sizeText ? ` · ${sizeText}` : ''}`;
    } else if (cache && !cache.cached) {
      subtitle = `未缓存${sizeText ? ` · ${sizeText}` : ''}`;
    }
  }

  return <View style={localStyles.entryRow}>
    <View style={s.rowBody}>
      <Text style={s.rowTitle} numberOfLines={1}>{entry.name}</Text>
      {subtitle ? <Text style={subtitleDanger ? s.rowDanger : s.rowMeta} numberOfLines={1}>{subtitle}</Text> : null}
    </View>

    {active && task ? <Pressable
      accessibilityRole="button"
      accessibilityLabel={`查看 ${entry.name} 下载进度`}
      onPress={onQueue}
      style={({ pressed }) => [s.textAction, pressed && { opacity: 0.65 }]}
    >
      <Text style={s.rowAccentText}>{pct !== null ? `${pct}%` : STATUS_LABEL[task.status]}</Text>
    </Pressable> : failed || cancelled ? <PillButton
      label="重试"
      compact
      p={p}
      s={s}
      onPress={() => task && onRetry(task.id)}
    /> : canClear ? <PillButton
      label={clearing ? '清理中…' : '清缓存'}
      compact
      disabled={clearing}
      p={p}
      s={s}
      onPress={() => void clear()}
    /> : cachedNoRemote ? null : <PillButton
      label={busy ? '加入中…' : '下载'}
      compact
      primary
      disabled={busy}
      p={p}
      s={s}
      onPress={onDownload}
    />}
  </View>;
}

export function WebDavBrowserScreen({ id, onBack, onQueue }: WebDavBrowserProps) {
  const theme = useAppTheme();
  const { sources, downloads, ready } = useDavStore();
  const { reduced } = useGlassPreferences();
  const insets = useSafeAreaInsets();

  const p = nativePalette(theme);
  const s = useMemo(() => makeSourcesStyles(p), [p]);

  useEffect(() => {
    void useDavStore.getState().initialize();
  }, []);

  const source = useMemo(() => sources.find(item => item.id === id) ?? null, [sources, id]);
  const root = normPath(source?.rootPath ?? '');

  const [nav, setNav] = useState<{ sourceId: string; path: string } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; entries: DavEntry[]; error: string | null } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);

  const path = source && nav?.sourceId === source.id ? nav.path : root;
  const requestKey = source ? `${source.id}::${path}::${refreshTick}` : null;
  const loading = !!source && loaded?.key !== requestKey;
  const entries = loaded?.key === requestKey ? loaded.entries : null;
  const error = actionError ?? (loaded?.key === requestKey ? loaded.error : null);

  const mountedRef = useRef(true);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const crumbScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const currentScrollYRef = useRef(0);
  const scrollOffsetsRef = useRef<Record<string, number>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const restoreScrollFor = useCallback((targetPath: string) => {
    const saved = scrollOffsetsRef.current[normPath(targetPath)] ?? 0;
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ y: saved, animated: false });
      currentScrollYRef.current = saved;
    });
  }, []);

  useEffect(() => {
    if (!source || !requestKey) return;
    let cancelled = false;
    const targetPath = path === root ? source.rootPath : path;
    useDavStore.getState().browse(source.id, targetPath).then(
      list => {
        if (cancelled || !mountedRef.current) return;
        setLoaded({ key: requestKey, entries: list, error: null });
        restoreScrollFor(path);
      },
      (e: unknown) => {
        if (cancelled || !mountedRef.current) return;
        setLoaded({ key: requestKey, entries: [], error: errorText(e) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, path, root, requestKey, restoreScrollFor]);

  const go = useCallback((nextPath: string) => {
    if (!source) return;
    scrollOffsetsRef.current[normPath(path)] = currentScrollYRef.current;
    const normalized = normPath(nextPath);
    setActionError(null);
    setNav({ sourceId: source.id, path: normalized });
    if (normalized === normPath(path)) {
      setRefreshTick(n => n + 1);
    }
  }, [source, path]);

  const canGoUp = !!source && normPath(path) !== root;

  const handleBack = useCallback(() => {
    if (canGoUp) {
      go(parentPath(path));
    } else {
      onBack();
    }
  }, [canGoUp, go, path, onBack]);

  useFocusEffect(useCallback(() => {
    if (!isAndroid || !canGoUp) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { handleBack(); return true; });
    return () => sub.remove();
  }, [canGoUp, handleBack]));

  const handleRootOrRefresh = useCallback(() => {
    if (!source) return;
    if (canGoUp) {
      go(source.rootPath);
    } else {
      scrollOffsetsRef.current[normPath(path)] = currentScrollYRef.current;
      setActionError(null);
      setRefreshTick(n => n + 1);
    }
  }, [source, canGoUp, go, path]);

  const startDownload = useCallback(async (entry: DavEntry, isDirectory: boolean) => {
    if (!source) return;
    setBusyPath(entry.path);
    setActionError(null);
    try {
      await useDavStore.getState().startDownload(source.id, entry.path, isDirectory);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      if (mountedRef.current) setBusyPath(null);
    }
  }, [source]);

  const retryDownload = useCallback((taskId: string) => {
    setActionError(null);
    void useDavStore.getState().retryDownload(taskId)
      .catch(e => { if (mountedRef.current) setActionError(errorText(e)); });
  }, []);

  const crumbs = useMemo(
    () => (source ? buildBreadcrumbs(source.rootPath, path) : [{ label: '根目录', path: '' }]),
    [source, path],
  );

  useEffect(() => {
    requestAnimationFrame(() => {
      crumbScrollRef.current?.scrollToEnd({ animated: !reduced });
    });
  }, [crumbs, reduced]);

  const { folders, bookFiles, otherFiles } = useMemo(() => {
    const dirs: DavEntry[] = [];
    const books: DavEntry[] = [];
    const others: DavEntry[] = [];
    for (const entry of entries ?? []) {
      if (entry.isDirectory) dirs.push(entry);
      else if (isDownloadableFile(entry.name)) books.push(entry);
      else others.push(entry);
    }
    return { folders: dirs, bookFiles: books, otherFiles: others };
  }, [entries]);

  const queueSummary = useMemo(() => {
    if (!downloads.length) return null;
    const active = downloads.filter(item => isTaskActive(item.status));
    const failed = downloads.filter(item => item.status === 'failed');
    if (active.length) {
      let total = 0;
      let done = 0;
      for (const task of active) {
        if (task.totalBytes != null && task.totalBytes > 0) {
          total += task.totalBytes;
          done += Math.min(task.downloadedBytes, task.totalBytes);
        }
      }
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null;
      return {
        kind: 'active' as const,
        label: `正在下载 ${active.length} 项${pct !== null ? ` · ${pct}%` : ''}`,
        pct,
      };
    }
    if (failed.length) {
      return {
        kind: 'failed' as const,
        label: `下载失败 ${failed.length} 项`,
        pct: null,
      };
    }
    return {
      kind: 'idle' as const,
      label: `下载队列 · ${downloads.length} 项`,
      pct: null,
    };
  }, [downloads]);

  const sidePad = Math.max(16, insets.left, insets.right);
  const bottomPad = insets.bottom + (queueSummary ? 108 : 28);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    currentScrollYRef.current = event.nativeEvent.contentOffset.y;
  }, []);

  return <View style={s.root}>

    <View style={[localStyles.topBar, { paddingTop: insets.top + 8, paddingHorizontal: sidePad }]}>
      <Glass p={p} style={localStyles.orb}>
        <IconButton
          p={p}
          name="chevron.left"
          label={canGoUp ? '返回上一级' : '返回书源'}
          onPress={handleBack}
        />
      </Glass>
      <Text accessibilityRole="header" style={[localStyles.topTitle, { color: p.text }]} numberOfLines={1}>
        {source?.name ?? '远程目录'}
      </Text>
      <Glass p={p} style={localStyles.orb}>
        <IconButton
          p={p}
          name="folder"
          label={canGoUp ? '返回根目录' : '刷新目录'}
          disabled={!source || loading}
          onPress={handleRootOrRefresh}
        />
      </Glass>
    </View>

    {source ? <View style={{ paddingHorizontal: sidePad, marginTop: 10 }}>
      <Glass p={p} style={localStyles.breadcrumb}>
        <ScrollView
          ref={crumbScrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={localStyles.breadcrumbContent}
        >
          {crumbs.map((crumb, index) => {
            const isLast = index === crumbs.length - 1;
            return <Fragment key={`${crumb.path}-${index}`}>
              {index > 0 ? <Icon name="chevron.right" color={p.textFaint} size={12} /> : null}
              {isLast ? <Text style={[localStyles.crumbCurrent, { color: p.text }]} numberOfLines={1}>
                {crumb.label}
              </Text> : <Pressable
                accessibilityRole="button"
                accessibilityLabel={`前往目录 ${crumb.label}`}
                hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                onPress={() => go(crumb.path)}
                style={({ pressed }) => [localStyles.crumbBtn, pressed && { opacity: 0.6 }]}
              >
                <Text style={[localStyles.crumbText, { color: p.textMuted }]} numberOfLines={1}>
                  {crumb.label}
                </Text>
              </Pressable>}
            </Fragment>;
          })}
        </ScrollView>
      </Glass>
    </View> : null}

    <ScrollView
      ref={scrollRef}
      onScroll={onScroll}
      scrollEventThrottle={32}
      contentContainerStyle={{ paddingHorizontal: Math.max(18, insets.left, insets.right), paddingBottom: bottomPad }}
    >
      {error ? <ErrorAlert message={error} onDismiss={() => {
        setActionError(null);
        setLoaded(prev => (prev && prev.key === requestKey ? { ...prev, error: null } : prev));
      }} s={s} /> : null}

      {!source ? <Card s={s} style={{ marginTop: 18 }}>
        <View style={s.row}>
          <Text style={s.rowMeta}>{ready ? '未找到该 WebDAV 书源。' : '正在载入书源…'}</Text>
        </View>
      </Card> : loading ? <Card s={s} style={{ marginTop: 18 }}>
        <View style={s.row}>
          <Text style={s.rowMeta}>正在读取目录…</Text>
        </View>
      </Card> : <>
        {folders.length ? <>
          <SectionLabel text="文件夹" s={s} />
          <Card s={s}>
            {folders.map((entry, index) => {
              const task = matchEntryTask(downloads, source.id, entry.path);
              return <Fragment key={entry.path}>
                {index > 0 ? <Divider s={s} /> : null}
                <FolderEntryRow
                  entry={entry}
                  task={task}
                  busy={busyPath === entry.path}
                  p={p}
                  s={s}
                  onOpen={() => go(entry.path)}
                  onDownload={() => void startDownload(entry, true)}
                  onRetry={retryDownload}
                  onQueue={onQueue}
                />
              </Fragment>;
            })}
          </Card>
        </> : null}

        {bookFiles.length ? <>
          <SectionLabel text="可下载书籍" s={s} />
          <Card s={s}>
            {bookFiles.map((entry, index) => {
              const task = matchEntryTask(downloads, source.id, entry.path);
              return <Fragment key={entry.path}>
                {index > 0 ? <Divider s={s} /> : null}
                <BookEntryRow
                  entry={entry}
                  task={task}
                  busy={busyPath === entry.path}
                  p={p}
                  s={s}
                  onDownload={() => void startDownload(entry, false)}
                  onRetry={retryDownload}
                  onQueue={onQueue}
                />
              </Fragment>;
            })}
          </Card>
        </> : null}

        {otherFiles.length ? <>
          <SectionLabel text="其他文件" s={s} />
          <Card s={s}>
            {otherFiles.map((entry, index) => <Fragment key={entry.path}>
              {index > 0 ? <Divider s={s} /> : null}
              <View style={s.row}>
                <View style={s.rowBody}>
                  <Text style={[s.rowTitle, s.mutedColor]} numberOfLines={1}>{entry.name}</Text>
                  {entry.byteSize != null ? <Text style={s.rowMeta}>{formatBytes(entry.byteSize)}</Text> : null}
                </View>
                <Text style={s.rowMeta}>不支持</Text>
              </View>
            </Fragment>)}
          </Card>
        </> : null}

        {!folders.length && !bookFiles.length && !otherFiles.length ? <Card s={s} style={{ marginTop: 18 }}>
          <View style={s.row}>
            <Text style={s.rowMeta}>空目录。</Text>
          </View>
        </Card> : null}
      </>}
    </ScrollView>

    {queueSummary ? <View style={[localStyles.queueFloatWrap, { left: sidePad, right: sidePad, bottom: Math.max(12, insets.bottom + 8) }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${queueSummary.label}，查看下载队列`}
        onPress={onQueue}
        style={({ pressed }) => pressed && { opacity: 0.88 }}
      >
        <Glass p={p} style={localStyles.queueFloat}>
          <View style={localStyles.queueFloatHead}>
            <Text
              style={[
                localStyles.queueFloatText,
                { color: queueSummary.kind === 'failed' ? s.dangerColor.color : p.text },
              ]}
              numberOfLines={1}
            >
              {queueSummary.label}
            </Text>
            <View style={localStyles.queueFloatAction}>
              <Text style={s.rowAccentText}>查看</Text>
              <Icon name="chevron.right" color={p.accent} size={13} />
            </View>
          </View>
          {queueSummary.kind === 'active' ? <ProgressBar percent={queueSummary.pct} s={s} /> : null}
        </Glass>
      </Pressable>
    </View> : null}
  </View>;
}

const localStyles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  orb: {
    width: 44,
    height: 44,
  },
  topTitle: {
    flex: 1,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
    textAlign: 'center',
  },
  breadcrumb: {
    minHeight: 42,
    paddingHorizontal: 14,
    paddingVertical: 6,
    justifyContent: 'flex-start',
  },
  breadcrumbContent: {
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  crumbBtn: {
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  crumbText: {
    fontSize: 13.5,
    lineHeight: 18,
  },
  crumbCurrent: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: '600',
  },
  entryRow: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  entryMain: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  chevronHit: {
    width: 24,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  queueFloatWrap: {
    position: 'absolute',
  },
  queueFloat: {
    flexDirection: 'column',
    alignItems: 'stretch',
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  queueFloatHead: {
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  queueFloatText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  queueFloatAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
});
