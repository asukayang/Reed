import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { count, fold, hitAt, matchSection, total, type Group, type Hit, type Section } from '../core/fulltext';
import './Fulltext.css';

export function Excerpt({group:g,index:i,onPick,active=false}:{group:Group;index:number;onPick:(h:Hit)=>void;active?:boolean}) {
  const a=g.offsets[i*3+1],b=g.offsets[i*3+2];
  const button=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{if(active)button.current?.scrollIntoView({block:'nearest'});},[active,i]);
  return <button ref={button} className="find-hit" aria-current={active?'location':undefined} onClick={()=>onPick(hitAt(g,i))}>
    {a>32?'…':''}{g.raw.slice(Math.max(0,a-32),a)}<mark>{g.raw.slice(a,b)}</mark>{g.raw.slice(b,b+42)}{b+42<g.raw.length?'…':''}
  </button>;
}
function Chapter({group:g,selected,pick}:{group:Group;selected:number;pick:(h:Hit)=>void}) {
  const [page,setPage]=useState(0);
  const n=count(g),size=40,start=page*size;
  const [last,setLast]=useState(selected);
  if(last!==selected){setLast(selected);if(selected>=0)setPage(Math.floor(selected/size));}
  const box=useRef<HTMLDetailsElement>(null);
  useLayoutEffect(()=>{if(selected>=0 && box.current){box.current.open=true;box.current.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});}},[selected]);
  return <details ref={box} open className="find-group"><summary>{g.label} · {n} 处</summary>
    {Array.from({length:Math.min(n-start,size)},(_,i)=><Excerpt key={start+i} group={g} index={start+i} active={selected===start+i} onPick={pick}/>)}
    {n>size && <div className="find-line"><button disabled={!page} onClick={()=>setPage(page-1)}>上一组</button>{start+1}–{Math.min(n,start+size)}<button disabled={start+size>=n} onClick={()=>setPage(page+1)}>下一组</button></div>}
  </details>;
}

type Props={frame:React.RefObject<HTMLIFrameElement|null>;seed:string;target:Hit|null;onPick:(hit:Hit)=>void;close:()=>void;restore:()=>void;clear:()=>void;error:string};
export default function BookSearch({frame,seed,target,onPick,close,restore,clear,error}:Props){
  const [query,setQuery]=useState(seed);
  const [groups,setGroups]=useState<Group[]>([]);
  const [status,setStatus]=useState('');
  const [active,setActive]=useState<Hit|null>(target);
  const input=useRef<HTMLInputElement>(null);
  const term=fold(query);
  const n=total(groups);
  useEffect(()=>{
    if(!term)return;
    let cancelled=false;
    const timer=setTimeout(async()=>{
      const win=frame.current?.contentWindow as (Window & {readerText:()=>AsyncIterable<Section>})|null;
      if(!win)return;
      let any=false,found=false;
      try{
        let batch:Group[]=[],time=performance.now();
        for await(const section of win.readerText()){
          if(cancelled)return;
          any ||= !!section.raw.trim();
          const group=matchSection(section,term);
          if(group)batch.push(group);
          if(batch.length && (!found || performance.now()-time>80)){
            found=true;const incoming=batch;batch=[];setGroups(prev=>prev.concat(incoming));time=performance.now();
          }
        }
        if(cancelled)return;
        if(batch.length)setGroups(prev=>prev.concat(batch));
        setStatus(!any?'没有可搜索的文字':found||batch.length?'完成':'未找到匹配文字');
      }catch{if(!cancelled)setStatus('部分正文读取失败');}
    },180);
    return()=>{cancelled=true;clearTimeout(timer);};
  },[term,frame]);
  const selected=groups.map(g=>active?.section===g.section?g.offsets.findIndex((v,i)=>i%3===0&&v===active.start)/3:-1);
  const at=selected.findIndex(i=>i>=0);
  const current=at<0?-1:total(groups.slice(0,at))+selected[at];
  function pick(hit:Hit){setActive(hit);onPick(hit);}
  function step(d:number){
    let i=current<0?(d>0?0:n-1):(current+d+n)%n;
    for(const g of groups){if(i<count(g)){pick(hitAt(g,i));break;}i-=count(g);}
  }
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(event.isComposing)return;
      if(event.key==='Escape')close();
      else if(event.key==='F3'||event.key==='Enter'&&(event.target===input.current||(event.target as Element)?.closest?.('.find-hit')))step(event.shiftKey?-1:1);
      else if(event.ctrlKey&&event.key.toLowerCase()==='f')input.current?.select();
      else return;
      event.preventDefault();event.stopImmediatePropagation();
    };
    window.addEventListener('keydown',key,true);return()=>window.removeEventListener('keydown',key,true);
  });
  return <aside className="book-find" aria-label="书内全文搜索">
    <div className="find-line"><strong>全文搜索</strong><button onClick={close} aria-label="关闭搜索">×</button></div>
    <div className="find-line"><input type="search" ref={input} value={query} autoFocus aria-label="搜索本书正文" placeholder="搜索本书正文…" onChange={e=>{
      const next=e.target.value;setQuery(next);if(fold(next)===term)return;
      setGroups([]);setActive(null);setStatus('');clear();
    }}/><button aria-label="上一个匹配" disabled={!n} onClick={()=>step(-1)}>↑</button><button aria-label="下一个匹配" disabled={!n} onClick={()=>step(1)}>↓</button></div>
    <div className="find-line pr-muted" role="status">{term?`${current>=0?current+1+' / ':''}${n} 处 · ${groups.length} 组 ${status==='完成'?'':status||'搜索中…'}`:'输入文字查找'} </div>
    {error&&<p role="alert">{error}</p>}
    <div className="find-scroll" key={term}>{groups.map((g,i)=><Chapter key={g.section} group={g} selected={selected[i]} pick={pick}/>)}</div>
    <button className="pr-button" aria-label="返回原位置" onClick={restore}>↩ 返回原位置</button>
  </aside>;
}
