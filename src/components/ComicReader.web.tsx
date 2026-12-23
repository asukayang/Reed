import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EbookReaderProps } from '../core/types';
import { clamp, comicGroups, comicOffsets, groupContaining, pageAtOffset } from '../core/comic';
import { resourceUrl } from '../adapters/desktop';
import { createWheelPager } from '../../public/reader/wheel-pager.mjs';
import ReaderContextMenu, { type ReaderMenuAnchor } from './ReaderContextMenu.web';
import './ComicReader.css';
import { useJumpOrigin } from './useJumpOrigin.web';
export default function ComicReader({book,manifest,initialProgress,settings,onSettingsChange,onNavigationIntent,onProgress,bookmarks,onToggleBookmark,onBack,onEscape,onError}:EbookReaderProps){
  const [original]=useState(()=>initialProgress?.locator.kind==='comic'?initialProgress.locator:null);
  const [requestedPage,setPage]=useState(()=>original?.pageIndex??0);
  const page=clamp(requestedPage,0,Math.max(0,(manifest.pages?.length??0)-1));
  const [bars,setBars]=useState(false);const[bookmarksOpen,setBookmarksOpen]=useState(false);
  const [contextMenu,setContextMenu]=useState<ReaderMenuAnchor|null>(null);
  const [shift,setShift]=useState(false);const[zoom,setZoom]=useState(1);const[pan,setPan]=useState({x:0,y:0});
  const [bounds,setBounds]=useState({width:1000,height:720});
  const [dimensions,setDimensions]=useState<Record<string,{width:number;height:number}>>({});
  const stage=useRef<HTMLDivElement>(null);const strip=useRef<HTMLDivElement>(null);
  const pointer=useRef<{x:number;y:number;panX:number;panY:number;moved:boolean}|null>(null);
  const anchor=useRef({pageIndex:original?.pageIndex??0,withinPage:original?.withinPage??0});
  const mode=settings.comicMode==='double'&&bounds.width<600?'single':settings.comicMode;
  const pages=useMemo(()=>(manifest.pages??[]).map(item=>({...item,...dimensions[item.entryName]})),[manifest.pages,dimensions]);
  const groups=useMemo(()=>mode==='double'?comicGroups(pages,shift):pages.map((_,index)=>[index]),[pages,mode,shift]);
  const active=useMemo(()=>groups[groupContaining(groups,page)]??[],[groups,page]);
  const groupIndex=groupContaining(groups,page);
  const stripWidth=Math.max(1,Math.min(800,bounds.width));
  const offsets=useMemo(()=>comicOffsets(pages,stripWidth),[pages,stripWidth]);
  const [scrollTop,setScrollTop]=useState(0);
  const stripRange=useMemo(()=>({first:Math.max(0,pageAtOffset(offsets.tops,scrollTop)-2),last:Math.min(pages.length-1,pageAtOffset(offsets.tops,scrollTop+bounds.height)+2)}),[offsets,scrollTop,bounds.height,pages.length]);
  const imageWidth=Math.min(2000,Math.ceil((mode==='webtoon'?stripWidth:bounds.width/(active.length||1))*Math.min(window.devicePixelRatio||1,1.5)));
  const url=useCallback((index:number)=>resourceUrl(manifest.resourceBaseUrl,pages[index].entryName,imageWidth),[manifest.resourceBaseUrl,pages,imageWidth]);
  const saved=bookmarks.some(mark=>mark.locator.kind==='comic'&&mark.locator.pageIndex===page);
  const currentLocator=useCallback(()=>({kind:'comic' as const,pageIndex:page,pageName:pages[page]?.entryName??'',withinPage:mode==='webtoon'?anchor.current.withinPage:0}),[page,pages,mode]);
  const previousMode=useRef(mode);
  const [origin,remember]=useJumpOrigin<ReturnType<typeof currentLocator>>();
  const [preview,setPreview]=useState<number|null>(null);
  const [input,setInput]=useState<string|null>(null);
  useEffect(()=>{
    const element=stage.current;if(!element)return;
    const observer=new ResizeObserver(()=>setBounds({width:element.clientWidth,height:element.clientHeight}));observer.observe(element);
    setBounds({width:element.clientWidth,height:element.clientHeight});return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    if(mode!=='webtoon'&&pages.length){anchor.current={pageIndex:page,withinPage:0};onProgress(currentLocator(),pages.length<=1?1:page/(pages.length-1));}
  },[page,mode,pages.length,onProgress,currentLocator]);
  useLayoutEffect(()=>{
    if(mode==='webtoon'&&strip.current){const target=anchor.current;strip.current.scrollTop=(offsets.tops[target.pageIndex]??0)+target.withinPage*(offsets.heights[target.pageIndex]??0);setScrollTop(strip.current.scrollTop);}
    if(previousMode.current!==mode){setZoom(1);setPan({x:0,y:0});previousMode.current=mode;}
  },[mode,offsets]);
  const goTo=useCallback((index:number,withinPage=0)=>{
    const next=clamp(index,0,Math.max(0,pages.length-1));anchor.current={pageIndex:next,withinPage};setPage(next);setZoom(1);setPan({x:0,y:0});
    if(mode==='webtoon'&&strip.current){strip.current.scrollTop=offsets.tops[next]+withinPage*offsets.heights[next];setScrollTop(strip.current.scrollTop);}
  },[pages.length,mode,offsets]);
  function jump(index:number,withinPage=0){
    if(index===page && (mode!=='webtoon'||withinPage===anchor.current.withinPage))return;
    onNavigationIntent?.();remember(currentLocator());goTo(index,withinPage);
  }
  function commit(){if(preview!==null)jump(preview);setPreview(null);}
  const turn=useCallback((direction:number)=>{
    onNavigationIntent?.();
    if(mode==='webtoon'&&strip.current){strip.current.scrollBy({top:direction*Math.max(100,bounds.height*.85),behavior:'smooth'});return;}
    const next=clamp(groupContaining(groups,page)+direction,0,groups.length-1);if(groups[next])goTo(groups[next][0]);
  },[mode,bounds.height,groups,page,goTo,onNavigationIntent]);
  const spatialTurn=useCallback((direction:number)=>turn(settings.comicDirection==='rtl'?-direction:direction),[settings.comicDirection,turn]);
  const wheelState=useRef({turn,bookmarksOpen});
  useLayoutEffect(()=>{wheelState.current={turn,bookmarksOpen};});
  useEffect(()=>{
    const element=stage.current;if(!element||mode==='webtoon')return;
    const pager=createWheelPager({turn:direction=>wheelState.current.turn(direction),blocked:()=>wheelState.current.bookmarksOpen||!!window.getSelection()?.toString()||!!document.activeElement?.closest('input,textarea,select,[contenteditable=true]')});
    const wheel=(event:WheelEvent)=>{
      if(wheelState.current.bookmarksOpen)return;
      if(event.ctrlKey&&!event.metaKey){event.preventDefault();if(event.deltaY)setZoom(value=>clamp(value+(event.deltaY>0?-.1:.1),.5,4));}
      else pager(event);
    };
    element.addEventListener('wheel',wheel,{passive:false});
    return()=>element.removeEventListener('wheel',wheel);
  },[mode]);
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      if(event.defaultPrevented || (event.target instanceof HTMLElement&&event.target.closest('input,select,textarea,button,[contenteditable=true]')))return;
      const key=event.key.toLowerCase();
      if(contextMenu){if(key==='escape'){event.preventDefault();setContextMenu(null);}return;}
      if(key==='escape'){event.preventDefault();if(bookmarksOpen)setBookmarksOpen(false);else (onEscape??onBack)();}
      else if(!bookmarksOpen){
        if(['arrowleft','a','arrowright','d',' ','1','2','3','b'].includes(key))event.preventDefault();
        if(key==='arrowleft'||key==='a')spatialTurn(-1);else if(key==='arrowright'||key==='d')spatialTurn(1);
        else if(key===' ')turn(event.shiftKey?-1:1);
        else if(['1','2','3'].includes(key))onSettingsChange({comicMode:({'1':'single','2':'double','3':'webtoon'} as const)[key as '1'|'2'|'3']});
        else if(key==='b')onToggleBookmark(currentLocator());
      }
    };
    window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);
  },[contextMenu,bookmarksOpen,onBack,onEscape,spatialTurn,turn,onSettingsChange,onToggleBookmark,currentLocator]);
  useEffect(()=>{
    if(mode==='webtoon'||!pages.length)return;
    const preload:HTMLImageElement[]=[];let budget=active.reduce((sum,index)=>sum+imageWidth*imageWidth*(pages[index].height??1500)/(pages[index].width??1000)*4,0);
    for(const candidate of [active[active.length-1]+1,active[0]-1]){
      if(candidate<0||candidate>=pages.length)continue;
      const cost=imageWidth*imageWidth*(pages[candidate].height??1500)/(pages[candidate].width??1000)*4;if(budget+cost>64*1024*1024)continue;
      budget+=cost;const img=new Image();img.src=url(candidate);preload.push(img);
    }
    return()=>{for(const img of preload){img.onload=null;img.onerror=null;img.src='';}};
  },[active,mode,pages,imageWidth,url]);
  function onImageLoad(index:number,img:HTMLImageElement){
    const old=pages[index];if(!old.width||!old.height){setDimensions(previous=>previous[old.entryName]?previous:{...previous,[old.entryName]:{width:img.naturalWidth,height:img.naturalHeight}});}
  }
  function scroll(){
    if(!strip.current)return;const top=strip.current.scrollTop;setScrollTop(top);
    const index=pageAtOffset(offsets.tops,top);const withinPage=clamp((top-offsets.tops[index])/offsets.heights[index],0,1);
    anchor.current={pageIndex:index,withinPage};setPage(index);
    onProgress({kind:'comic',pageIndex:index,pageName:pages[index].entryName,withinPage},clamp((index+withinPage)/pages.length,0,1));
  }
  function canvasClick(event:React.MouseEvent){
    if(pointer.current?.moved){pointer.current=null;return;}
    if(zoom!==1||bookmarksOpen)return;
    const rect=stage.current!.getBoundingClientRect();const x=(event.clientX-rect.left)/rect.width;
    if(x<.3)spatialTurn(-1);else if(x>.7)spatialTurn(1);else setBars(value=>!value);
  }
  const height=Math.max(1,Math.min(bounds.height-48,(bounds.width-48)/(active.reduce((sum,index)=>sum+(pages[index].width??1000)/(pages[index].height??1500),0)||1)));
  if(!pages.length)return <div className="comic-reader"><p>漫画中没有可读取的图片。</p><button className="pr-button" onClick={onBack}>返回书架</button></div>;
  return <main className={`comic-reader ${bars?'bars-visible':''}`}>
    <div className="comic-stage" ref={stage} onContextMenu={event=>{event.preventDefault();if(!bookmarksOpen)setContextMenu({x:event.clientX,y:event.clientY});}} onMouseMove={event=>{const r=event.currentTarget.getBoundingClientRect();if(event.clientY-r.top<54||r.bottom-event.clientY<64)setBars(true);}}>
      {mode==='webtoon'?<div className="comic-strip" onWheel={onNavigationIntent} ref={strip} onScroll={scroll} onClick={event=>{if(!(event.target as HTMLElement).closest('button,input'))setBars(value=>!value);}}><div style={{height:offsets.total,width:stripWidth,position:'relative',margin:'0 auto'}}>{pages.slice(stripRange.first,stripRange.last+1).map((item,relative)=>{const index=relative+stripRange.first;return <img key={item.entryName} src={url(index)} alt={`第${index+1}页`} decoding="async" onLoad={event=>onImageLoad(index,event.currentTarget)} onError={()=>onError(`第${index+1}页读取失败`)} style={{position:'absolute',top:offsets.tops[index],left:0,width:stripWidth,height:offsets.heights[index],objectFit:'contain'}}/>;})}</div></div>:<div className="comic-paged" onClick={canvasClick} onPointerDown={event=>{if(event.button!==0)return;pointer.current={x:event.clientX,y:event.clientY,panX:pan.x,panY:pan.y,moved:false};if(zoom>1)event.currentTarget.setPointerCapture(event.pointerId);}} onPointerMove={event=>{if(pointer.current&&zoom>1&&event.buttons){const dx=event.clientX-pointer.current.x,dy=event.clientY-pointer.current.y;if(Math.abs(dx)+Math.abs(dy)>4)pointer.current.moved=true;setPan({x:pointer.current.panX+dx,y:pointer.current.panY+dy});}}} onDoubleClick={()=>{setZoom(1);setPan({x:0,y:0});}}><div className="comic-spread" style={{height,transform:`translate(${pan.x}px,${pan.y}px) scale(${zoom})`,flexDirection:settings.comicDirection==='rtl'?'row-reverse':'row'}}>{active.map(index=><img key={pages[index].entryName} src={url(index)} draggable={false} alt={`第${index+1}页`} onLoad={event=>onImageLoad(index,event.currentTarget)} onError={()=>onError(`第${index+1}页读取失败`)} style={{height,width:height*(pages[index].width??1000)/(pages[index].height??1500)}}/>)}</div></div>}
    </div>
    <header className="comic-top"><div className="pr-toolbar"><button onClick={onBack}>← 书架</button><strong title={book.title}>{book.title}</strong></div><div className="pr-toolbar">{(['single','double','webtoon'] as const).map(value=><button key={value} className={settings.comicMode===value?'active':''} onClick={()=>onSettingsChange({comicMode:value})}>{({single:'单页',double:'双页',webtoon:'条漫'})[value]}</button>)}<button onClick={()=>onSettingsChange({comicDirection:settings.comicDirection==='rtl'?'ltr':'rtl'})}>{settings.comicDirection==='rtl'?'右翻（日漫）':'左翻'}</button>{mode==='double'?<button className={shift?'active':''} onClick={()=>setShift(value=>!value)}>错位 +1</button>:null}<button className={saved?'active':''} onClick={()=>onToggleBookmark(currentLocator())}>{saved?'★':'☆'} 书签</button><button onClick={()=>setBookmarksOpen(value=>!value)}>书签列表</button></div></header>
    {origin && !bookmarksOpen && preview===null && (page!==origin.pageIndex || mode==='webtoon' && Math.abs(scrollTop-offsets.tops[page]-origin.withinPage*offsets.heights[page])>1) &&
      <button className="pr-return" onClick={()=>{onNavigationIntent?.();goTo(origin.pageIndex,origin.withinPage);remember(null);}}>↩ 返回原位置</button>}
    <footer className="comic-bottom"><button onClick={()=>turn(-1)}>上一页</button>
      <form style={{fontSize:12,whiteSpace:'nowrap'}} onSubmit={event=>{
        event.preventDefault();const n=Number(input);if(Number.isInteger(n)&&n>0&&n<=pages.length)jump(n-1);
        setInput(null);event.currentTarget.querySelector('input')?.blur();
      }}>
        <input aria-label="跳转漫画页码" inputMode="numeric" style={{width:78,textAlign:'center',background:'#28282b',color:'#eee'}}
          value={input ?? (preview!==null?preview+1:mode==='double'?active.map(i=>i+1).join('–'):page+1)}
          onFocus={e=>{setInput(String(page+1));e.currentTarget.select();}} onBlur={()=>setInput(null)}
          onKeyDown={e=>{if(e.key==='Escape')e.currentTarget.blur();}} onChange={e=>setInput(e.target.value)} /> / {pages.length}
      </form>
      <input aria-label="漫画页码" type="range" min={0} max={pages.length-1} value={preview??page}
        onChange={event=>{onNavigationIntent?.();setPreview(Number(event.target.value));}}
        onPointerUp={commit} onKeyUp={commit} onPointerCancel={()=>setPreview(null)} onBlur={()=>setPreview(null)}/>
      <button onClick={()=>turn(1)}>下一页</button>{mode!=='webtoon'?<><button aria-label="缩小" onClick={()=>setZoom(value=>clamp(value-.25,.5,4))}>−</button><button onClick={()=>{setZoom(1);setPan({x:0,y:0});}}>{Math.round(zoom*100)}%</button><button aria-label="放大" onClick={()=>setZoom(value=>clamp(value+.25,.5,4))}>＋</button></>:null}</footer>
    {!bars?<div className="comic-page-hint">{page+1} / {pages.length}</div>:null}
    {contextMenu?<ReaderContextMenu anchor={contextMenu} onClose={()=>setContextMenu(null)} groups={[
      [{label:'上一页',run:()=>turn(-1),disabled:mode!=='webtoon'&&groupIndex<=0},{label:'下一页',run:()=>turn(1),disabled:mode!=='webtoon'&&groupIndex>=groups.length-1}],
      [{label:saved?'移除当前书签':'添加当前书签',run:()=>onToggleBookmark(currentLocator())},
        ...(mode==='webtoon'?[]:[{label:'重置缩放',run:()=>{setZoom(1);setPan({x:0,y:0});}}])],
      (['single','double','webtoon'] as const).map(value=>({label:({single:'单页',double:'双页',webtoon:'条漫'})[value],checked:settings.comicMode===value,run:()=>onSettingsChange({comicMode:value})})),
    ]}/>:null}
    {bookmarksOpen?<aside className="comic-bookmarks"><div className="pr-toolbar" style={{justifyContent:'space-between'}}><strong>书签</strong><button onClick={()=>setBookmarksOpen(false)}>×</button></div>{bookmarks.length?bookmarks.map(mark=><button className="comic-bookmark" key={mark.id} onClick={()=>{if(mark.locator.kind==='comic')jump(mark.locator.pageIndex,mark.locator.withinPage);setBookmarksOpen(false);}}>第 {mark.locator.kind==='comic'?mark.locator.pageIndex+1:1} 页</button>):<p style={{color:'#aaa',fontSize:13}}>还没有书签</p>}</aside>:null}
  </main>;
}
