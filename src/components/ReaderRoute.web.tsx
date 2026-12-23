import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import type { Bookmark, LocalProgress, Locator, ReaderManifest, TxtEncoding } from '../core/types';
import { desktop, desktopAvailable } from '../adapters/desktop';
import { useReaderStore } from '../store/reader';
import { captureActiveScroll, progressWriter } from '../store/progress';
import { useReadingSettings } from '../theme/appearance.web';
import { handoff } from '../core/fulltext';
import { autoResumeCandidate, DAV_EVENTS, locatorLabel, reachedTarget, sameLocator, type SyncCandidate } from '../core/webdav-types';
import EbookReader from './EbookReader.web';
import ComicReader from './ComicReader.web';
import { comicDirectionPatch, comicSettingsForBook } from '../core/comic';

export default function ReaderRoute(){
  const {id}=useLocalSearchParams<{id:string}>();
  const settings=useReadingSettings();
  const ready=useReaderStore(state=>state.ready);
  const error=useReaderStore(state=>state.error);
  const [manifest,setManifest]=useState<ReaderManifest|null>(null);
  const [bookmarks,setBookmarks]=useState<Bookmark[]>([]);
  const [initial,setInitial]=useState<LocalProgress|null>(null);
  const [loadError,setLoadError]=useState<{id:string;message:string}|null>(null);
  const [candidates,setCandidates]=useState<SyncCandidate[]|null>(null);
  const [readerKey,setReaderKey]=useState(0);
  const [comicModeOverride,setComicModeOverride]=useState<'webtoon'|null>(null);
  const [autoAccepting,setAutoAccepting]=useState(false);

  const suppressOpenReportRef=useRef(true);
  const lastReportedRef=useRef<Locator|null>(null);
  const pendingConfirmRef=useRef<{deviceId:string;sequence:number;locator:Locator;observed:Record<string,number>;automatic:boolean}|null>(null);
  const rollbackRef=useRef<{initial:LocalProgress|null;manifest:ReaderManifest|null;comicModeOverride:'webtoon'|null}|null>(null);
  const navigatedRef=useRef(false);
  const bookIdRef=useRef(id);
  const acceptingRef=useRef(false);
  const committingRef=useRef(false);
  const deferredReportRef=useRef<{locator:Locator;percentage:number}|null>(null);
  const navigationRevisionRef=useRef(0);
  // 用户已看到（正展示/刚接收）的候选：accept 时作为 observed 交给 complete，只解决已见到的并发分支。
  const seenCandidatesRef=useRef<SyncCandidate[]>([]);
  // 渲染期同步指向最新 accept（含最新 manifest），供异步候选回调取到非陈旧闭包。
  const acceptRef=useRef<((candidate:SyncCandidate,automatic?:boolean)=>Promise<boolean>)|null>(null);

  const rollbackJump=useCallback(()=>{
    const rb=rollbackRef.current;
    pendingConfirmRef.current=null;rollbackRef.current=null;acceptingRef.current=false;committingRef.current=false;deferredReportRef.current=null;setAutoAccepting(false);
    if(rb?.manifest){
      suppressOpenReportRef.current=true;lastReportedRef.current=null;
      setManifest(rb.manifest);setInitial(rb.initial);setComicModeOverride(rb.comicModeOverride);setReaderKey(k=>k+1);
    }
  },[]);

  const considerCandidates=useCallback((list:SyncCandidate[])=>{
    if(bookIdRef.current!==id||navigatedRef.current||acceptingRef.current)return;
    seenCandidatesRef.current=list;
    setCandidates(list);
    const auto=!navigatedRef.current?autoResumeCandidate(list):null;
    if(auto){
      // 唯一有效位置/正常因果接力：用户尚未翻页，自动走原 accept 流程，不弹候选按钮。
      setAutoAccepting(true);
      void acceptRef.current?.(auto,true).then(initiated=>{
        if(!initiated&&bookIdRef.current===id)setAutoAccepting(false);
      });
    }else{
      setAutoAccepting(false);
    }
  },[id]);

  useEffect(()=>{
    bookIdRef.current=id;
    let cancelled=false;
    let stopBookmarks:(()=>void)|undefined;
    let stopSync:(()=>void)|undefined;
    suppressOpenReportRef.current=true;lastReportedRef.current=null;pendingConfirmRef.current=null;rollbackRef.current=null;navigatedRef.current=false;acceptingRef.current=false;committingRef.current=false;deferredReportRef.current=null;seenCandidatesRef.current=[];
    if(handoff.target?.bookId===id)navigatedRef.current=true;
    // ensure_book 先核对缓存与远端内容：内容更新会返回不同 id，此时跳新书、不套旧进度。
    void (async()=>{
      try{
        const ensured=handoff.target?.bookId===id?await desktop.getBook(id):await desktop.ensureBook(id);
        if(cancelled)return;
        setCandidates(null);setComicModeOverride(null);setAutoAccepting(false);
        if(ensured.id!==id){
          const path=ensured.mediaType==='comic'?'/reader/comic/[id]':'/reader/ebook/[id]';
          router.replace({pathname:path,params:{id:ensured.id}});
          return;
        }
        await desktop.setActiveBook(id).catch(()=>{});
        // Opening an old image EPUB can promote it and translate its CFI bookmarks.
        // Read bookmarks after that transaction, never in parallel with it.
        const value=await desktop.manifest(id);
        if(cancelled)return;
        const marks=await desktop.bookmarks(id);
        if(cancelled)return;
        setInitial(value.book.progress);setBookmarks(marks);setLoadError(null);setManifest(value);
        // 后台针对本书立即拉取远端候选（非全库），不阻塞打开；未翻页时自动续读，否则只留后台下次再提示。
        void desktop.refreshBookSync(id).then(list=>{if(!cancelled)considerCandidates(list);}).catch(()=>{});
      }catch(e){if(!cancelled)setLoadError({id,message:String(e)});}
    })();
    if(desktopAvailable()){
      void import('@tauri-apps/api/event').then(async({listen})=>{
        const stopB=await listen(DAV_EVENTS.bookmarksChanged,()=>{if(cancelled)return;void desktop.bookmarks(id).then(list=>{if(!cancelled)setBookmarks(list);}).catch(()=>{});});
        const stopS=await listen(DAV_EVENTS.syncChanged,()=>{if(cancelled)return;void desktop.getSyncCandidates(id).then(list=>{if(!cancelled)considerCandidates(list);}).catch(()=>{});});
        if(cancelled){stopB();stopS();}else{stopBookmarks=stopB;stopSync=stopS;}
      }).catch(()=>{});
    }
    return()=>{
      cancelled=true;stopBookmarks?.();stopSync?.();
      // 离开阅读器时不再登记活跃书；返回书架由 onBack 显式清空。
      void progressWriter.flush().catch(e=>useReaderStore.setState({error:String(e)}));
    };
  },[id,considerCandidates]);

  const onProgress=useCallback((locator:Locator,percentage:number)=>{
    if(committingRef.current){deferredReportRef.current={locator,percentage};return;}
    // 接受远端候选后的实际跳转：阅读器确实到达目标定位才原子保存+采纳+确认。
    const confirm=pendingConfirmRef.current;
    if(confirm){
      if(reachedTarget(confirm.locator,locator)){
        pendingConfirmRef.current=null;
        committingRef.current=true;
        suppressOpenReportRef.current=false;
        lastReportedRef.current=locator;
        navigatedRef.current=true;
        // 原子保存 + 采纳 + 确认（带用户已见到的并发分支 observed，及是否自动续读 automatic）。
        void progressWriter.commit(()=>desktop.completeSyncCandidate(id,confirm.deviceId,confirm.sequence,locator,percentage,confirm.observed,confirm.automatic)).then(()=>{
          if(bookIdRef.current!==id)return;
          rollbackRef.current=null;committingRef.current=false;
          setCandidates(list=>{const next=(list??[]).filter(c=>!(c.deviceId===confirm.deviceId&&c.sequence===confirm.sequence));seenCandidatesRef.current=next;return next;});
          setAutoAccepting(false);
          acceptingRef.current=false;
          const later=deferredReportRef.current;deferredReportRef.current=null;
          if(later&&!sameLocator(locator,later.locator)){lastReportedRef.current=later.locator;navigationRevisionRef.current++;progressWriter.schedule(id,later.locator,later.percentage);}
        }).catch(e=>{
          // 原子保存+采纳失败：未保存任何新进度，恢复原位置，候选保留可重试。
          rollbackJump();
          setAutoAccepting(false);
          useReaderStore.setState({error:`远端位置未保存：${String(e)}`});
          acceptingRef.current=false;
        });
      }else{
        // 未到达目标（如 PDF 越界被夹取、EPUB CFI 失效）：恢复原阅读器，不保存回退位置，候选保留可重试。
        rollbackJump();
        setAutoAccepting(false);
        useReaderStore.setState({error:'远端位置无法在这本书中恢复，已保留原阅读位置。'});
      }
      return;
    }
    // 打开书必上报一次初始定位（foliate 内部 suppressed+publish 只在 ready 后发一次规范定位，
    // 漫画 mount effect 同理）：记录但不保存，漫画图片尺寸加载后同位置重报也能去重。
    if(suppressOpenReportRef.current){suppressOpenReportRef.current=false;lastReportedRef.current=locator;return;}
    if(lastReportedRef.current&&sameLocator(lastReportedRef.current,locator))return;
    lastReportedRef.current=locator;
    navigatedRef.current=true;
    navigationRevisionRef.current++;
    progressWriter.schedule(id,locator,percentage);
  },[id,rollbackJump]);

  const saveSettings=useCallback((patch:Partial<typeof settings>)=>{if(patch.comicMode)setComicModeOverride(null);const state=useReaderStore.getState();state.updateSettings(manifest?.comicDirection&&patch.comicDirection?{...patch,...comicDirectionPatch(state.settings,id,patch.comicDirection)}:patch);},[id,manifest?.comicDirection]);
  const effectiveSettings=useMemo(()=>{
    const base=comicSettingsForBook(settings,id,manifest?.comicDirection);
    if(comicModeOverride==='webtoon'&&base.comicMode!=='webtoon')return {...base,comicMode:'webtoon' as const};
    return base;
  },[settings,id,manifest?.comicDirection,comicModeOverride]);
  const onError=useCallback((message:string)=>{if(pendingConfirmRef.current)rollbackJump();useReaderStore.setState({error:message});},[rollbackJump]);
  const onBack=useCallback(()=>{void(async()=>{try{await progressWriter.flush();await desktop.setActiveBook(null).catch(()=>{});await useReaderStore.getState().refresh();router.replace('/');}catch(e){onError(`阅读进度未保存：${String(e)}`);}})();},[onError]);
  const onEscape=useCallback(()=>{void(async()=>{try{if(desktopAvailable()){const{getCurrentWindow}=await import('@tauri-apps/api/window');const win=getCurrentWindow();if(await win.isFullscreen()){await win.setFullscreen(false);return;}}else if(document.fullscreenElement){await document.exitFullscreen();return;}onBack();}catch(e){onError(String(e));}})();},[onBack,onError]);
  const toggle=useCallback((locator:Locator,label?:string)=>{void progressWriter.flush().then(()=>desktop.toggleBookmark(id,locator,label??null)).then(setBookmarks).catch(e=>onError(String(e)));},[id,onError]);
  const onNavigationIntent=useCallback(()=>{
    navigatedRef.current=true;
    navigationRevisionRef.current++;
  },[]);
  const encoding=useCallback(async (value:TxtEncoding,target?:Locator)=>{
    try {
      onNavigationIntent();
      await captureActiveScroll();
      await progressWriter.flush();
      const current=lastReportedRef.current ?? initial?.locator;
      const explicit=target?.kind==='txt' && target.encoding===value ? target : null;
      const offset=!explicit && current?.kind==='txt' ? await desktop.remapTxt(id,current,value) : 0;
      const next=await desktop.manifest(id,value);
      if(bookIdRef.current!==id)return;
      const locator=explicit ?? {kind:'txt' as const,utf16Offset:offset,encoding:value,textVersion:1 as const};
      setInitial({bookId:id,locator,percentage:locator.utf16Offset/Math.max(1,next.textIndex?.totalUtf16Units??1),updatedAt:new Date().toISOString(),sequence:0});
      setManifest(next);
    } catch(e){onError(String(e));}
  },[id,initial,onError,onNavigationIntent]);

  const accept=useCallback(async(candidate:SyncCandidate,automatic=false):Promise<boolean>=>{
    if(acceptingRef.current)return false;
    if(!manifest||manifest.book.id!==id)return false;
    acceptingRef.current=true;
    const observed=Object.fromEntries(seenCandidatesRef.current.map(c=>[c.deviceId,c.sequence]));
    const navigationRevision=navigationRevisionRef.current;
    try{
      // 跳转前先 flush 本地，不丢当前阅读位置。
      await progressWriter.flush();
      const current=await desktop.getBook(id);
      // accept 只返回目标定位，不在本地保存新进度；跳转成功后才由 onProgress 原子保存+采纳。
      const target=await desktop.acceptSyncCandidate(id,candidate.deviceId,candidate.sequence);
      if(bookIdRef.current!==id||navigationRevisionRef.current!==navigationRevision){acceptingRef.current=false;return false;}
      const prevInitial=current.progress??null;
      const prevManifest=manifest;
      const prevOverride=comicModeOverride;
      // 仅确认用户已见到的并发分支，不误确认后台刚到、用户未看到的新分支。
      if(target.locator.kind==='txt'&&target.locator.encoding!==prevManifest?.textIndex?.encoding){
        const next=await desktop.manifest(id,target.locator.encoding);
        if(bookIdRef.current!==id||navigationRevisionRef.current!==navigationRevision){acceptingRef.current=false;return false;}
        rollbackRef.current={initial:prevInitial,manifest:prevManifest,comicModeOverride:prevOverride};
        setManifest(next);
        setInitial({bookId:id,locator:target.locator,percentage:target.percentage,updatedAt:target.updatedAt,sequence:target.sequence});
      }else{
        rollbackRef.current={initial:prevInitial,manifest:prevManifest,comicModeOverride:prevOverride};
        setInitial(target);
      }
      // 远端条漫候选带页内位置：会话内临时切 webtoon 恢复页内位置，不把设备偏好当设置同步；用户主动切模式时清 override。
      if(target.locator.kind==='comic'&&target.locator.withinPage>0)setComicModeOverride('webtoon');
      suppressOpenReportRef.current=false;
      pendingConfirmRef.current={deviceId:candidate.deviceId,sequence:candidate.sequence,locator:target.locator,observed,automatic};
      setReaderKey(k=>k+1);
      // 候选在 onProgress 确认成功后才移除；失败保留可重试。acceptingRef 由 onProgress 释放。
      return true;
    }catch(e){
      acceptingRef.current=false;
      onError(String(e));
      return false;
    }
  },[id,manifest,comicModeOverride,onError]);
  useEffect(()=>{acceptRef.current=accept;},[accept]);

  const ignore=useCallback((candidate:SyncCandidate)=>{
    void desktop.ignoreSyncCandidate(id,candidate.deviceId,candidate.sequence).then(()=>{
      if(bookIdRef.current===id)setCandidates(list=>{const next=(list??[]).filter(c=>!(c.deviceId===candidate.deviceId&&c.sequence===candidate.sequence));seenCandidatesRef.current=next;return next;});
    }).catch(e=>onError(String(e)));
  },[id,onError]);

  if(loadError?.id===id)return <main style={{padding:32,color:'var(--text)',background:'var(--bg)',height:'100%'}}><button className="pr-button" onClick={onBack}>← 返回书架</button><p role="alert">{loadError.message}</p></main>;
  if(!ready||!manifest||manifest.book.id!==id)return <div style={{padding:32,color:'var(--text)',background:'var(--bg)',height:'100%'}}>正在打开书籍…</div>;
  const Component=manifest.book.mediaType==='comic'?ComicReader:EbookReader;
  return <div data-theme={settings.theme} style={{height:'100%',position:'relative',color:'var(--text)',colorScheme:settings.theme==='dark'?'dark':'light'}}>
    <Component key={`${id}:${manifest.textIndex?.encoding??''}:${readerKey}`} book={manifest.book} manifest={manifest} initialProgress={initial} settings={effectiveSettings} onSettingsChange={saveSettings} onEncodingChange={encoding} onNavigationIntent={onNavigationIntent} onProgress={onProgress} bookmarks={bookmarks} onToggleBookmark={toggle} onBack={onBack} onEscape={onEscape} onError={onError}/>
    {candidates&&candidates.length&&!autoAccepting?<div style={{position:'absolute',zIndex:49,top:10,left:'50%',transform:'translateX(-50%)',width:'calc(100% - 32px)',maxWidth:440,background:'var(--card)',border:'1px solid var(--border)',borderRadius:12,padding:'12px 14px',boxShadow:'0 8px 30px #18161222'}}>
      <div style={{fontSize:13,marginBottom:4}}>检测到其他设备的阅读位置：</div>
      {candidates.map(c=><div key={`${c.deviceId}:${c.sequence}`} style={{display:'flex',alignItems:'center',gap:8,padding:'6px 0',borderTop:'1px solid var(--border)'}}>
        <span style={{flex:1,minWidth:0,fontSize:12.5}}><strong>{c.deviceName}</strong><small style={{color:'var(--text-muted)'}}> · {locatorLabel(c.locator)} · {Math.round(c.percentage*100)}%</small></span>
        <button className="pr-button primary" onClick={()=>void accept(c)}>跳转</button>
        <button className="pr-button" onClick={()=>void ignore(c)}>忽略</button>
      </div>)}
    </div>:null}
    {error?<div className="pr-error" role="alert" style={{position:'absolute',zIndex:50,top:60,left:0,right:0}}><button aria-label="关闭错误" style={{float:'right',background:'none',border:0,color:'inherit'}} onClick={()=>useReaderStore.getState().dismissError()}>×</button>{error}</div>:null}
  </div>;
}
