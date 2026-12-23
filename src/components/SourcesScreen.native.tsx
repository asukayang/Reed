import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chooseFileSelection } from '../adapters/platform';
import { useReaderStore } from '../store/reader';
import { useDavStore } from '../store/dav';
import type { DavSource, SaveDavSource } from '../core/webdav-types';
import { isAndroid, nativePalette } from '../theme/native';
import { useAppTheme } from '../theme/appearance.native';
import { Fab } from './m3e/Fab';
import { Icon, IconButton, useGlassPreferences } from './mobile-ui';
import {
  Card,
  Divider,
  ErrorAlert,
  PillButton,
  SCAN_LABEL,
  SYNC_LABEL,
  SectionLabel,
  dangerColor,
  errorText,
  formatShortTime,
  hostLabel,
  makeSourcesStyles,
} from './sources/shared.native';
import { SourceFormSheet } from './sources/SourceFormSheet.native';
import { SyncTargetSheet } from './sources/SyncTargetSheet.native';
import { DownloadQueueCard } from './sources/DownloadQueueCard.native';
import { WebDavBrowserScreen } from './sources/WebDavBrowser.native';

export { WebDavBrowserScreen };

export interface SourcesScreenProps {
  bottomClearance?: number;
  androidWide?: boolean;
  onBrowse?: (id: string) => void;
  focusQueue?: number;
}

type SourceTestState = { status: 'ok' } | { status: 'error'; message: string };

