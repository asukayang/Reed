import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Glass, Icon, IconButton } from './mobile-ui';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Bookmark, LocalProgress, Locator, ReaderManifest, ReaderSettings, TxtEncoding } from '../core/types';
import { readerPlatform, subscribeReaderEvent } from '../adapters/platform';
import { ensureReaderResources, remapTxt } from '../adapters/platform.native';
import { flushSettings, useReaderStore } from '../store/reader';
import { useReadingSettings } from '../theme/appearance.native';
import { handoff } from '../core/fulltext';
import { captureActiveScroll, progressWriter } from '../store/progress';
import { autoResumeCandidate, DAV_EVENTS, locatorLabel, reachedTarget, sameLocator, type SyncCandidate } from '../core/webdav-types';
import { comicDirectionPatch, comicSettingsForBook } from '../core/comic';
import EbookReader from './EbookReader.native';
import ComicReader from './ComicReader.native';
import { isAndroid, nativePalette, type NativePalette } from '../theme/native';

/** 开书顺序与 ReaderRoute.web 一致：ensureBook → 不同 id 则 replace → activeBook → manifest → 书签 → 定向候选。 */
export default function ReaderRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const settings = useReadingSettings();
  const ready = useReaderStore(state => state.ready);
  const error = useReaderStore(state => state.error);
  const insets = useSafeAreaInsets();
  const [manifest, setManifest] = useState<ReaderManifest | null>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [initial, setInitial] = useState<LocalProgress | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [loadError, setLoadError] = useState<{ id: string; message: string } | null>(null);
  const [candidates, setCandidates] = useState<SyncCandidate[] | null>(null);
  const [readerKey, setReaderKey] = useState(0);
  const [comicModeOverride, setComicModeOverride] = useState<'webtoon' | null>(null);
  const [autoAccepting, setAutoAccepting] = useState(false);

  const suppressOpenReportRef = useRef(true);
  const lastReportedRef = useRef<Locator | null>(null);
  const pendingConfirmRef = useRef<{ deviceId: string; sequence: number; locator: Locator; observed: Record<string, number>; automatic: boolean } | null>(null);
  const rollbackRef = useRef<{ initial: LocalProgress | null; manifest: ReaderManifest | null; comicModeOverride: 'webtoon' | null } | null>(null);
  const navigatedRef = useRef(false);
  const bookIdRef = useRef(id);
  const acceptingRef = useRef(false);
  const committingRef = useRef(false);
  const deferredReportRef = useRef<{ locator: Locator; percentage: number } | null>(null);
  const navigationRevisionRef = useRef(0);
  const seenCandidatesRef = useRef<SyncCandidate[]>([]);
  const acceptRef = useRef<((candidate: SyncCandidate, automatic?: boolean) => Promise<boolean>) | null>(null);

  const rollbackJump = useCallback(() => {
    const rb = rollbackRef.current;
    pendingConfirmRef.current = null; rollbackRef.current = null; acceptingRef.current = false; committingRef.current = false; deferredReportRef.current = null; setAutoAccepting(false);
    if (rb?.manifest) {
      suppressOpenReportRef.current = true; lastReportedRef.current = null;
      setManifest(rb.manifest); setInitial(rb.initial); setComicModeOverride(rb.comicModeOverride); setReaderKey(k => k + 1);
    }
  }, []);

  const considerCandidates = useCallback((list: SyncCandidate[]) => {
    if (bookIdRef.current !== id || navigatedRef.current || acceptingRef.current || handoff.target?.bookId === id) return;
    seenCandidatesRef.current = list;
    setCandidates(list);
    const auto = autoResumeCandidate(list);
    if (auto) {
      // 唯一有效位置且用户尚未真翻页：自动走同一采纳流程；并发分支保留给用户选择。
      setAutoAccepting(true);
      void acceptRef.current?.(auto, true).then(initiated => {
        if (!initiated && bookIdRef.current === id) setAutoAccepting(false);
      });
    } else setAutoAccepting(false);
  }, [id]);

  useEffect(() => {
    bookIdRef.current = id;
    let cancelled = false;
    const stops: (() => void)[] = [];
    suppressOpenReportRef.current = true; lastReportedRef.current = null; pendingConfirmRef.current = null; rollbackRef.current = null; navigatedRef.current = false; acceptingRef.current = false; committingRef.current = false; deferredReportRef.current = null; seenCandidatesRef.current = [];
    void (async () => {
      try {
        // 内容更新会返回不同 id：跳新书，不套旧进度。
        const ensured = await readerPlatform.ensureBook(id);
        if (cancelled) return;
        setCandidates(null); setComicModeOverride(null); setAutoAccepting(false);
        if (ensured.id !== id) {
          if (handoff.target?.bookId === id) handoff.target = null;
          router.replace({ pathname: ensured.mediaType === 'comic' ? '/reader/comic/[id]' : '/reader/ebook/[id]', params: { id: ensured.id } });
          return;
        }
        await readerPlatform.setActiveBook(id).catch(() => {});
        // 旧图片 EPUB 打开时可能升级并迁移 CFI 书签：书签必须在 manifest 事务之后读取。
        const [value] = await Promise.all([readerPlatform.manifest(id), ensureReaderResources()]);
        if (cancelled) return;
        const marks = await readerPlatform.bookmarks(id);
        if (cancelled) return;
        setInitial(value.book.progress); setBookmarks(marks); setLoadError(null); setManifest(value);
      } catch (e) { if (!cancelled) setLoadError({ id, message: String(e) }); }
    })();
    const subscribe = async () => {
      try {
        // 事件只通知回读，不依赖载荷；不可用时保留已有状态，不轮询。
        const stopB = await subscribeReaderEvent(DAV_EVENTS.bookmarksChanged, () => {
          if (cancelled) return;
          void readerPlatform.bookmarks(id).then(list => { if (!cancelled) setBookmarks(list); }).catch(() => {});
        });
        const stopS = await subscribeReaderEvent(DAV_EVENTS.syncChanged, () => {
          if (cancelled) return;
          void readerPlatform.getSyncCandidates(id).then(list => { if (!cancelled) considerCandidates(list); }).catch(() => {});
        });
        if (cancelled) { stopB(); stopS(); } else stops.push(stopB, stopS);
      } catch { /* 无事件时由书源页手动同步与下次打开回读 */ }
    };
    void subscribe();
    return () => {
      cancelled = true; for (const stop of stops) stop();
      // 会话失效：此前的异步结果不再写入当前阅读状态。
      bookIdRef.current = '';
      // 路由离开同样先取滚动位置再保存；离开阅读器时不再登记活跃书，返回书架由 onBack 显式清空。
      void captureActiveScroll().catch(() => {})
        .then(() => progressWriter.flush())
        .catch(e => useReaderStore.setState({ error: String(e) }));
    };
  }, [id, considerCandidates, retryCount]);

  const onProgress = useCallback((locator: Locator, percentage: number) => {
    if (committingRef.current) { deferredReportRef.current = { locator, percentage }; return; }
    const confirm = pendingConfirmRef.current;
    if (confirm) {
      if (reachedTarget(confirm.locator, locator)) {
        pendingConfirmRef.current = null;
        committingRef.current = true;
        suppressOpenReportRef.current = false;
        lastReportedRef.current = locator;
        navigatedRef.current = true;
        // 阅读器实际到达目标：保存 + 采纳 + 确认串行为一次原子提交，带已见并发分支与 automatic。
        void progressWriter.commit(() => readerPlatform.completeSyncCandidate(id, confirm.deviceId, confirm.sequence, locator, percentage, confirm.observed, confirm.automatic)).then(() => {
          if (bookIdRef.current !== id) return;
          rollbackRef.current = null; committingRef.current = false;
          setCandidates(list => { const next = (list ?? []).filter(c => !(c.deviceId === confirm.deviceId && c.sequence === confirm.sequence)); seenCandidatesRef.current = next; return next; });
          setAutoAccepting(false); acceptingRef.current = false;
          const later = deferredReportRef.current; deferredReportRef.current = null;
          if (later && !sameLocator(locator, later.locator)) { lastReportedRef.current = later.locator; navigationRevisionRef.current++; progressWriter.schedule(id, later.locator, later.percentage); }
        }).catch(e => {
          // 未保存任何新进度：恢复原位置，候选保留可重试。
          rollbackJump(); setAutoAccepting(false); acceptingRef.current = false;
          useReaderStore.setState({ error: `远端位置未保存：${String(e)}` });
        });
      } else {
        // 未到达目标（PDF 越界夹取、CFI 失效、TXT 编码不匹配）：恢复原位置，不保存回退位置。
        rollbackJump(); setAutoAccepting(false);
        useReaderStore.setState({ error: '远端位置无法在这本书中恢复，已保留原阅读位置。' });
      }
      return;
    }
    // 打开书必上报一次初始定位：只记录不保存；图片尺寸加载后同位置重报会去重。
    if (suppressOpenReportRef.current) { suppressOpenReportRef.current = false; lastReportedRef.current = locator; return; }
    if (lastReportedRef.current && sameLocator(lastReportedRef.current, locator)) return;
    lastReportedRef.current = locator;
    navigatedRef.current = true;
    navigationRevisionRef.current++;
    progressWriter.schedule(id, locator, percentage);
  }, [id, rollbackJump]);

  const saveSettings = useCallback((patch: Partial<ReaderSettings>) => {
    if (patch.comicMode) setComicModeOverride(null);
    const state = useReaderStore.getState();
    state.updateSettings(manifest?.comicDirection && patch.comicDirection ? { ...patch, ...comicDirectionPatch(state.settings, id, patch.comicDirection) } : patch);
  }, [id, manifest?.comicDirection]);
  const effectiveSettings = useMemo(() => {
    const base = comicSettingsForBook(settings, id, manifest?.comicDirection);
    return comicModeOverride === 'webtoon' && base.comicMode !== 'webtoon' ? { ...base, comicMode: 'webtoon' as const } : base;
  }, [settings, id, manifest?.comicDirection, comicModeOverride]);
  const onError = useCallback((message: string) => { if (pendingConfirmRef.current) rollbackJump(); useReaderStore.setState({ error: message }); }, [rollbackJump]);
  const leaving = useRef(false);
  const onBack = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    void (async () => {
      try {
        await captureActiveScroll();
        await Promise.all([progressWriter.flush(), flushSettings().catch(e => onError(String(e)))]);
        await readerPlatform.setActiveBook(null).catch(() => {});
        await useReaderStore.getState().refresh();
        if (router.canGoBack()) router.back(); else router.replace('/');
      } catch (e) { leaving.current = false; onError(`阅读进度未保存：${String(e)}`); }
    })();
  }, [onError]);
  useFocusEffect(useCallback(() => {
    if (!isAndroid) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => sub.remove();
  }, [onBack]));
  const toggle = useCallback((locator: Locator, label?: string) => {
    void progressWriter.flush().then(() => readerPlatform.toggleBookmark(id, locator, label ?? null)).then(setBookmarks).catch(e => onError(String(e)));
  }, [id, onError]);
  const encoding = useCallback((value: TxtEncoding, target?: Locator) => {
    void (async () => {
      try {
        if (isAndroid) await captureActiveScroll();
        await progressWriter.flush();
        const current = lastReportedRef.current ?? initial?.locator;
        const explicit = target?.kind === 'txt' && target.encoding === value ? target : null;
        const offset = !explicit && current?.kind === 'txt'
          ? await remapTxt(id, current, value) : 0;
        const next = await readerPlatform.manifest(id, value);
        const locator = explicit ?? { kind: 'txt' as const, utf16Offset: offset, encoding: value, textVersion: 1 as const };
        setInitial({ bookId: id, locator, percentage: locator.utf16Offset / Math.max(1, next.textIndex?.totalUtf16Units ?? 1), updatedAt: new Date().toISOString(), sequence: 0 });
        setManifest(next);
      } catch (e) { onError(String(e)); }
    })();
  }, [id, initial, onError]);

  const accept = useCallback(async (candidate: SyncCandidate, automatic = false): Promise<boolean> => {
    if (acceptingRef.current) return false;
    if (!manifest || manifest.book.id !== id) return false;
    acceptingRef.current = true;
    const observed = Object.fromEntries(seenCandidatesRef.current.map(c => [c.deviceId, c.sequence]));
    const navigationRevision = navigationRevisionRef.current;
    try {
      // 跳转前先 flush 本地，不丢当前阅读位置。
      await progressWriter.flush();
      const current = await readerPlatform.getBook(id);
      // accept 只返回目标定位；阅读器实际命中后才由 onProgress 原子保存。
      const target = await readerPlatform.acceptSyncCandidate(id, candidate.deviceId, candidate.sequence);
      if (bookIdRef.current !== id || navigationRevisionRef.current !== navigationRevision) { acceptingRef.current = false; return false; }
      const prevInitial = current.progress ?? null;
      const prevManifest = manifest;
      const prevOverride = comicModeOverride;
      if (target.locator.kind === 'txt' && target.locator.encoding !== prevManifest?.textIndex?.encoding) {
        const next = await readerPlatform.manifest(id, target.locator.encoding);
        if (bookIdRef.current !== id || navigationRevisionRef.current !== navigationRevision) { acceptingRef.current = false; return false; }
        rollbackRef.current = { initial: prevInitial, manifest: prevManifest, comicModeOverride: prevOverride };
        setManifest(next);
        setInitial({ bookId: id, locator: target.locator, percentage: target.percentage, updatedAt: target.updatedAt, sequence: target.sequence });
      } else {
        rollbackRef.current = { initial: prevInitial, manifest: prevManifest, comicModeOverride: prevOverride };
        setInitial(target);
      }
      // 远端条漫候选带页内位置：会话内临时切条漫恢复，不改本机阅读偏好。
      if (target.locator.kind === 'comic' && target.locator.withinPage > 0) setComicModeOverride('webtoon');
      suppressOpenReportRef.current = false;
      pendingConfirmRef.current = { deviceId: candidate.deviceId, sequence: candidate.sequence, locator: target.locator, observed, automatic };
      setReaderKey(k => k + 1);
      // 候选在 onProgress 确认成功后才移除；失败保留可重试。acceptingRef 由 onProgress 释放。
      return true;
    } catch (e) {
      acceptingRef.current = false;
      onError(String(e));
      return false;
    }
  }, [id, manifest, comicModeOverride, onError]);
  // 每次提交后同步指向最新 accept（含最新 manifest），候选异步到达时不落到旧闭包。
  useLayoutEffect(() => { acceptRef.current = accept; });

  // A cached candidate can resolve before React commits the first manifest. Only
  // start the opening pull once acceptRef can actually restore this book.
  const loadedId = manifest?.book.id;
  useEffect(() => {
    if (loadedId !== id) return;
    let cancelled = false;
    void readerPlatform.refreshBookSync(id).then(list => {
      if (!cancelled) considerCandidates(list);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [loadedId, id, considerCandidates]);

  const onNavigationIntent = useCallback(() => {
    // A swipe starts before the animated page commits its new locator.
    navigatedRef.current = true;
    navigationRevisionRef.current++;
  }, []);

  const ignore = useCallback((candidate: SyncCandidate) => {
    void readerPlatform.ignoreSyncCandidate(id, candidate.deviceId, candidate.sequence).then(() => {
      if (bookIdRef.current === id) setCandidates(list => { const next = (list ?? []).filter(c => !(c.deviceId === candidate.deviceId && c.sequence === candidate.sequence)); seenCandidatesRef.current = next; return next; });
    }).catch(e => onError(String(e)));
  }, [id, onError]);

  const isComic = manifest?.book.mediaType === 'comic';
  const p: NativePalette = nativePalette(settings.theme);
  const { height } = useWindowDimensions();
  const banner = { top: insets.top + 64, left: insets.left + 16, right: insets.right + 16, maxHeight: Math.max(60, height * .33) };
  if (loadError?.id === id) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: insets.top + 10, paddingHorizontal: 32, gap: 16, backgroundColor: p.bg }}>
    <Icon name="doc.text" color={p.accent} size={38} />
    <Text style={{ color: p.text, fontSize: 20, fontWeight: '600' }}>无法打开这本书</Text>
    <ScrollView style={{ maxHeight: '38%' }}><Text accessibilityRole="alert" selectable style={{ color: p.textMuted, fontSize: 14 }}>{loadError.message}</Text></ScrollView>
    {isAndroid && <Pressable accessibilityRole="button" onPress={() => {setLoadError(null); setRetryCount(v => v + 1);}} style={[ui.action, {backgroundColor: p.accentSoft}]}><Text style={{color: p.onAccentSoft ?? p.text}}>重试</Text></Pressable>}
    <Pressable accessibilityRole="button" onPress={onBack} style={[ui.action, { backgroundColor: p.accent }]}><Text style={{ color: p.onAccent }}>返回书架</Text></Pressable>
  </View>;
  if (!ready || !manifest || manifest.book.id !== id) return <View style={{ flex: 1, gap: 12, justifyContent: 'center', alignItems: 'center', backgroundColor: p.bg }}><ActivityIndicator color={p.accent} /><Text style={{ color: p.textMuted, fontSize: 13 }}>正在打开书籍…</Text></View>;
  const Component = manifest.book.mediaType === 'comic' ? ComicReader : EbookReader;
  const key = `${id}:${manifest.textIndex?.encoding ?? ''}:${readerKey}`;
  return <View style={{ flex: 1, backgroundColor: p.bg }}>
    <Component key={key} book={manifest.book} manifest={manifest} initialProgress={initial} settings={effectiveSettings} onSettingsChange={saveSettings} onEncodingChange={encoding} onProgress={onProgress} onNavigationIntent={onNavigationIntent} bookmarks={bookmarks} onToggleBookmark={toggle} onBack={onBack} onError={onError} />
    {error ? <Glass p={p} comic={isComic} style={[ui.banner, banner]}>
      <ScrollView style={{ flex: 1 }}><Text accessibilityRole="alert" style={{ color: p.text, fontSize: 14 }}>{error}</Text></ScrollView>
      <IconButton p={p} name="xmark" label="关闭错误" onPress={() => useReaderStore.getState().dismissError()} />
    </Glass> : candidates?.length && !autoAccepting ? <Glass p={p} comic={isComic} style={[ui.banner, banner]}>
      <ScrollView style={{ flex: 1 }}>{candidates.map((c, index) => <View key={`${c.deviceId}:${c.sequence}`} style={[ui.row, { borderColor: p.border, borderTopWidth: index ? StyleSheet.hairlineWidth : 0 }]}>
        <Icon name="laptopcomputer" color={p.textMuted} size={18} />
        <Text style={{ flex: 1, color: p.text, fontSize: 13 }}>{c.deviceName} · {locatorLabel(c.locator)} · {Math.round(c.percentage * 100)}%</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`跳转到${c.deviceName}的进度`} style={[ui.action, { backgroundColor: p.accentSoft }]} onPress={() => void accept(c)}><Text style={{ color: p.accent }}>跳转</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`忽略${c.deviceName}的进度`} style={ui.action} onPress={() => ignore(c)}><Text style={{ color: p.textMuted }}>忽略</Text></Pressable>
      </View>)}</ScrollView>
    </Glass> : null}
  </View>;
}

const ui = StyleSheet.create({
  banner: { position: 'absolute', zIndex: 49, borderRadius: 24, paddingVertical: 5, paddingLeft: 13, paddingRight: 5 },
  row: { flexDirection: 'row', gap: 6, alignItems: 'center', paddingVertical: 3 },
  action: { minHeight: isAndroid ? 48 : 44, paddingHorizontal: 12, borderRadius: 24, justifyContent: 'center', alignItems: 'center' },
});
