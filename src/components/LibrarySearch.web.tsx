import { useEffect, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { desktop, desktopAvailable } from '../adapters/desktop';
import { fold, handoff, type Section } from '../core/fulltext';
import type { LibraryBook, ReaderManifest } from '../core/types';
import './Fulltext.css';

type Sample={section:number;label:string;start:number;before:string;matched:string;after:string};
type Results=Record<string,{count:number;samples:Sample[]}>;
export const shelfFind={active:false,query:'',scroll:0};
const eligible=(b:LibraryBook)=>b.mediaType==='ebook' && ['epub','txt','pdf'].includes(b.format) && !b.id.startsWith('cloud:') && b.cloud?.localAvailable!==false;
let status={left:0,errors:0,revision:0};
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};}
function report(left:number,errors:number){status={left,errors,revision:status.revision+1};listeners.forEach(fn=>fn());}
let queue=Promise.resolve();
async function index(ids:string[],signal:AbortSignal){
  if(signal.aborted)return;
  const plan=Object.entries(await invoke<Record<string,string>>('search_plan',{ids}));
  let left=plan.length,errors=0;report(left,errors);
  if(!left||signal.aborted)return;
  const frame=document.createElement('iframe');frame.hidden=true;frame.src='/reader/indexer.html';
  try{
    await new Promise<void>((resolve,reject)=>{frame.onload=()=>resolve();frame.onerror=reject;document.body.append(frame);});
    const win=frame.contentWindow as Window & {indexText:(manifest:ReaderManifest,signal:AbortSignal)=>AsyncIterable<Section>};
    for(const [book,stamp] of plan){
      if(signal.aborted)return;
      try{
        const manifest=await desktop.manifest(book);
        if(signal.aborted)return;
        if(manifest.book.mediaType!=='ebook')continue;
        let parts:Section[]=[],size=0;
        for await(const part of win.indexText(manifest,signal)){
          if(signal.aborted)return;
          parts.push(part);size+=part.raw.length;
          if(size>180000||parts.length===64){
            await invoke('search_append',{book,stamp,parts,done:false});parts=[];size=0;
          }
        }
        if(!signal.aborted)await invoke('search_append',{book,stamp,parts,done:true});
      }catch(e){if(!signal.aborted){console.warn('全文索引',String(e));errors++;}}
      finally{report(--left,errors);}
    }
  }finally{frame.remove();}
}
export function useLibraryIndex(books:LibraryBook[],ready:boolean){
  const key=JSON.stringify(books.filter(eligible).map(b=>b.id).sort());
  useEffect(()=>{
    if(!ready||!desktopAvailable())return;
    const controller=new AbortController();
    queue=queue.then(()=>index(JSON.parse(key),controller.signal)).catch(e=>{console.warn('全文索引',String(e));report(0,1);});
    return()=>controller.abort();
  },[key,ready]);
}
export function LibraryResults({books,query,open}:{books:LibraryBook[];query:string;open:(b:LibraryBook)=>void}){
  const {left,errors}=useSyncExternalStore(subscribe,()=>status,()=>status);
  const [response,setResponse]=useState<{term:string;results:Results;failed?:boolean}|null>(null);
  const term=fold(query);
  useEffect(()=>{
    if(!term)return;
    let stale=false,seen=-1;
    let timer:ReturnType<typeof setTimeout>;
    const refresh=async()=>{
      const version=status.revision;
      try{
        const results=await invoke<Results>('search_library',{query:term});
        if(!stale)setResponse({term,results});
      }catch{if(!stale)setResponse({term,results:{},failed:true});}
      seen=version;
      if(!stale&&seen!==status.revision)timer=setTimeout(refresh,350);
    };
    timer=setTimeout(refresh,180);
    const stop=subscribe(()=>{if(seen>=0){seen=-1;clearTimeout(timer);timer=setTimeout(refresh,350);}});
    return()=>{stale=true;stop();clearTimeout(timer);};
  },[term]);
  const results=response?.term===term?response.results:{};
  const matches=books.filter(b=>eligible(b)&&results[b.id]);
  const hits=matches.reduce((n,b)=>n+results[b.id].count,0);
  useEffect(()=>{
    if(response?.term===term && shelfFind.scroll){const el=document.querySelector('.library-find')?.parentElement;if(el){el.scrollTop=shelfFind.scroll;shelfFind.scroll=0;}}
  },[response,term]);
  return <section className="library-find"><div className="section-label" role="status">
    {!term?'搜索本机 EPUB、TXT 和 PDF 正文':response?.term!==term?'搜索中…':response.failed?'搜索失败':`找到 ${matches.length} 本书 · ${hits} 处匹配`}
    {left>0?` · 正在建立索引，还剩 ${left} 本`:errors>0?` · ${errors} 本未完成索引`:null}</div>
    {matches.map(b=>{const {count,samples}=results[b.id];return <article key={b.id} className="find-group">
      <h3>{b.title} · {count} 处</h3>
      {samples.map((s,i)=><button key={i} className="find-hit" onClick={e=>{
        shelfFind.scroll=e.currentTarget.closest('.library-find')?.parentElement?.scrollTop??0;
        handoff.target={bookId:b.id,query,hit:{term,section:s.section,start:s.start}};open(b);
      }}><small>{s.label}</small>{s.before}<mark>{s.matched}</mark>{s.after}</button>)}
      {count>3&&<button className="pr-button" onClick={e=>e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.find-hit')?.click()}>查看全部 {count} 条结果 →</button>}
    </article>;})}
  </section>;
}
