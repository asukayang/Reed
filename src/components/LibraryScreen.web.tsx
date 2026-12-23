import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { chooseFiles, desktop } from '../adapters/desktop';
import { useReaderStore } from '../store/reader';
import { useDavStore } from '../store/dav';
import { cloudBadge, cloudBadgeLabel, type CloudBadge } from '../core/webdav-types';
import type { LibraryBook, ReaderSettings } from '../core/types';
import UpdateButton from './UpdateButton.web';
import { LibraryResults, shelfFind, useLibraryIndex } from './LibrarySearch.web';
import './Sources.css';


function openBook(book:LibraryBook){router.push({pathname:book.mediaType==='comic'?'/reader/comic/[id]':'/reader/ebook/[id]',params:{id:book.id}});}
function Cover({book}:{book:LibraryBook}){
  const [failed,setFailed]=useState(false);
  return <>{book.coverPath&&!failed?<img src={book.coverPath} alt="" loading="lazy" onError={()=>setFailed(true)}/>:<div className="generated-cover"><h2>{book.title}</h2><small>{book.author??book.format.toUpperCase()}</small></div>}</>;
}
function CoverShade({badge}:{badge:CloudBadge}){
  const transfer=badge.kind==='uploading'||badge.kind==='downloading';
  const progress=transfer?badge.progress:null;
  const opacity=badge.kind==='cloud'?0.24:transfer?0.52:0;
  return <span className="cover-shade" aria-hidden="true" data-cloud-state={badge.kind}
    style={{opacity,transform:`scaleY(${1-(progress??0)})`}}/>;
}
export default function LibraryScreen(){
  const {books,settings,busy,error,ready}=useReaderStore();
  useLibraryIndex(books,ready);
  const [full,setFull]=useState(shelfFind.active);
  const [body,setBody]=useState(shelfFind.query);
  const [filter,setFilter]=useState('all');const[query,setQuery]=useState('');const[showRecent,setShowRecent]=useState(true);
  const [menu,setMenu]=useState<{book:LibraryBook;x:number;y:number}|null>(null);
  const [cacheMenuId,setCacheMenuId]=useState<string|null>(null);
  function showMenu(book:LibraryBook,x:number,y:number){setCacheMenuId(null);setMenu({book,x,y});if(!book.id.startsWith('cloud:'))void desktop.getBookCache(book.id).then(cache=>{if(cache.cached&&cache.hasRemote)setCacheMenuId(book.id);}).catch(()=>{});}
  const filtered=useMemo(()=>books.filter(book=>(filter==='all'||book.mediaType===filter)&&`${book.title} ${book.author??''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),[books,filter,query]);
  const recent=useMemo(()=>books.filter(book=>book.progress).sort((a,b)=>(b.lastReadAt??b.progress!.updatedAt??'').localeCompare(a.lastReadAt??a.progress!.updatedAt??'')).slice(0,2),[books]);
  async function importBooks(directory=false){try{const paths=await chooseFiles(directory);await useReaderStore.getState().importPaths(paths);}catch(error){useReaderStore.setState({error:String(error)});}}
  async function remove(book:LibraryBook){try{await desktop.removeBook(book.id);await useReaderStore.getState().refresh();}catch(error){useReaderStore.setState({error:String(error)});}}
  async function clearCache(book:LibraryBook){try{await desktop.clearBookCache(book.id);await useReaderStore.getState().refresh();}catch(error){useReaderStore.setState({error:String(error)});}}
  async function removeShared(book:LibraryBook){try{await useDavStore.getState().removeLibraryBook(book.id);}catch(error){useReaderStore.setState({error:String(error)});}}
  function retryTransfer(book:LibraryBook){
    if(!book.cloud?.localAvailable){openBook(book);return;}
    void useDavStore.getState().syncLibrary().catch(error=>useReaderStore.setState({error:String(error)}));
  }
  return <main style={{display:'flex',flexDirection:'column',height:'100%',background:'var(--bg)',color:'var(--text)'}}>
    <header style={{padding:'20px 28px 16px',borderBottom:'1px solid var(--border)',display:'flex',gap:16,alignItems:'center',justifyContent:'space-between',flexWrap:'wrap'}}>
      <div className="pr-toolbar"><h1 style={{fontSize:20,margin:0,marginRight:10}}>书架</h1><div className="filter-group">{[['all','全部'],['ebook','电子书'],['comic','漫画']].map(([value,label])=><button key={value} className={filter===value?'active':''} onClick={()=>setFilter(value)}>{label}</button>)}</div></div>
      <div className="pr-toolbar"><select aria-label="搜索范围" className="pr-button" value={full?'body':'title'} onChange={e=>{setFull(shelfFind.active=e.target.value==='body');shelfFind.scroll=0;}}><option value="title">书名与作者</option><option value="body">书籍正文</option></select>
      {full?<input type="search" autoFocus aria-label="搜索书籍正文" placeholder="搜索书籍正文…" value={body} onChange={e=>{setBody(shelfFind.query=e.target.value);shelfFind.scroll=0;}} style={{width:190,fontSize:12.5}}/>:<input aria-label="搜索书名、作者" placeholder="搜索书名、作者…" value={query} onChange={event=>setQuery(event.target.value)} style={{width:190,fontSize:12.5}}/>}<button className="pr-button" onClick={()=>router.push('/sources')}>书源</button><UpdateButton/><select className="pr-button" aria-label="应用外观" disabled={!ready} value={settings.appAppearance ?? 'light'}
        onChange={e=>useReaderStore.getState().updateSettings({appAppearance:e.target.value as ReaderSettings['appAppearance']})}>
        <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
      </select><button className="pr-button" disabled={busy} onClick={()=>void importBooks(true)}>导入文件夹</button><button className="pr-button primary" disabled={busy} onClick={()=>void importBooks()}>{busy?'导入中…':'＋ 导入'}</button></div>
    </header>
    {error?<div className="pr-error" role="alert"><button aria-label="关闭错误信息" style={{float:'right',background:'none',border:0,color:'inherit'}} onClick={()=>useReaderStore.getState().dismissError()}>×</button>{error}</div>:null}
    <div style={{overflowY:'auto',flex:1,padding:'24px 28px 40px'}}>
      {full?<LibraryResults key={body} books={books} query={body} open={openBook}/>:<div style={{maxWidth:1380,margin:'0 auto'}}>
       {recent.length?<section><div className="section-label"><span>继续阅读</span><button style={{border:0,background:'none',fontSize:11.5,color:'var(--text-muted)'}} onClick={()=>setShowRecent(!showRecent)}>{showRecent?'收起':'展开'}</button></div>{showRecent?<div className="continue-list">{recent.map(book=>{
         const badge=cloudBadge(book.cloud);
         return <button className="continue-card" key={book.id} onClick={()=>openBook(book)} onContextMenu={event=>{event.preventDefault();showMenu(book,event.clientX,event.clientY);}}>
           <div className="continue-thumb"><Cover book={book}/><CoverShade badge={badge}/></div>
           <div className="continue-info"><small>{book.format==='folder'?'图片夹':book.format.toUpperCase()} · <span className="book-cloud-label" data-kind={badge.kind}>{cloudBadgeLabel(badge)}</span></small><strong>{book.title}</strong><small>{book.progress?.locator.kind==='comic'?`第 ${book.progress.locator.pageIndex+1} 页 · `:''}已读 {Math.round((book.progress?.percentage??0)*100)}%</small><div className="continue-progress"><span style={{width:`${(book.progress?.percentage??0)*100}%`}}/></div></div>
         </button>;
       })}</div>:null}</section>:null}
       {books.length?<><div className="section-label"><span>藏书（{filtered.length}）</span></div><div className="book-grid">{filtered.map(book=>{
         const badge=cloudBadge(book.cloud);
         return <div key={book.id} className="book-item" onContextMenu={event=>{event.preventDefault();showMenu(book,event.clientX,event.clientY);}}>
           <button className="book-card" onClick={()=>openBook(book)} aria-label={`阅读 ${book.title}`} aria-describedby={`book-status-${book.id}`}>
             <div className="book-cover"><Cover book={book}/><CoverShade badge={badge}/><span className="book-format">{book.format==='folder'?'图片夹':book.format.toUpperCase()}</span><div className="book-progress" style={{width:`${(book.progress?.percentage??0)*100}%`}}/></div>
             <h2 className="book-title" title={book.title}>{book.title}</h2>
             {book.author?<div className="book-author"><span>{book.author}</span></div>:null}
             <div className="book-author book-status"><span id={`book-status-${book.id}`} className="book-cloud-label" data-kind={badge.kind} title={badge.kind==='error'?badge.error??undefined:undefined}>{cloudBadgeLabel(badge)}</span>{book.progress?<span>已读 {Math.round(book.progress.percentage*100)}%</span>:null}</div>
           </button>
           <button className="book-remove" title="移出书架，不删除源文件" aria-label={`移出 ${book.title}`} onClick={()=>void remove(book)}>移出</button>
         </div>;
       })}</div>{!filtered.length?<p className="pr-muted">没有找到匹配的书籍。</p>:null}</>:<section style={{minHeight:'60vh',display:'flex',alignItems:'center',justifyContent:'center',flexDirection:'column',textAlign:'center'}}><h2 style={{fontFamily:'SimSun,serif',fontWeight:500,fontSize:23,marginBottom:12}}>{ready?'书架还是空的':'正在打开书库…'}</h2>{ready?<><p className="pr-muted" style={{fontSize:13,margin:'0 0 24px'}}>拖入本地书籍，或导入文件开始阅读</p><div className="pr-toolbar"><button className="pr-button primary" disabled={busy} onClick={()=>void importBooks()}>导入本地文件</button><button className="pr-button" disabled={busy} onClick={()=>void importBooks(true)}>导入图片文件夹</button></div></>:null}</section>}
      </div>}
    </div>
    {menu?<div className="book-menu-backdrop" onClick={()=>setMenu(null)} onContextMenu={event=>{event.preventDefault();setMenu(null);}}><div className="book-menu" style={{left:menu.x,top:menu.y}} onClick={event=>event.stopPropagation()}>{menu.book.cloud?.state==='error'?<button onClick={()=>{retryTransfer(menu.book);setMenu(null);}}>{menu.book.cloud.localAvailable?'重试上传':'重试下载'}</button>:null}<button onClick={()=>{void remove(menu.book);setMenu(null);}}>本机隐藏</button>{cacheMenuId===menu.book.id?<button onClick={()=>{void clearCache(menu.book);setMenu(null);}}>清理缓存</button>:null}{menu.book.cloud?.remoteAvailable&&menu.book.cloud.indexed?<button onClick={()=>{void removeShared(menu.book);setMenu(null);}}>从同步书库移除</button>:null}</div></div>:null}
  </main>;
}
