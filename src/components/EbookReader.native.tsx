import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import { AppState, BackHandler, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';
import { ensureReaderResources, getReaderAssetUrl, getReaderDevelopmentRevision } from '../adapters/platform.native';
import { progressWriter, registerScrollCapture } from '../store/progress';
import { reopeningLocator, startRevisionPolling } from '../core/reader-development';
import type { EbookReaderProps, Locator, ReaderSettings } from '../core/types';
import { isAndroid, nativePalette } from '../theme/native';
import { EbookAppearanceSheet } from './ebook/EbookAppearanceSheet.native';
import { EbookContentsSheet } from './ebook/EbookContentsSheet.native';
import { EbookControls } from './ebook/EbookControls.native';
import { BookSearch, useBookSearch } from './ebook/BookSearch.native';
import { ReturnPosition } from './ReaderActions.native';
import { ReaderBackEdge } from './ReaderBackEdge.native';
import { ReaderSurface } from './ebook/ReaderSurface.native';
import { EbookPageJumpSheet, EbookPdfPasswordOverlay, EbookStatusOverlay } from './ebook/EbookOverlays.native';
import {
  AUTO_HIDE_MS,
  chapterText,
  type ChapterInfo,
  type SectionHint,
  asRecord,
  clamp,
  isFiniteNumber,
  sameLocator,
  toLocator,
  toToc,
  type EbookPanel,
  type PasswordState,
  type ReaderLocator,
  type TocEntry,
} from './ebook/EbookTypes.native';

const newChannel = () => `rn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function EbookSession(props: EbookReaderProps) {
  const { book, manifest, settings, bookmarks, onSettingsChange, onEncodingChange, onToggleBookmark, onBack, onError } = props;
  const insets = useSafeAreaInsets();
  const isPdf = book.format === 'pdf';
  // 开发机上的引擎更新靠换 channel 重开：旧页面晚到的消息因 channel 不符被丢弃。
  const [channel, setChannel] = useState(newChannel);
  const session = useMemo(() => ({ channel, bookId: book.id }), [channel, book.id]);
  const webView = useRef<ComponentRef<typeof WebView> | null>(null);
  // 渲染期同步指向最新回调，异步消息处理不拿到陈旧闭包。
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });

  const [ready, setReady] = useState(false);
  const [canScroll, setCanScroll] = useState(false);
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(false);
  const [panel, setPanel] = useState<EbookPanel>(null);
  const [pageJumpOpen, setPageJumpOpen] = useState(false);
  const [passwordState, setPasswordState] = useState<PasswordState>('none');
  const [passwordAttempt, setPasswordAttempt] = useState(0);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [chapter, setChapter] = useState('');
  const [info, setInfo] = useState<ChapterInfo | null>(null);
  const [sections, setSections] = useState<SectionHint[]>([]);
  const [origin, setOrigin] = useState<ReaderLocator | null>(null);
  useEffect(() => {
    if (!origin) return;
    const timeout = setTimeout(() => setOrigin(null), 6500);
    return () => clearTimeout(timeout);
  }, [origin]);
  const [tocHref, setTocHref] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pdfZoom, setPdfZoom] = useState(1);
  const [percentage, setPercentage] = useState(props.initialProgress?.percentage ?? 0);
  const [current, setCurrent] = useState<ReaderLocator | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [autoHideTick, setAutoHideTick] = useState(0);

  // 引擎最近上报的位置，重开引擎时从这里继续，不回到开书位置。
  const currentRef = useRef<ReaderLocator | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const p = nativePalette(settings.theme);

  const opened = useRef<string | null>(null);
  const panelRef = useRef<EbookPanel>(null);
  const pageJumpRef = useRef(false);
  const blockedRef = useRef(false);
  const selectionRef = useRef(false);
  const scrubbingRef = useRef(false);
  const passwordStateRef = useRef<PasswordState>('none');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 连续滚动离开前先让引擎停住并报告规范位置，协议同 web：capture-scroll(id) → scroll-captured(id)。
  const captureId = useRef(0);
  const pendingCapture = useRef<{ id: number; promise: Promise<void>; done: () => void } | null>(null);
  const scrolling = canScroll && settings.turnMode === 'scrolled';

  const send = useCallback(
    (type: string, payload: Record<string, unknown> = {}) => {
      if (type === 'navigate' || type === 'goTo' || type === 'seek' || type === 'toc' || type === 'chapter' || type === 'find-hit') {
        latest.current.onNavigationIntent?.();
      }
      // host-bridge 的 __PURE_READER_RECEIVE__ 接收对象；会话标识随每条命令带过去，接收侧同样核对。
      webView.current?.injectJavaScript(
        `window.__PURE_READER_RECEIVE__&&window.__PURE_READER_RECEIVE__(${JSON.stringify({ ...session, type, ...payload })});true;`,
      );
    },
    [session],
  );

  const search = useBookSearch(book.id, ready, current, send);
  const searchRef = useRef(search);
  useLayoutEffect(() => { searchRef.current = search; });
  const compactSearch = !!search.state && !search.state.expanded;
  useEffect(() => {
    // The search sheet handles its own back event through Modal.onRequestClose.
    if (!isAndroid || !compactSearch) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      searchRef.current.close();
      return true;
    });
    return () => back.remove();
  }, [compactSearch]);
  const receiveSearch = search.receive;
  const acceptTarget = search.acceptTarget;
  const interactionBlocked = !!panel || pageJumpOpen || passwordState !== 'none' || !!search.state?.expanded;
  const jump = useCallback((type: string, payload: Record<string, unknown>) => {
    setOrigin(currentRef.current);
    send(type, payload);
  }, [send]);
  const autoHidePaused = interactionBlocked || selecting || scrubbing;

  const bumpAutoHide = useCallback(() => {
    setAutoHideTick(value => value + 1);
  }, []);

  const showTools = useCallback(() => {
    setVisible(true);
    setAutoHideTick(value => value + 1);
  }, []);

  useEffect(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (!visible || autoHidePaused) return;
    timer.current = setTimeout(() => {
      if (!blockedRef.current && !selectionRef.current && !scrubbingRef.current) {
        setVisible(false);
      }
    }, AUTO_HIDE_MS);
    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [visible, autoHidePaused, autoHideTick]);

  const capturePosition = useCallback((): Promise<void> => {
    if (!scrolling || !ready) return Promise.resolve();
    if (pendingCapture.current) return pendingCapture.current.promise;
    const id = ++captureId.current;
    let finish!: () => void;
    const promise = new Promise<void>(resolve => {
      finish = resolve;
    });
    const done = () => {
      if (pendingCapture.current?.id === id) pendingCapture.current = null;
      clearTimeout(timeout);
      finish();
    };
    // 引擎不回应（切后台、会话已关）时最多等 800ms，不阻塞保存。
    const timeout = setTimeout(done, 800);
    pendingCapture.current = { id, promise, done };
    send('capture-scroll', { id });
    return promise;
  }, [ready, scrolling, send]);

  useEffect(() => (scrolling && ready ? registerScrollCapture(capturePosition) : undefined), [scrolling, ready, capturePosition]);
  const captureRef = useRef(capturePosition);
  useLayoutEffect(() => {
    captureRef.current = capturePosition;
  });

  const open = useCallback(() => {
    if (opened.current === channel) return;
    opened.current = channel;
    const { initialProgress, manifest: activeManifest, settings: activeSettings } = latest.current;
    const initial = reopeningLocator(currentRef.current, initialProgress, book.id);
    send('open', { manifest: activeManifest, locator: initial, settings: activeSettings });
  }, [book.id, channel, send]);

  const reloadEngine = useCallback(async () => {
    // 先拿到滚动位置并落盘，再换 channel；书、最近位置、排版设置都沿用。
    try {
      await captureRef.current();
    } catch {
      /* 位置仍由最近上报的 locator 保留 */
    }
    await progressWriter.flush().catch(() => {});
    if (!mounted.current) return;
    passwordStateRef.current = 'none';
    setPasswordState('none');
    setPageJumpOpen(false);
    setReady(false);
    setCanScroll(false);
    setError('');
    setChannel(newChannel());
  }, []);

  useEffect(() => {
    if (!__DEV__) return;
    // 阅读引擎不走 Fast Refresh：页面存在且应用在前台时约每秒看一次开发机版本。
    let active = AppState.currentState === 'active';
    const subscription = AppState.addEventListener('change', state => {
      active = state === 'active';
    });
    const stop = startRevisionPolling({
      fetchRevision: getReaderDevelopmentRevision,
      isActive: () => active,
      onChange: reloadEngine,
    });
    return () => {
      subscription.remove();
      stop();
    };
  }, [reloadEngine]);

  const retried = useRef(false);
  const recoverPage = useCallback((message: string) => {
    if (retried.current) {
      setError(message);
      return;
    }
    retried.current = true;
    void ensureReaderResources().then(reloadEngine).catch(() => {
      if (mounted.current) setError(message);
    });
  }, [reloadEngine]);

  useEffect(() => {
    if (ready || error || passwordState !== 'none') return;
    const timeout = setTimeout(() => recoverPage('阅读页面启动超时，请返回书架重试'), 20000);
    return () => clearTimeout(timeout);
  }, [channel, ready, error, passwordState, recoverPage]);

  const receiveRef = useRef<((data: string) => void) | null>(null);
  useEffect(() => {
    const receive = (data: string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const message = asRecord(parsed);
      // 会话过期（旧 WebView 晚到）或书籍不符的消息一律丢弃。
      if (!message || message.channel !== channel || message.bookId !== book.id || latest.current.book.id !== book.id) return;
      switch (message.type) {
        case 'find-results':
        case 'find-error': receiveSearch(message); break;
        case 'boot':
          open();
          break;
        case 'scroll-captured': {
          const pending = pendingCapture.current;
          if (pending && pending.id === message.id) pending.done();
          break;
        }
        case 'password': {
          const nextState: Exclude<PasswordState, 'none'> = passwordStateRef.current === 'none' ? 'prompt' : 'retry';
          passwordStateRef.current = nextState;
          setPasswordState(nextState);
          setPasswordAttempt(count => count + 1);
          setReady(false);
          // 释放 WebView 内 form#password 输入框焦点，避免与原生密码抽屉抢占键盘。
          webView.current?.injectJavaScript(
            '(function(){var i=document.querySelector("#password input");if(i&&i.blur)i.blur();var e=document.activeElement;if(e&&e.blur)e.blur();})();true;',
          );
          break;
        }
        case 'ready':
          passwordStateRef.current = 'none';
          setPasswordState('none');
          setToc(toToc(message.toc));
          setSections(Array.isArray(message.sections) ? message.sections.filter(x => x && typeof x.label === 'string' && isFiniteNumber(x.start)) : []);
          setPageCount(isFiniteNumber(message.pages) ? message.pages : 0);
          setCanScroll(message.canScroll === true);
          setReady(true);
          if (latest.current.book.format === 'pdf') showTools();
          break;
        case 'zoom':
          if (isFiniteNumber(message.zoom)) setPdfZoom(message.zoom);
          break;
        case 'chapter-hints': {
          const { slot, hints } = message;
          if (isFiniteNumber(slot) && Array.isArray(hints) && hints.every(h => h && isFiniteNumber(h.start) && typeof h.label === 'string')) {
            setSections(prev => prev.map((section, i) => i === slot ? { ...section, hints } : section));
          }
          break;
        }
        case 'toc-position':
          if (currentRef.current?.kind === 'pdf' && currentRef.current.pageIndex === message.pageIndex)
            setTocHref(typeof message.href === 'string' ? message.href : null);
          break;
        case 'relocate': {
          const at = toLocator(message.locator);
          if (!at || !isFiniteNumber(message.percentage)) return;
          const value = clamp(message.percentage, 0, 1);
          currentRef.current = at;
          setPercentage(value);
          const item = asRecord(message.chapterInfo);
          const valid = item && isFiniteNumber(item.ratio) && isFiniteNumber(item.page) && isFiniteNumber(item.pages)
            ? { ratio: clamp(item.ratio, 0, 1), page: item.page, pages: item.pages,
            columns: isFiniteNumber(item.columns) ? item.columns : undefined,
            previous: item.previous === true, next: item.next === true, label: String(item.label ?? '') } : null;
          setInfo(valid);
          setChapter(typeof message.chapter === 'string' && message.chapter ? message.chapter : valid?.label ?? '');
          setTocHref(typeof message.tocHref === 'string' ? message.tocHref : null);
          setCurrent(at);
          latest.current.onProgress(at, value);
          acceptTarget(at);
          break;
        }
        case 'error':
          passwordStateRef.current = 'none';
          setPasswordState('none');
          setError(String(message.message));
          latest.current.onError(String(message.message));
          break;
        case 'selection': {
          const active = message.active === true;
          selectionRef.current = active;
          setSelecting(active);
          break;
        }
        // 原生没有鼠标边缘与右键：这两类消息只用来唤出工具栏。
        case 'edge':
        case 'context-menu':
          showTools();
          break;
        case 'gesture': {
          if (latest.current.book.format !== 'pdf' && !isAndroid) return;
          if (blockedRef.current || selectionRef.current) return;
          if (message.zone === 'center') {
            if (isAndroid && searchRef.current.state) {
              searchRef.current.close();
              setVisible(true);
            } else setVisible(value => !value);
            setAutoHideTick(value => value + 1);
          } else if (message.zone === 'previous' || message.zone === 'next') {
            setVisible(false);
            send('navigate', { direction: message.zone, spatial: true });
          }
          break;
        }
        case 'key':
          if (message.key === 'Escape') {
            if (isAndroid && searchRef.current.state) searchRef.current.close();
            else if (pageJumpRef.current) setPageJumpOpen(false);
            else if (panelRef.current) setPanel(null);
            else latest.current.onBack();
          }
          break;
      }
    };
    // 事件在 WebView 存续期间一直有效；组件重挂（channel 变化）才重建。
    receiveRef.current = receive;
    return () => {
      receiveRef.current = null;
    };
  }, [book.id, channel, open, send, showTools, receiveSearch, acceptTarget]);

  useEffect(() => {
    if (ready) send('appearance', { settings });
  }, [ready, settings, send]);

  useEffect(() => {
    panelRef.current = panel;
    pageJumpRef.current = pageJumpOpen;
    blockedRef.current = interactionBlocked;
    send('interaction', { blocked: interactionBlocked });
  }, [panel, pageJumpOpen, interactionBlocked, send]);

  useEffect(() => {
    const view = webView.current;
    return () => {
      // 卸载时释放引擎会话；用挂载时捕获的实例，清理阶段 ref 可能已解绑。
      view?.injectJavaScript(
        `window.__PURE_READER_RECEIVE__&&window.__PURE_READER_RECEIVE__(${JSON.stringify({ ...session, type: 'close' })});true;`,
      );
      opened.current = null;
      pendingCapture.current?.done();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [session]);

  const navigate = useCallback(
    (direction: 'previous' | 'next') => {
      if (blockedRef.current || selectionRef.current) return;
      send('navigate', { direction });
    },
    [send],
  );

  const toggleBookmark = useCallback(() => {
    if (current) onToggleBookmark(current, chapter || undefined);
  }, [chapter, current, onToggleBookmark]);

  const openPanel = useCallback(
    (value: Exclude<EbookPanel, null>) => {
      setPageJumpOpen(false);
      setPanel(prev => {
        if (value === 'toc' && (prev === 'toc' || prev === 'bookmarks')) return null;
        return prev === value ? null : value;
      });
      showTools();
    },
    [showTools],
  );

  useEffect(() => {
    if (panel === 'toc' && isPdf && ready && toc.length) send('toc-position');
  }, [panel, isPdf, ready, toc, send, current]);

  const jumpBookmark = useCallback(
    (at: Locator) => {
      if (at.kind === 'txt' && at.encoding !== manifest.textIndex?.encoding) {
        if (onEncodingChange) {
          onEncodingChange(at.encoding, at);
          setPanel(null);
        } else {
          onError('请先切换为该书签的文本编码，再跳转');
        }
        return;
      }
      if (at.kind !== 'comic') {
        jump('goTo', { locator: at });
        setPanel(null);
      }
    },
    [manifest.textIndex?.encoding, onEncodingChange, onError, jump],
  );

  const handleScrubChange = useCallback((active: boolean) => {
    scrubbingRef.current = active;
    setScrubbing(active);
  }, []);

  const handleSeek = useCallback(
    (ratio: number, withinChapter: boolean) => {
      jump(withinChapter ? 'chapter' : 'seek', { percentage: clamp(ratio, 0, 1) });
      bumpAutoHide();
    },
    [bumpAutoHide, jump],
  );

  const handleZoom = useCallback(
    (value: number) => {
      send('zoom', { value });
    },
    [send],
  );

  const submitPdfPassword = useCallback((value: string) => {
    passwordStateRef.current = 'submitting';
    setPasswordState('submitting');
    // public/pdf/engine.js 仅通过 DOM form#password.onsubmit 接收密码；直接派发 submit 事件触发 onsubmit，避免聚焦 WebView 或弹窗校验。
    webView.current?.injectJavaScript(
      `(function(){var f=document.querySelector('#password');var i=f&&f.querySelector('input');if(!f||!i)return;i.value=${JSON.stringify(value)};if(i.blur)i.blur();f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})();true;`,
    );
  }, []);

  const changeSettings = useCallback((patch: Partial<ReaderSettings>) => onSettingsChange(patch), [onSettingsChange]);

  const marks = useMemo(() => bookmarks.filter(mark => mark.bookId === book.id && mark.locator.kind !== 'comic'), [bookmarks, book.id]);
  const marked = useMemo(() => marks.some(mark => sameLocator(current, mark.locator)), [current, marks]);
  const currentPdfPage = current?.kind === 'pdf' ? current.pageIndex + 1 : 0;
  const toolsVisible = !search.state && (visible || !!panel || pageJumpOpen) && !error && passwordState === 'none';
  const showMicro = ready && !error && passwordState === 'none';
  const engineUrl = getReaderAssetUrl(`${isPdf ? 'pdf' : 'reader'}/index.html?channel=${encodeURIComponent(channel)}&bookId=${encodeURIComponent(book.id)}${isAndroid ? '&platform=android' : ''}`);
  const engineOrigin = useMemo(() => {
    try {
      return new URL(getReaderAssetUrl('')).origin;
    } catch {
      return '';
    }
  }, []);

  // 纸面延伸到屏幕边缘，正文与引擎视口避开刘海、底部横条和横屏左右安全区。
  return (
    <View style={[s.root, { backgroundColor: p.bg }]} accessibilityLabel={book.title}>
      <ReaderSurface
        enabled={!isAndroid && ready && !isPdf && !error && !interactionBlocked && !selecting && !scrubbing}
        onTap={() => { if (search.state) search.close(); setVisible(value => !value); bumpAutoHide(); }}
        onTurn={direction => { setVisible(false); navigate(direction); }}
        onScrollGesture={scrolling ? phase => send('scroll-gesture', { phase }) : undefined}
      >
      <View
        style={[
          s.body,
          { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right },
        ]}
      >
        <View style={s.viewport}>
          <WebView
            key={channel}
            ref={webView}
            source={{ uri: engineUrl }}
            scrollEnabled={isPdf || scrolling}
            bounces={false}
            allowsBackForwardNavigationGestures={false}
            style={[s.web, { backgroundColor: p.bg }]}
            originWhitelist={[engineOrigin, 'about:blank', 'blob:']}
            onShouldStartLoadWithRequest={request => {
              // 只限制顶层导航：书内链接不能把阅读宿主带离引擎来源；正文内层框架与 blob 不受限。
              if (!request.isTopFrame && request.url.startsWith(`blob:${engineOrigin}/`)) return true;
              return request.url.startsWith(`${engineOrigin}/`) || request.url === 'about:blank';
            }}
            onMessage={event => receiveRef.current?.(event.nativeEvent.data)}
            onLoadEnd={() => send('ping')}
            onError={event => {
              const message = `阅读页面加载失败：${event.nativeEvent.description}`;
              passwordStateRef.current = 'none';
              setPasswordState('none');
              recoverPage(message);
            }}
            onRenderProcessGone={isAndroid ? () => recoverPage('阅读页面进程已退出，请返回书架重试') : undefined}
            onHttpError={event => {
              const message = `阅读页面读取失败（HTTP ${event.nativeEvent.statusCode}）`;
              passwordStateRef.current = 'none';
              setPasswordState('none');
              setError(message);
              latest.current.onError(message);
            }}
          />

          {showMicro ? (
            <>
                <View style={[s.micro, s.microTop, toolsVisible && { top: 20, paddingHorizontal: 68 }]} pointerEvents="none">
                <Text style={[s.microText, { color: p.textMuted }]} numberOfLines={1}>
                  {book.title}
                </Text>
              </View>
              {!toolsVisible ? (
                <View style={[s.micro, s.microBottom]} pointerEvents="none">
                  <Text style={[s.microText, s.microChapter, { color: p.textMuted }]} numberOfLines={1}>
                    {isPdf ? book.title : chapter}
                  </Text>
                  <Text style={[s.microText, s.tabular, { color: p.textMuted }]}>{isPdf ? `${currentPdfPage} / ${pageCount}` :
                    `${info ? chapterText(info) + (info.pages ? '  ·  ' : '  全书 ') : ''}${Math.round(percentage * 100)}%`}</Text>
                </View>
              ) : null}
            </>
          ) : null}
        </View>
      </View>

      </ReaderSurface>
      {isPdf && !interactionBlocked && !selecting && !scrubbing && pdfZoom <= 1 && !error ? <ReaderBackEdge onBack={onBack} /> : null}
      {search.state && !error && <BookSearch p={p} search={search} bottom={insets.bottom+32} dark={settings.theme === 'dark'} />}
      {origin && !search.state && current && !sameLocator(origin, current) && !interactionBlocked && !error && !scrubbing && !selecting &&
        <ReturnPosition p={p} bottom={insets.bottom + (toolsVisible ? 190 : 45)} onPress={() => {
          send('goTo', { locator: origin }); setOrigin(null); setVisible(false);
        }} />}
      {!error && passwordState === 'none' ? (
        <EbookControls
          p={p}
          visible={toolsVisible}
          ready={ready}
          isPdf={isPdf}
          chapter={chapter}
          info={info}
          sections={sections}
          onChapter={direction => jump('chapter', { direction })}
          onSearch={() => { setOrigin(null); setVisible(false); search.open(); }}
          onOpenBookmarks={() => openPanel('bookmarks')}
          bookTitle={book.title}
          percentage={percentage}
          pageCount={pageCount}
          currentPdfPage={currentPdfPage}
          pdfZoom={pdfZoom}
          marked={marked}
          canBookmark={!!current}
          onBack={onBack}
          onToggleBookmark={toggleBookmark}
          onOpenContents={() => openPanel('toc')}
          onOpenAppearance={() => openPanel('appearance')}
          onNavigate={navigate}
          onSeek={handleSeek}
          onScrubChange={handleScrubChange}
          onZoom={handleZoom}
          onOpenPageJump={() => {
            setPanel(null);
            setPageJumpOpen(true);
            showTools();
          }}
          onInteract={bumpAutoHide}
        />
      ) : null}

      {error || (!ready && passwordState === 'none') ? (
        <EbookStatusOverlay p={p} bookTitle={book.title} error={error} onBack={onBack} />
      ) : null}

      {!error && passwordState !== 'none' ? (
        <EbookPdfPasswordOverlay
          p={p}
          theme={settings.theme}
          bookTitle={book.title}
          state={passwordState}
          attempt={passwordAttempt}
          onSubmit={submitPdfPassword}
          onCancel={onBack}
        />
      ) : null}

      {panel === 'appearance' ? (
        <EbookAppearanceSheet
          p={p}
          isPdf={isPdf}
          settings={settings}
          canScroll={canScroll}
          textEncoding={manifest.textIndex?.encoding ?? null}
          canChangeEncoding={!!onEncodingChange}
          onSettingsChange={changeSettings}
          onEncodingChange={onEncodingChange}
          onClose={() => setPanel(null)}
        />
      ) : null}

      {panel === 'toc' || panel === 'bookmarks' ? (
        <EbookContentsSheet
          p={p}
          theme={settings.theme}
          tab={panel}
          toc={toc}
          tocHref={tocHref}
          chapter={chapter}
          bookmarks={marks}
          onTabChange={next => setPanel(next)}
          onSelectToc={href => {
            jump('toc', { href });
            setPanel(null);
          }}
          onJumpBookmark={jumpBookmark}
          onRemoveBookmark={locator => onToggleBookmark(locator)}
          onClose={() => setPanel(null)}
        />
      ) : null}

      {pageJumpOpen && isPdf && ready && pageCount > 0 ? (
        <EbookPageJumpSheet
          p={p}
          theme={settings.theme}
          currentPage={currentPdfPage}
          pageCount={pageCount}
          onJump={targetPage => {
            jump('goTo', { locator: { kind: 'pdf', pageIndex: targetPage - 1 } });
            setPageJumpOpen(false);
            bumpAutoHide();
          }}
          onClose={() => setPageJumpOpen(false)}
        />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
  },
  body: {
    flex: 1,
  },
  viewport: {
    flex: 1,
    overflow: 'hidden',
  },
  web: {
    flex: 1,
  },
  micro: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  microTop: {
    top: 8,
    paddingHorizontal: 20,
  },
  microBottom: {
    bottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 18,
  },
  microChapter: {
    flex: 1,
  },
  microText: {
    fontSize: 11,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});

export default function EbookReader(props: EbookReaderProps) {
  // 书籍或编码切换是一条新的桥接生命周期，不在活着的引擎上做重置 effect。
  return <EbookSession key={`${props.book.id}:${props.manifest.resourceBaseUrl}:${props.manifest.textIndex?.encoding ?? 'epub'}`} {...props} />;
}