export default function SourcesScreen({
  bottomClearance, androidWide,
  onBrowse,
  focusQueue,
}: SourcesScreenProps) {
  const { books, busy, error: readerError } = useReaderStore();
  const { sources, downloads, sync, library, error: davError, ready } = useDavStore();
  const theme = useAppTheme();
  const { reduced } = useGlassPreferences();
  const insets = useSafeAreaInsets();

  const [form, setForm] = useState<{ source: SaveDavSource | null } | null>(null);
  const [targetSheetOpen, setTargetSheetOpen] = useState(false);
  const [inlineBrowseId, setInlineBrowseId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [sourceTests, setSourceTests] = useState<Record<string, SourceTestState>>({});

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const queueYRef = useRef<number | null>(null);
  const lastFocusQueueRef = useRef(0);
  const pendingQueueScrollRef = useRef(false);

  const p = nativePalette(theme);
  const s = useMemo(() => makeSourcesStyles(p), [p]);
  const error = readerError ?? davError;

  const localBooks = useMemo(
    () => books.filter(book => !book.cloud || book.cloud.localAvailable),
    [books],
  );
  const ebookCount = useMemo(
    () => localBooks.filter(book => book.mediaType === 'ebook').length,
    [localBooks],
  );
  const comicCount = useMemo(
    () => localBooks.filter(book => book.mediaType === 'comic').length,
    [localBooks],
  );

  useEffect(() => {
    void useDavStore.getState().initialize();
  }, []);

  const scrollToQueue = useCallback(() => {
    if (queueYRef.current == null) {
      pendingQueueScrollRef.current = true;
      return;
    }
    pendingQueueScrollRef.current = false;
    scrollRef.current?.scrollTo({
      y: Math.max(0, queueYRef.current - 12),
      animated: !reduced,
    });
  }, [reduced]);

  useEffect(() => {
    if (focusQueue != null && focusQueue > lastFocusQueueRef.current) {
      lastFocusQueueRef.current = focusQueue;
      scrollToQueue();
    }
  }, [focusQueue, scrollToQueue]);

  async function importLocal(directory: boolean) {
    try {
      const selection = await chooseFileSelection(directory);
      await useReaderStore.getState().importPaths(selection.paths, selection.errors);
    } catch (e) {
      useReaderStore.setState({ error: errorText(e) });
    }
  }

  // 一个入口分别唤醒藏书书目与阅读记录两条现有队列；任一结果都不代表另一条完成。
  async function syncAll() {
    const store = useDavStore.getState();
    if (store.library?.syncing || store.sync?.state === 'syncing') return;
    setSyncing(true);
    try {
      const results = await Promise.allSettled([
        library?.enabled ? store.syncLibrary() : Promise.resolve(null),
        sync?.target ? store.syncNow() : Promise.resolve(null),
      ]);
      const failed = results.find(result => result.status === 'rejected');
      if (failed && failed.status === 'rejected') {
        useDavStore.setState({ error: errorText(failed.reason) });
      }
    } finally {
      setSyncing(false);
    }
  }

  function retryRecordSync() {
    void useDavStore.getState().syncNow()
      .catch(e => useDavStore.setState({ error: errorText(e) }));
  }

  function retryLibrarySync() {
    void useDavStore.getState().syncLibrary()
      .catch(e => useDavStore.setState({ error: errorText(e) }));
  }

  function openEdit(source: DavSource) {
    setForm({
      source: {
        id: source.id,
        name: source.name,
        endpointUrl: source.endpointUrl,
        username: source.username,
        rootPath: source.rootPath,
        password: null,
      },
    });
  }

  function openBrowser(sourceId: string) {
    if (onBrowse) {
      onBrowse(sourceId);
    } else {
      setInlineBrowseId(sourceId);
    }
  }

  const handleTestResult = useCallback((sourceId: string, result: { ok: boolean; error?: string }) => {
    setSourceTests(prev => ({
      ...prev,
      [sourceId]: result.ok
        ? { status: 'ok' }
        : { status: 'error', message: result.error || '无法连接，请检查服务地址。' },
    }));
  }, []);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = event.nativeEvent.contentOffset.y;
    setScrolled(prev => (prev ? y > 12 : y > 28));
  }, []);

  if (inlineBrowseId) {
    return <WebDavBrowserScreen
      id={inlineBrowseId}
      onBack={() => setInlineBrowseId(null)}
      onQueue={() => {
        setInlineBrowseId(null);
        scrollToQueue();
      }}
    />;
  }

  const target = sync?.target ?? null;
  const targetName = target
    ? sources.find(item => item.id === target.sourceId)?.name ?? target.sourceId
    : null;
  const syncTime = formatShortTime(sync?.lastSuccessAt ?? null);
  const libTime = formatShortTime(library?.lastSuccessAt ?? null);
  const syncSubtitle = target
    ? `${targetName} / ${target.rootPath || '服务根目录'}${sync?.pendingCount ? ` · 待同步 ${sync.pendingCount} 项` : ''}${syncTime ? ` · ${syncTime}` : ''}`
    : '尚未设置同步目录';

  const libraryFailed = Boolean(
    library?.error ||
    (library?.enabled && ((library.failedUploads ?? 0) > 0 || library.scanState === 'error')),
  );
  const libraryFailureText = library?.error
    ? `藏书同步失败 · ${library.error}`
    : library?.failedUploads
      ? `藏书同步失败 · ${library.failedUploads} 本未上传`
      : '藏书同步失败';

  const libraryMeta = library?.syncing
    ? '同步中…'
    : library?.enabled
      ? `本地 ${library.localCount} 本 · 云端 ${library.remoteCount} 本 · ${SCAN_LABEL[library.scanState]}${library.pendingUploads ? ` · 待传 ${library.pendingUploads} 本` : ''}${libTime ? ` · ${libTime}` : ''}`
      : null;

  const isAnySyncing = syncing || !!library?.syncing || sync?.state === 'syncing';
  const canSync = !!library?.enabled || !!sync?.target;
  const sidePad = Math.max(18, insets.left, insets.right);
  const scrollBottom = bottomClearance ?? (insets.bottom + 24);

  const syncStatusColor = sync?.state === 'error'
    ? dangerColor(p)
    : sync?.state === 'synced' || sync?.state === 'syncing' || sync?.state === 'pending'
      ? p.accent
      : p.textMuted;

  return <View style={s.root}>
    <View style={[
      localStyles.header,
      {
        paddingTop: insets.top + 8,
        paddingHorizontal: sidePad,
        borderBottomColor: scrolled ? p.border : 'transparent',
      },
    ]}>
      <Text
        accessibilityRole="header"
        style={[scrolled ? localStyles.inlineTitle : localStyles.largeTitle, { color: p.text }]}
      >
        书源
      </Text>
      {!isAndroid && <PillButton
        label={isAnySyncing ? '同步中…' : '立即同步'}
        icon="arrow.triangle.2.circlepath"
        primary
        disabled={!canSync || isAnySyncing}
        p={p}
        s={s}
        onPress={() => void syncAll()}
      />}
    </View>

    <ScrollView
      ref={scrollRef}
      onScroll={onScroll}
      scrollEventThrottle={32}
      contentContainerStyle={{
        paddingHorizontal: sidePad,
        paddingTop: 6,
        paddingBottom: scrollBottom,
      }}
    >
      {error ? <ErrorAlert
        message={error}
        s={s}
        onDismiss={() => {
          useReaderStore.getState().dismissError();
          useDavStore.getState().dismissError();
        }}
      /> : null}

      {/* 第 1 组：阅读记录同步与云端藏书同步（独立状态、分别展示失败） */}
      <Card s={s} style={localStyles.firstCard}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`阅读记录同步，${sync ? SYNC_LABEL[sync.state] : '加载中'}，轻点设置同步目标`}
          onPress={() => setTargetSheetOpen(true)}
          style={({ pressed }) => [s.row, pressed && { opacity: 0.72 }]}
        >
          <View style={s.rowBody}>
            <Text style={s.rowTitle}>阅读记录同步</Text>
            <Text style={s.rowMeta} numberOfLines={2}>{syncSubtitle}</Text>
          </View>
          <View style={localStyles.statusRight}>
            <Text style={[localStyles.statusText, { color: syncStatusColor }]}>
              {sync ? SYNC_LABEL[sync.state] : '…'}
            </Text>
            <Icon name="chevron.right" color={p.textFaint} size={13} />
          </View>
        </Pressable>

        {sync?.state === 'error' ? <>
          <Divider s={s} />
          <View style={s.row}>
            <View style={s.rowBody}>
              <Text style={s.rowDanger} numberOfLines={2}>
                {sync.error ? `阅读记录同步失败 · ${sync.error}` : '阅读记录同步失败'}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重试阅读记录同步"
              disabled={isAnySyncing}
              onPress={retryRecordSync}
              style={({ pressed }) => [s.textAction, isAnySyncing && s.pillDisabled, pressed && !isAnySyncing && { opacity: 0.65 }]}
            >
              <Text style={s.rowAccentText}>重试</Text>
            </Pressable>
          </View>
        </> : null}

        <Divider s={s} />

        <View style={s.row}>
          <View style={s.rowBody}>
            <Text style={s.rowTitle}>云端藏书同步</Text>
            {libraryMeta ? <Text style={s.rowMeta} numberOfLines={2}>{libraryMeta}</Text> : null}
          </View>
          <Switch
            value={library?.enabled ?? false}
            trackColor={{ false: p.surfaceHover, true: p.accent }}
            accessibilityLabel="启用云端藏书同步"
            onValueChange={enabled => {
              void useDavStore.getState().setLibraryEnabled(enabled)
                .catch(e => useDavStore.setState({ error: errorText(e) }));
            }}
          />
        </View>

        {libraryFailed ? <>
          <Divider s={s} />
          <View style={s.row}>
            <View style={s.rowBody}>
              <Text style={s.rowDanger} numberOfLines={2}>{libraryFailureText}</Text>
            </View>
            {library?.enabled ? <Pressable
              accessibilityRole="button"
              accessibilityLabel="重试藏书同步"
              disabled={!!library?.syncing}
              onPress={retryLibrarySync}
              style={({ pressed }) => [
                s.textAction,
                !!library?.syncing && s.pillDisabled,
                pressed && !library?.syncing && { opacity: 0.65 },
              ]}
            >
              <Text style={s.rowAccentText}>重试</Text>
            </Pressable> : null}
          </View>
        </> : null}
      </Card>

      {/* 第 2 组：WebDAV 书源 */}
      <SectionLabel text="WebDAV 书源" s={s} />
      <Card s={s}>
        {sources.length ? sources.map((source, index) => {
          const testState = sourceTests[source.id];
          const hasTestError = testState?.status === 'error';
          const subtitle = hasTestError
            ? testState.message
            : testState?.status === 'ok'
              ? `${hostLabel(source.endpointUrl)} · 连接正常`
              : `${hostLabel(source.endpointUrl)} · ${source.hasPassword ? '已保存凭据' : '未设凭据'}`;
          return <Fragment key={source.id}>
            {index > 0 ? <Divider s={s} /> : null}
            <View style={localStyles.sourceRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`浏览 ${source.name}`}
                accessibilityHint="长按可编辑或测试连接"
                onPress={() => openBrowser(source.id)}
                onLongPress={() => openEdit(source)}
                style={({ pressed }) => [localStyles.sourceMain, pressed && { opacity: 0.72 }]}
              >
                <Icon name="externaldrive" color={hasTestError ? dangerColor(p) : p.textMuted} size={18} />
                <View style={s.rowBody}>
                  <Text style={s.rowTitle} numberOfLines={1}>{source.name}</Text>
                  <Text style={hasTestError ? s.rowDanger : s.rowMeta} numberOfLines={2}>
                    {subtitle}
                  </Text>
                </View>
                {!hasTestError ? <Icon name="chevron.right" color={p.textFaint} size={14} /> : null}
              </Pressable>

              {hasTestError ? <PillButton
                label="编辑"
                compact
                p={p}
                s={s}
                onPress={() => openEdit(source)}
              /> : <IconButton
                p={p}
                name="ellipsis"
                label={`管理 ${source.name}`}
                onPress={() => openEdit(source)}
              />}
            </View>
          </Fragment>;
        }) : <View style={s.row}>
          <Text style={s.rowMeta}>尚未添加 WebDAV 书源。</Text>
        </View>}

        <Divider s={s} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="添加 WebDAV 书源"
          onPress={() => setForm({ source: null })}
          style={({ pressed }) => [s.row, pressed && { opacity: 0.72 }]}
        >
          <Text style={s.rowAccentText}>＋ 添加 WebDAV 书源</Text>
        </Pressable>
      </Card>

      {/* 第 3 组：下载队列（focusQueue 递增时自动滚到此区块） */}
      {ready ? <View
        onLayout={event => {
          queueYRef.current = event.nativeEvent.layout.y;
          if (pendingQueueScrollRef.current) scrollToQueue();
        }}
      >
        <DownloadQueueCard downloads={downloads} p={p} s={s} />
      </View> : null}

      {/* 第 4 组：本地书库 */}
      <SectionLabel text="本地书库" s={s} />
      <Card s={s}>
        <View style={s.row}>
          <Text style={[s.rowTitle, { flex: 1 }]}>本机可读 {localBooks.length} 本</Text>
          <Text style={s.rowMeta}>电子书 {ebookCount} 本 · 漫画 {comicCount} 本</Text>
        </View>
        <Divider s={s} />
        <View style={localStyles.localActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void importLocal(false)}
            style={({ pressed }) => [
              localStyles.localActionLeft,
              busy && s.pillDisabled,
              pressed && !busy && { opacity: 0.65 },
            ]}
          >
            <Text style={s.rowAccentText}>{busy ? '导入中…' : '导入本地文件'}</Text>
          </Pressable>
          <View style={[localStyles.vDivider, { backgroundColor: p.border }]} />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void importLocal(true)}
            style={({ pressed }) => [
              localStyles.localActionRight,
              busy && s.pillDisabled,
              pressed && !busy && { opacity: 0.65 },
            ]}
          >
            <Text style={s.rowAccentText}>导入图片文件夹</Text>
          </Pressable>
        </View>
      </Card>
    </ScrollView>

    {isAndroid && <Fab p={p} icon="arrow.triangle.2.circlepath" label={isAnySyncing ? '同步中…' : '立即同步'}
      text={isAnySyncing ? '同步中…' : '立即同步'} disabled={!canSync || isAnySyncing} onPress={() => void syncAll()}
      style={[{position: 'absolute', right: sidePad}, androidWide ? {top: insets.top + 4} : {bottom: 16}]} />}

    {form ? <SourceFormSheet
      initial={form.source}
      p={p}
      s={s}
      onDone={() => {
        const id = form.source?.id;
        if (id) setSourceTests(previous => {
          const next = { ...previous };
          delete next[id];
          return next;
        });
        setForm(null);
      }}
      onClose={() => setForm(null)}
      onTestResult={handleTestResult}
    /> : null}

    {targetSheetOpen ? <SyncTargetSheet
      sources={sources}
      sync={sync}
      p={p}
      s={s}
      onClose={() => setTargetSheetOpen(false)}
      onAddSource={() => {
        setTargetSheetOpen(false);
        setForm({ source: null });
      }}
    /> : null}
  </View>;
}

const localStyles = StyleSheet.create({
  header: {
    minHeight: 56,
    paddingBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  largeTitle: {
    fontSize: isAndroid ? 32 : 28,
    lineHeight: isAndroid ? 40 : 34,
    fontWeight: '700',
  },
  inlineTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
  },
  firstCard: {
    marginTop: 8,
  },
  statusRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  statusText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  sourceRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 6,
  },
  sourceMain: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  localActions: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
  },
  localActionLeft: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  localActionRight: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  vDivider: {
    width: StyleSheet.hairlineWidth,
    height: 22,
  },
});
