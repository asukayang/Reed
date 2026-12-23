import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Bookmark, EbookReaderProps, Locator, ReaderSettings, TxtEncoding } from '../core/types';
import ReaderContextMenu, { type ReaderMenuAnchor } from './ReaderContextMenu.web';
import { registerScrollCapture } from '../store/progress';
import './EbookReader.css';
import { chapterText, previewChapter, type ChapterInfo, type SectionHint } from '../core/chapter';
import { useJumpOrigin } from './useJumpOrigin.web';
import BookSearch from './BookSearch.web';
import { handoff, type Hit } from '../core/fulltext';

type TocEntry = { label: string; href: string; depth: number };
type Panel = 'toc' | 'bookmarks' | 'appearance' | null;
type ReaderLocator = Exclude<Locator, { kind: 'comic' }>;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const themes = [ ['paper', '素纸'], ['sepia', '暖羊皮'], ['sage', '松烟绿'], ['dark', '墨夜'] ] as const;
const logicalFonts = [ ['system', '系统字体'], ['sourceHan', '思源宋体'], ['wenKai', '霞鹜文楷'], ['serif', '宋体'], ['kai', '楷体'], ['sans', '黑体'] ] as const;
const turns = [['slide', '平移'], ['cover', '覆盖'], ['instant', '无动画']] as const;
const sameLocator = (a: Locator | null, b: Locator) => a?.kind === b.kind && (
  a.kind === 'epub' && b.kind === 'epub' ? a.cfi === b.cfi :
  a.kind === 'pdf' && b.kind === 'pdf' ? a.pageIndex === b.pageIndex :
  a.kind === 'txt' && b.kind === 'txt' ? a.utf16Offset === b.utf16Offset
    && a.encoding === b.encoding && a.textVersion === b.textVersion : false
);
const isInput = (target: EventTarget | null) => target instanceof Element
  && !!target.closest('input,textarea,select,button,a,[contenteditable="true"],[role="dialog"]');

