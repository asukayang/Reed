import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Book, Bookmark, ImportReport, LibraryBook, LocalProgress, Locator, ReaderManifest, ReaderSettings, TxtEncoding } from '../core/types';
import type { BookCache, DavEntry, DavSource, DownloadTask, LibraryStatus, SaveDavSource, SyncCandidate, SyncStatus, SyncTarget } from '../core/webdav-types';
export const desktopAvailable = () => isTauri();
function call<T>(command:string,args?:Record<string,unknown>) {
  if(!desktopAvailable()) return Promise.reject(new Error('请在 Windows 桌面应用中使用本地书库。'));
  return invoke<T>(command,args);
}
export const desktop = {
  appUpdateAvailable:()=>call<boolean>('app_update_available'),
  checkAppUpdate:()=>call<{version:string;notes:string|null}|null>('check_app_update'),
  downloadAppUpdate:(version:string)=>call<void>('download_app_update',{version}),
  installAppUpdate:(version:string)=>call<void>('install_app_update',{version}),
  listBooks:()=>call<LibraryBook[]>('list_books'),
  getBook:(bookId:string)=>call<LibraryBook>('get_book',{bookId}),
  importPaths:(paths:string[])=>call<ImportReport>('import_paths',{paths}),
  removeBook:(bookId:string)=>call<void>('remove_book',{bookId}),
  remapTxt:(bookId:string,locator:Locator,encoding:TxtEncoding)=>call<number>('remap_txt',{bookId,locator,encoding}),
  manifest:(bookId:string,encodingOverride:TxtEncoding|null=null)=>call<ReaderManifest>('get_reader_manifest',{bookId,encodingOverride}),
  saveProgress:(bookId:string,locator:Locator,percentage:number)=>call<LocalProgress>('save_progress',{bookId,locator,percentage}),
  bookmarks:(bookId:string)=>call<Bookmark[]>('get_bookmarks',{bookId}),
  toggleBookmark:(bookId:string,locator:Locator,excerpt:string|null=null)=>call<Bookmark[]>('toggle_bookmark',{bookId,locator,excerpt}),
  settings:()=>call<Partial<ReaderSettings>|null>('get_settings'),
  saveSettings:(settings:ReaderSettings)=>call<void>('save_settings',{settings}),
  // WebDAV 书源 / 下载 / 缓存
  listDavSources:()=>call<DavSource[]>('list_dav_sources'),
  saveDavSource:(source:SaveDavSource)=>call<DavSource>('save_dav_source',{source}),
  removeDavSource:(sourceId:string)=>call<void>('remove_dav_source',{sourceId}),
  testDavSource:(sourceId:string)=>call<void>('test_dav_source',{sourceId}),
  browseDav:(sourceId:string,path:string)=>call<DavEntry[]>('browse_dav',{sourceId,path}),
  startDownload:(sourceId:string,path:string,isDirectory:boolean)=>call<DownloadTask>('start_download',{sourceId,path,isDirectory}),
  listDownloads:()=>call<DownloadTask[]>('list_downloads'),
  cancelDownload:(taskId:string)=>call<void>('cancel_download',{taskId}),
  retryDownload:(taskId:string)=>call<DownloadTask>('retry_download',{taskId}),
  getBookCache:(bookId:string)=>call<BookCache>('get_book_cache',{bookId}),
  clearBookCache:(bookId:string)=>call<void>('clear_book_cache',{bookId}),
  ensureBook:(bookId:string)=>call<Book>('ensure_book',{bookId}),
  setActiveBook:(bookId:string|null)=>call<void>('set_active_book',{bookId}),
  // 阅读记录同步
  getSyncStatus:()=>call<SyncStatus>('get_sync_status'),
  setSyncTarget:(target:SyncTarget|null)=>call<SyncStatus>('set_sync_target',{target}),
  syncNow:()=>call<SyncStatus>('sync_now'),
  getSyncCandidates:(bookId:string)=>call<SyncCandidate[]>('get_sync_candidates',{bookId}),
  refreshBookSync:(bookId:string)=>call<SyncCandidate[]>('refresh_book_sync',{bookId}),
  ignoreSyncCandidate:(bookId:string,deviceId:string,sequence:number)=>call<void>('ignore_sync_candidate',{bookId,deviceId,sequence}),
  acceptSyncCandidate:(bookId:string,deviceId:string,sequence:number)=>call<LocalProgress>('accept_sync_candidate',{bookId,deviceId,sequence}),
  // 原子保存 + 采纳 + 确认：阅读器实际命中 target 后调用，不再 schedule/flush/confirm 分离。
  completeSyncCandidate:(bookId:string,deviceId:string,sequence:number,locator:Locator,percentage:number,observed:Record<string,number>={},automatic=false)=>call<LocalProgress>('complete_sync_candidate',{bookId,deviceId,sequence,locator,percentage,observed,automatic}),
  // 完整藏书同步
  getLibraryStatus:()=>call<LibraryStatus>('get_library_status'),
  setLibraryEnabled:(enabled:boolean)=>call<LibraryStatus>('set_library_enabled',{enabled}),
  syncLibrary:()=>call<LibraryStatus>('sync_library'),
  removeLibraryBook:(bookId:string)=>call<void>('remove_library_book',{bookId}),
};
export async function chooseFiles(directory=false) {
  if(!desktopAvailable()) throw new Error('请在 Windows 桌面应用中导入本地文件。');
  const {open} = await import('@tauri-apps/plugin-dialog');
  const selected = await open({directory,multiple:!directory,title:directory?'选择书籍或图片文件夹':'导入电子书或漫画',filters:directory?undefined:[{name:'书籍与漫画',extensions:['epub','txt','pdf','cbz','zip']}]});
  return selected ? (Array.isArray(selected)?selected:[selected]) : [];
}
export const resourceUrl = (base:string,entry:string,width?:number) => base + entry.split('/').map(encodeURIComponent).join('/') + (width?`?width=${Math.round(width)}`:'');