function EbookSession(props: EbookReaderProps) {
  const { book, manifest, settings, bookmarks } = props;
  const isPdf = book.format === 'pdf';
  const [pageCount, setPageCount] = useState(0);
  const [pageInput, setPageInput] = useState('');
  const [pdfZoom, setPdfZoom] = useState(1);
  const latest = useRef(props);
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const instanceId = useId();
  const session = useMemo(() => ({
    channel: instanceId,
    bookId: book.id,
  }), [book.id, instanceId]);
  const opened = useRef<string | null>(null);
  const locator = useRef<ReaderLocator | null>(null);
  const [ready, setReady] = useState(false);
  const [canScroll, setCanScroll] = useState(false);
  const scrolling = canScroll && settings.layout === 'scrolled';
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [contextMenu, setContextMenu] = useState<(ReaderMenuAnchor & {selection: string}) | null>(null);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [tocHref, setTocHref] = useState<string | null>(null);
  const currentItem = useRef<HTMLButtonElement>(null);
  const [chapter, setChapter] = useState('');
  const [info, setInfo] = useState<ChapterInfo | null>(null);
  const [sections, setSections] = useState<SectionHint[]>([]);
  const [whole, setWhole] = useState(false);
  const [origin, remember] = useJumpOrigin<ReaderLocator>();
  const [find,setFind]=useState<{seed:string;hit:Hit|null}|null>(null);
  const [findError,setFindError]=useState('');
  const findOrigin=useRef<ReaderLocator|null>(null);
  const browsing=useRef(false);
  const finding=useRef(false);
  const [incoming]=useState(()=>handoff.target?.bookId===book.id?handoff.target:null);
  const [percentage, setPercentage] = useState(props.initialProgress?.percentage ?? 0);
  const [currentLocator, setCurrentLocator] = useState<ReaderLocator | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubRef = useRef<number | null>(null);
  const selection = useRef(false);
  const panelRef = useRef<Panel>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captureId = useRef(0);
  const pendingCapture = useRef<{id:number; promise:Promise<void>; done:()=>void}|null>(null);

  const send = useCallback((type: string, payload: Record<string, unknown> = {}) => {
    frame.current?.contentWindow?.postMessage({ ...session, type, ...payload }, window.location.origin);
  }, [session]);
  const manual=useCallback(()=>{
    if(!finding.current)browsing.current=false;
    latest.current.onNavigationIntent?.();
  },[]);
  const pickHit=useCallback((hit:Hit)=>{
    setFindError('');send('find-hit',{hit});
  },[send]);
  const startFind=useCallback((seed='',hit:Hit|null=null)=>{
    if(!locator.current)return;
    latest.current.onNavigationIntent?.();
    if(!finding.current)findOrigin.current=locator.current;
    browsing.current=finding.current=true;
    remember(null);setContextMenu(null);setPanel(null);setFindError('');setFind({seed,hit});
  },[remember]);
  const closeFind=(restore=false)=>{
    finding.current=false;setFind(null);send('find-clear');
    if(restore&&findOrigin.current)send('goTo',{locator:findOrigin.current});
    setVisible(false);
  };
  useEffect(()=>{
    if(incoming && ready && currentLocator && handoff.target===incoming){
      handoff.target=null;startFind(incoming.query,incoming.hit);
    }
  },[incoming,ready,currentLocator,startFind]);
  useEffect(()=>{
    if(!find?.hit)return;
    send('find-hit',{hit:find.hit});
  },[find,send]);

  const showTools = useCallback(() => {
    setVisible(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!panelRef.current && !selection.current && !window.getSelection()?.toString()
        && !isInput(document.activeElement)) setVisible(false);
    }, 3200);
  }, []);

  const capturePosition = useCallback(() => {
    if (!scrolling||!ready||!frame.current?.contentWindow) return Promise.resolve();
    if (pendingCapture.current) return pendingCapture.current.promise;
    const id=++captureId.current;
    let finish!:()=>void;
    const promise=new Promise<void>(resolve=>{finish=resolve;});
    const done=()=>{if(pendingCapture.current?.id===id)pendingCapture.current=null;clearTimeout(timeout);finish();};
    const timeout=setTimeout(done,800);
    pendingCapture.current={id,promise,done};
    send('capture-scroll',{id});
    return promise;
  },[ready,scrolling,send]);
  useEffect(()=>scrolling&&ready?registerScrollCapture(capturePosition):undefined,[scrolling,ready,capturePosition]);

  const back = useCallback(() => { void capturePosition().then(()=>latest.current.onBack()); },[capturePosition]);

  const toggleBookmark = useCallback(() => {
    void capturePosition().then(()=>{if (locator.current) latest.current.onToggleBookmark(locator.current, undefined);});
  }, [capturePosition]);

  const navigate = useCallback((direction: 'previous' | 'next', spatial = false) => {
    if (panelRef.current || selection.current || window.getSelection()?.toString()) return;
    manual();send('navigate', { direction, spatial });
  }, [send,manual]);

  const handleKey = useCallback((key: string, shiftKey: boolean) => {
    if (contextMenu) {
      if (key === 'Escape') setContextMenu(null);
      return;
    }
    if (key === 'Escape') {
      if (panelRef.current) setPanel(null);
      else if (document.fullscreenElement) void document.exitFullscreen();
      else void capturePosition().then(()=>(latest.current.onEscape ?? latest.current.onBack)());
      return;
    }
    if (panelRef.current || selection.current || window.getSelection()?.toString()) return;
    switch (key.toLowerCase()) {
      case 'arrowleft': case 'a': navigate('previous', true); break;
      case 'arrowright': case 'd': navigate('next', true); break;
      case ' ': navigate(shiftKey ? 'previous' : 'next'); break;
      case 't': setPanel('toc'); showTools(); break;
      case 'b': toggleBookmark(); break;
    }
  }, [capturePosition, contextMenu, navigate, showTools, toggleBookmark]);
  const handlers = useRef({ handleKey, showTools });
  useLayoutEffect(() => {
    latest.current = props;
    panelRef.current = panel;
    handlers.current = { handleKey, showTools };
  });

  const open = useCallback(() => {
    if (opened.current === session.channel) return;
    opened.current = session.channel;
    const current = latest.current;
    const progress = current.initialProgress;
    const initial = progress?.bookId === session.bookId && progress.locator.kind !== 'comic' ? progress.locator : null;
    locator.current = initial;
    setCurrentLocator(initial);
    send('open', { manifest: current.manifest, locator: initial, settings: current.settings });
  }, [send, session]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.channel !== session.channel
        || event.data?.bookId !== session.bookId || latest.current.book.id !== session.bookId) return;
      const message = event.data;
      switch (message.type) {
        case 'scroll-captured': {
          const pending=pendingCapture.current;
          if(event.origin===window.location.origin&&pending&&pending.id===message.id)pending.done();
          break;
        }
        case 'context-menu': {
          const rect = frame.current?.getBoundingClientRect();
          if (event.origin !== window.location.origin || panelRef.current || !rect
            || !Number.isFinite(message.x) || !Number.isFinite(message.y)) return;
          setContextMenu({x:rect.left+message.x,y:rect.top+message.y,selection:typeof message.selection==='string'?message.selection:''});
          break;
        }
        case 'boot': open(); break;
        case 'password': setReady(true); break;
        case 'navigation-intent': manual(); break;
        case 'find-error': setFindError(String(message.message));break;
        case 'find-key':
          window.dispatchEvent(new KeyboardEvent('keydown',{key:message.key,ctrlKey:message.key!=='F3',shiftKey:message.shiftKey,cancelable:true}));break;
        case 'chapter-hints': {
          setSections(items => items.map((item, i) => i === message.slot ? { ...item, hints: message.hints } : item));
          break;
        }
        case 'ready':
          setSections(message.sections ?? []);
          setToc(Array.isArray(message.toc) ? message.toc : []); setPageCount(message.pages ?? 0); setCanScroll(message.canScroll===true); setReady(true); break;
        case 'zoom': setPdfZoom(message.zoom); break;
        case 'toc-position':
          if (locator.current?.kind === 'pdf' && locator.current.pageIndex === message.pageIndex)
            setTocHref(message.href ?? null);
          break;
        case 'relocate': {
          const at = message.locator as ReaderLocator;
          if (!at || at.kind !== 'epub' && at.kind !== 'txt' && at.kind !== 'pdf' || !Number.isFinite(message.percentage)) return;
          locator.current = at;
          setPercentage(clamp(message.percentage, 0, 1));
          setInfo(message.chapterInfo ?? null);
          setChapter(message.chapter || message.chapterInfo?.label || '');
          setTocHref(message.tocHref ?? null);
          setCurrentLocator(at);
          if (at.kind === 'pdf') setPageInput(String(at.pageIndex + 1));
          if(!browsing.current)latest.current.onProgress(at, clamp(message.percentage, 0, 1));
          break;
        }
        case 'error': setError(String(message.message)); latest.current.onError(String(message.message)); break;
        case 'edge': handlers.current.showTools(); break;
        case 'selection': selection.current = !!message.active; break;
        case 'gesture':
          if (!panelRef.current && !selection.current) {
            if (message.zone === 'center') setVisible(value => !value);
            else { manual(); send('navigate', { direction: message.zone, spatial: true }); }
          }
          break;
        case 'key':
          // Bubble iframe keys through the root too (native fullscreen / Esc priority).
          window.dispatchEvent(new KeyboardEvent('keydown', { key: message.key,
            shiftKey: !!message.shiftKey, bubbles: true, cancelable: true }));
          break;
      }
    };
    window.addEventListener('message', receive);
    send('ping');
    return () => {
      window.removeEventListener('message', receive);
      send('close');
      opened.current = null;
      pendingCapture.current?.done();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [session, send, open, manual]);

  useEffect(() => { if (ready) send('appearance', { settings }); }, [ready, settings, send]);
  const pageIndex = currentLocator?.kind === 'pdf' ? currentLocator.pageIndex : null;
  useEffect(() => {
    if (panel === 'toc' && pageIndex !== null && toc.length) send('toc-position');
  }, [panel, pageIndex, toc, send]);
  const activeIndex = panel !== 'toc' ? -1 : tocHref != null ? toc.findIndex(item => item.href === tocHref)
    : !isPdf && chapter ? toc.findIndex(item => item.label === chapter) : -1;
  useLayoutEffect(() => {
    currentItem.current?.scrollIntoView({ block: 'center' });
  }, [activeIndex]);
  useEffect(() => { send('interaction', { blocked: !!panel }); }, [panel, ready, send]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if(!event.defaultPrevented && (event.ctrlKey&&event.key.toLowerCase()==='f'||event.key==='F3')){
        event.preventDefault();startFind();return;
      }
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key !== 'Escape' && isInput(event.target)) return;
      if (!['ArrowLeft', 'ArrowRight', 'a', 'A', 'd', 'D', ' ', 't', 'T', 'b', 'B', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      handlers.current.handleKey(event.key, event.shiftKey);
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [startFind]);

  const change = (patch: Partial<ReaderSettings>) => latest.current.onSettingsChange(patch);
  const openPanel = (value: Panel) => { setPanel(current => current === value ? null : value); showTools(); };
  const jumpTo = (action: string, data: Record<string, unknown>) => {
    manual();
    remember(locator.current);
    send(action, data);
    showTools();
  };
  const jump = (at: Locator) => {
    if (at.kind === 'txt' && at.encoding !== manifest.textIndex?.encoding) {
      if (props.onEncodingChange) {
        props.onEncodingChange(at.encoding, at);
        setPanel(null);
      } else props.onError('请先切换为该书签的文本编码，再跳转');
      return;
    }
    if (at.kind !== 'comic') { jumpTo('goTo', { locator: at }); setPanel(null); }
  };
  const local = info && !whole ? info : null;
  const ratio = scrub === null ? local?.ratio ?? percentage : scrub / 1000;
  const percent = `${Math.round(ratio * 100)}%`;
  const cancelSeek = () => { scrubRef.current = null; setScrub(null); };
  const commitSeek = () => {
    if (scrubRef.current !== null) jumpTo(local ? 'chapter' : 'seek', { percentage: scrubRef.current / 1000 });
    cancelSeek();
  };
  const marks = bookmarks.filter(mark => mark.bookId === book.id && mark.locator.kind !== 'comic');
  const marked = marks.some(mark => sameLocator(currentLocator, mark.locator));
  const toolsVisible = visible || !!panel || scrub !== null;
  const frameURL = `${isPdf ? '/pdf' : '/reader'}/index.html?channel=${encodeURIComponent(session.channel)}&bookId=${encodeURIComponent(book.id)}`;
  const bookmarkTitle = (mark: Bookmark, i: number) => mark.excerpt || mark.note || `书签 ${i + 1}`;
  const copySelection = async (text: string) => {
    try { await navigator.clipboard.writeText(text); }
    catch { latest.current.onError('无法复制文本，请用 Ctrl+C 复制选区'); }
  };

  return <div ref={host} className={`ebook-reader${find?' finding':''}`} data-reader-theme={settings.theme}
    onContextMenu={event=>{
      if (isInput(event.target)) return;
      event.preventDefault();
      if (ready&&!panel&&!error) setContextMenu({x:event.clientX,y:event.clientY,selection:window.getSelection()?.toString()??''});
    }}
    onMouseMove={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientY - rect.top < 40 || rect.bottom - event.clientY < 40) showTools();
    }}>
    {find&&<BookSearch key={find.seed} seed={find.seed} target={find.hit} frame={frame} onPick={pickHit} error={findError}
      close={()=>closeFind()} restore={()=>closeFind(true)} clear={()=>{send('find-clear');setFindError('');}}/>}
    <iframe key={session.channel} ref={frame} src={frameURL} className="ebook-frame"
      title={book.title} sandbox="allow-scripts allow-same-origin" onLoad={open} />
    <div className="ebook-micro ebook-micro-top" aria-hidden="true">{book.title}</div>
    <div className="ebook-micro ebook-micro-bottom" aria-hidden="true"><span>{chapter}</span><span>{info && `${chapterText(info)} · `}{Math.round(percentage * 100)}%</span></div>
    {!ready && !error ? <div className="ebook-status" role="status">正在打开…</div> : null}
    {error ? <div className="ebook-status ebook-error" role="alert">{error}<button onClick={props.onBack}>返回书架</button></div> : null}

    <header className={`ebook-toolbar ebook-toolbar-top ${toolsVisible ? 'is-visible' : ''}`}
      aria-hidden={!toolsVisible} inert={!toolsVisible} onPointerDown={event => event.stopPropagation()} onFocus={showTools}>
      <button onClick={back} title="返回书架" aria-label="返回书架">← <span>书架</span></button>
      <button onClick={() => openPanel('toc')} aria-expanded={panel === 'toc'}>☰ <span>目录</span></button>
      <button disabled={!currentLocator} aria-label="全文搜索" title="全文搜索 (Ctrl+F)" onClick={()=>startFind()}>搜索</button>
      <div className="ebook-heading"><strong>{book.title}</strong><span>{chapter}</span></div>
      {isPdf ? <div className="pdf-zoom-controls"><button title="缩小（Ctrl＋滚轮）" aria-label="缩小 PDF" onClick={() => send('zoom', { value: pdfZoom - .25 })}>−</button><button title="适合页面" onClick={() => send('zoom', { value: 1 })}>{Math.round(pdfZoom * 100)}%</button><button aria-label="放大 PDF" onClick={() => send('zoom', { value: pdfZoom + .25 })}>＋</button></div> : <select aria-label="页面布局" disabled={!ready} value={!canScroll&&settings.layout==='scrolled'?'auto':settings.layout} onChange={event => change({ layout: event.target.value as ReaderSettings['layout'] })}>
        <option value="auto">自动布局</option><option value="single">单页</option><option value="double">双页</option>{canScroll?<option value="scrolled">连续滚动</option>:null}
      </select>}
      <button disabled={!ready} onClick={toggleBookmark} aria-label={marked ? '移除当前书签' : '添加当前书签'} aria-pressed={marked} title="当前位置书签 (B)">{marked ? '★' : '☆'}</button>
      <button onClick={() => openPanel('bookmarks')} aria-expanded={panel === 'bookmarks'}>书签</button>
      <button onClick={() => openPanel('appearance')} aria-expanded={panel === 'appearance'}>{isPdf ? '◐ 主题' : <>Aa <span>排版</span></>}</button>
    </header>

    {origin && currentLocator && !sameLocator(currentLocator, origin) && !panel && !contextMenu && scrub === null &&
      <button className="pr-return" onClick={() => { props.onNavigationIntent?.(); send('goTo', { locator: origin }); remember(null); }}>↩ 返回原位置</button>}
    <footer className={`ebook-toolbar ebook-toolbar-bottom ${toolsVisible ? 'is-visible' : ''}`}
      aria-hidden={!toolsVisible} inert={!toolsVisible} onFocus={showTools}>
      {info && <button disabled={!info.previous} onClick={() => jumpTo('chapter', { direction: 'previous' })}>上一章</button>}
      <button disabled={!ready} onClick={() => navigate('previous')} aria-label="上一页">← <span>上一页</span></button>
      {info && scrub !== null && <output className="ebook-preview">{local ? `${info.label} · ${chapterText(info, ratio)}` : `${previewChapter(sections, ratio)} · ${percent}`}</output>}
      <input className="ebook-progress" type="range" aria-label="阅读进度" min="0" max="1000" step="1"
        disabled={!ready} value={scrub ?? Math.round(ratio * 1000)}
        onChange={event => { manual(); const value = Number(event.target.value); scrubRef.current = value; setScrub(value); }}
        onPointerCancel={cancelSeek} onPointerUp={commitSeek} onKeyUp={commitSeek} onBlur={commitSeek} />
      {info ? <button className="ebook-scope" aria-label={local ? '切换到全书进度' : '切换到本章进度'} disabled={scrub !== null}
        onClick={() => setWhole(!whole)}>{local ? (info.pages ? `本章 ${chapterText(info, ratio)} · ${percent}` : chapterText(info, ratio)) : `全书 ${percent}`} ⇄</button>
        : <output className="ebook-percent">{percent}</output>}
      {isPdf ? <form className="pdf-page-jump" onSubmit={event => { event.preventDefault(); const value = Number(pageInput); if (Number.isInteger(value) && value >= 1 && value <= pageCount) jumpTo('goTo', { locator: { kind: 'pdf', pageIndex: value - 1 } }); else setPageInput(currentLocator?.kind === 'pdf' ? String(currentLocator.pageIndex + 1) : '1'); }}><input type="number" aria-label="PDF 页码" min={1} max={pageCount} value={pageInput} onChange={event => setPageInput(event.target.value)} /><span>/ {pageCount}</span><button type="submit">跳转</button></form> : null}
      <button disabled={!ready} onClick={() => navigate('next')}><span>下一页</span> →</button>
      {info && <button disabled={!info.next} onClick={() => jumpTo('chapter', { direction: 'next' })}>下一章</button>}
    </footer>

    {contextMenu ? <ReaderContextMenu anchor={contextMenu} onClose={()=>setContextMenu(null)} groups={contextMenu.selection.trim() ? [
      [{label:'复制选中文字',run:()=>void copySelection(contextMenu.selection)},
       {label:'搜索全文',run:()=>startFind(contextMenu.selection.trim())}],
    ] : [
      [{label:'上一页',run:()=>navigate('previous'),disabled:!ready||(isPdf&&currentLocator?.kind==='pdf'&&currentLocator.pageIndex===0)},
        {label:'下一页',run:()=>navigate('next'),disabled:!ready||(isPdf&&currentLocator?.kind==='pdf'&&currentLocator.pageIndex===pageCount-1)}],
      [{label:marked?'移除当前书签':'添加当前书签',run:toggleBookmark,disabled:!currentLocator},
        {label:'目录',run:()=>openPanel('toc'),disabled:!ready}],
      isPdf ? [{label:'缩小',run:()=>send('zoom',{value:pdfZoom-.25})},{label:'放大',run:()=>send('zoom',{value:pdfZoom+.25})},{label:'适合页面',run:()=>send('zoom',{value:1})}]
        : [{label:'排版',run:()=>openPanel('appearance')}],
    ]}/> : null}

    {panel ? <div className="ebook-backdrop" onClick={() => setPanel(null)}>
      <section className={`ebook-panel ${panel === 'appearance' ? 'ebook-appearance' : 'ebook-drawer'}`} role="dialog"
        aria-modal="true" aria-label={panel === 'appearance' ? '排版设置' : panel === 'toc' ? '目录' : '书签'}
        onClick={event => event.stopPropagation()} onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setPanel(null); }
        }}>
        <div className="ebook-panel-header"><h2>{panel === 'appearance' ? '排版' : panel === 'toc' ? '目录' : '书签'}</h2>
          <button onClick={() => setPanel(null)} aria-label="关闭浮层" autoFocus>×</button></div>
        {panel === 'toc' || panel === 'bookmarks' ? <>
          <div className="ebook-tabs"><button aria-pressed={panel === 'toc'} onClick={() => setPanel('toc')}>目录</button>
            <button aria-pressed={panel === 'bookmarks'} onClick={() => setPanel('bookmarks')}>书签 · {marks.length}</button></div>
          <div className="ebook-panel-scroll">
            {panel === 'toc' ? toc.length ? toc.map((item, i) => <button className="ebook-toc-item" key={`${item.href}-${i}`}
              ref={i === activeIndex ? currentItem : undefined} aria-current={i === activeIndex ? 'location' : undefined}
              style={{ paddingInlineStart: 18 + Math.min(item.depth, 6) * 16 }} onClick={() => { jumpTo('toc', { href: item.href }); setPanel(null); }}>
              {item.label || `章节 ${i + 1}`}{i === activeIndex && <small>正在读</small>}</button>) : <p className="ebook-empty">暂无目录</p>
              : marks.length ? marks.map((mark, i) => <div className="ebook-bookmark" key={mark.id}>
                <button className="ebook-bookmark-jump" onClick={() => jump(mark.locator)}><span>{bookmarkTitle(mark, i)}</span>
                  <small>{mark.locator.kind === 'txt' ? `${mark.locator.encoding.toUpperCase()} · 字符 ${mark.locator.utf16Offset}` : mark.locator.kind === 'pdf' ? `PDF · 第 ${mark.locator.pageIndex + 1} 页` : 'EPUB 定位'}</small></button>
                <button aria-label={`移除${bookmarkTitle(mark, i)}`} onClick={() => props.onToggleBookmark(mark.locator)}>×</button>
              </div>) : <p className="ebook-empty">还没有书签，按 B 收藏当前位置</p>}
          </div>
        </> : <div className="ebook-settings">
          <fieldset><legend>阅读主题</legend><div className="ebook-theme-options">{themes.map(([theme, label]) =>
            <button key={theme} className={`ebook-theme ebook-theme-${theme}`} aria-pressed={!settings.followSystemTheme && settings.theme === theme}
              onClick={() => change({ theme, followSystemTheme:false })}><span />{label}</button>)}</div>
            <label><input type="checkbox" checked={!!settings.followSystemTheme} onChange={event => change({ followSystemTheme:event.target.checked })} /> 跟随系统</label></fieldset>
          {isPdf ? <p className="ebook-empty">PDF 保留原始版式。滚轮翻页，Ctrl＋滚轮缩放，放大后拖动画面。</p> : <>
          {canScroll && !scrolling && <fieldset><legend>翻页效果</legend><div className="ebook-segmented">{turns.map(([turnMode, label]) =>
            <button key={turnMode} aria-pressed={(settings.turnMode ?? 'instant') === turnMode} onClick={() => change({ turnMode })}>{label}</button>)}</div></fieldset>}
          <fieldset><legend>正文字体</legend><div className="ebook-segmented">{logicalFonts.map(([fontFamily, label]) =>
            <button key={fontFamily} aria-pressed={settings.fontFamily === fontFamily} onClick={() => change({ fontFamily })}>{label}</button>)}</div></fieldset>
          <label className="ebook-encoding">字体加粗<input type="checkbox" checked={!!settings.fontBold} onChange={event => change({fontBold:event.target.checked})} /></label>
          <label className="ebook-slider-label">字号 <output>{settings.fontSize} px</output>
            <input type="range" min="14" max="28" step="1" value={settings.fontSize} onChange={event => change({ fontSize: Number(event.target.value) })} /></label>
          <label className="ebook-slider-label">行高 <output>{settings.lineHeight.toFixed(2)}</output>
            <input type="range" min="1.5" max="2.2" step="0.05" value={settings.lineHeight} onChange={event => change({ lineHeight: Number(event.target.value) })} /></label>
          {manifest.textIndex ? <label className="ebook-encoding">文本编码<select aria-label="文本编码" value={manifest.textIndex.encoding}
            disabled={!props.onEncodingChange} onChange={event => props.onEncodingChange?.(event.target.value as TxtEncoding)}>
            <option value="utf-8">UTF-8</option><option value="gb18030">GB18030</option><option value="big5">Big5</option>
            <option value="utf-16le">UTF-16LE</option><option value="utf-16be">UTF-16BE</option>
          </select></label> : null}</>}
        </div>}
      </section>
    </div> : null}
  </div>;
}

export default function EbookReader(props: EbookReaderProps) {
  // A book/encoding switch is a new bridge lifetime, not a reset effect on a live frame.
  return <EbookSession key={`${props.book.id}:${props.manifest.resourceBaseUrl}:${props.manifest.textIndex?.encoding ?? 'epub'}`} {...props} />;
}
