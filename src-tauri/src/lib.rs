pub mod files;
pub mod events;
pub mod epub_comic;
pub mod model;
pub mod resource;
pub mod store;
pub mod text;
pub mod credentials;
pub mod dav_model;
pub mod dav_store;
pub mod downloads;
pub mod webdav;
pub mod sync_model;
pub mod sync_store;
pub mod sync;
mod sync_v2;
pub mod library_model;
pub mod library_store;
pub mod library_transfer;
pub mod library;
mod updater;
mod fulltext;
mod fulltext_index;
use updater::{app_update_available, check_app_update, download_app_update, install_app_update};


use files::Result;
use model::*;
use std::sync::Arc;
use store::Store;
use tauri::{Emitter, Manager, State};

type Backend = Arc<Store>;

/// Adapts a Tauri `AppHandle` to the portable `EventSink`. The domain services only know the
/// trait, so the same sources compile inside the Tauri-free mobile core with a different sink.
struct TauriSink(tauri::AppHandle);
impl events::EventSink for TauriSink {
    fn emit(&self, name: &str) { let _ = self.0.emit(name, ()); }
}

async fn blocking<T,F>(store:Backend,work:F)->Result<T>
where T:Send+'static,F:FnOnce(&Store)->Result<T>+Send+'static {
    tauri::async_runtime::spawn_blocking(move ||work(&store)).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn list_books(state:State<'_,LibraryBackend>)->Result<Vec<library_model::ShelfBook>> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.shelf()).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn get_book(state:State<'_,Backend>,book_id:String)->Result<Book> {blocking(state.inner().clone(),move |s|s.get(&book_id).map(|b|b.book)).await}

#[tauri::command]
async fn import_paths(state:State<'_,Backend>,library:State<'_,LibraryBackend>,paths:Vec<String>)->Result<ImportReport> {
    let store=state.inner().clone();let service=library.inner().clone();
    tauri::async_runtime::spawn_blocking(move||{let report=store.import_paths(paths);service.imported_books(&report.imported)?;Ok(report)}).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn remove_book(state:State<'_,LibraryBackend>,book_id:String)->Result<()> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.hide_book(&book_id)).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn get_reader_manifest(state:State<'_,Backend>,book_id:String,encoding_override:Option<String>)->Result<ReaderManifest> {blocking(state.inner().clone(),move |s|s.manifest(&book_id,encoding_override.as_deref())).await}

#[tauri::command]
async fn remap_txt(state:State<'_,Backend>,book_id:String,locator:Locator,encoding:String)->Result<u64> {
    blocking(state.inner().clone(), move |s| {
        let stored = s.get(&book_id)?;
        if stored.book.format != "txt" { return Err("Expected a TXT book".into()); }
        let Locator::Txt { utf16_offset, encoding: old, text_version: 1 } = locator else {
            return Err("Invalid TXT position".into());
        };
        let raw = std::fs::read(s.unchanged_source(&stored)?).map_err(|e|e.to_string())?;
        text::remap_position(&raw, &old, utf16_offset, &encoding)
    }).await
}

#[tauri::command]
async fn save_progress(state:State<'_,Backend>,book_id:String,locator:Locator,percentage:f64)->Result<LocalProgress> {blocking(state.inner().clone(),move |s|s.save_progress(&book_id,locator,percentage)).await}

#[tauri::command]
async fn get_bookmarks(state:State<'_,Backend>,book_id:String)->Result<Vec<Bookmark>> {blocking(state.inner().clone(),move |s|s.bookmarks(&book_id)).await}

#[tauri::command]
async fn toggle_bookmark(state:State<'_,Backend>,book_id:String,locator:Locator,excerpt:Option<String>)->Result<Vec<Bookmark>> {blocking(state.inner().clone(),move |s|s.toggle_bookmark(&book_id,locator,excerpt)).await}

#[tauri::command]
async fn get_settings(state:State<'_,Backend>)->Result<Option<ReaderSettings>> {blocking(state.inner().clone(),Store::settings).await}

#[tauri::command]
async fn save_settings(state:State<'_,Backend>,settings:ReaderSettings)->Result<()> {blocking(state.inner().clone(),move |s|s.save_settings(settings)).await}

#[tauri::command]
async fn update_book_metadata(state:State<'_,Backend>,book_id:String,title:Option<String>,author:Option<String>)->Result<()> {blocking(state.inner().clone(),move |s|s.update_metadata(&book_id,title,author)).await}

#[tauri::command]
async fn set_book_cover(state:State<'_,Backend>,book_id:String,entry_name:String)->Result<()> {blocking(state.inner().clone(),move |s|s.set_cover(&book_id,&entry_name)).await}

type DavBackend=Arc<downloads::DavService>;
type SyncBackend=Arc<sync::SyncService>;
type LibraryBackend=Arc<library::LibraryService>;

#[tauri::command]
async fn list_dav_sources(state:State<'_,Backend>)->Result<Vec<dav_model::DavSource>> {blocking(state.inner().clone(),Store::dav_sources).await}
#[tauri::command]
async fn save_dav_source(state:State<'_,DavBackend>,sync_state:State<'_,SyncBackend>,library:State<'_,LibraryBackend>,source:dav_model::SaveDavSource)->Result<dav_model::DavSource> {
    let service=state.inner().clone();let sync=sync_state.inner().clone();let library=library.inner().clone();
    tauri::async_runtime::spawn_blocking(move||{let saved=service.save_source(source)?;sync.source_changed(&saved.id)?;library.source_changed(&saved.id)?;Ok(saved)}).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn remove_dav_source(state:State<'_,DavBackend>,sync_state:State<'_,SyncBackend>,library:State<'_,LibraryBackend>,source_id:String)->Result<()> {
    let service=state.inner().clone();let sync=sync_state.inner().clone();let library=library.inner().clone();
    tauri::async_runtime::spawn_blocking(move||{service.remove_source(&source_id)?;library.source_changed(&source_id)?;if sync.status()?.target.is_some_and(|t|t.source_id==source_id){sync.set_target(None)?;}Ok(())}).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn test_dav_source(state:State<'_,DavBackend>,source_id:String)->Result<()> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.test_source(&source_id)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn browse_dav(state:State<'_,DavBackend>,source_id:String,path:String)->Result<Vec<dav_model::DavEntry>> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.browse(&source_id,&path)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn start_download(state:State<'_,DavBackend>,source_id:String,path:String,is_directory:bool)->Result<dav_model::DownloadTask> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.start_download(source_id,path,is_directory)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn list_downloads(state:State<'_,Backend>)->Result<Vec<dav_model::DownloadTask>> {blocking(state.inner().clone(),Store::download_tasks).await}
#[tauri::command]
async fn cancel_download(state:State<'_,DavBackend>,library:State<'_,LibraryBackend>,task_id:String)->Result<()> {
    let service=state.inner().clone();let library=library.inner().clone();
    tauri::async_runtime::spawn_blocking(move||match library.cancel_download(&task_id){Err(e) if e=="这不是藏书同步的下载任务"=>service.cancel_download(&task_id),other=>other}).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn retry_download(state:State<'_,DavBackend>,library:State<'_,LibraryBackend>,task_id:String)->Result<dav_model::DownloadTask> {
    let service=state.inner().clone();let library=library.inner().clone();
    tauri::async_runtime::spawn_blocking(move||match library.retry_download(&task_id){Err(e) if e=="这不是藏书同步的下载任务"=>service.retry_download(&task_id),other=>other}).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn get_book_cache(state:State<'_,Backend>,book_id:String)->Result<dav_model::BookCache> {blocking(state.inner().clone(),move|s|s.book_cache(&book_id)).await}
#[tauri::command]
async fn clear_book_cache(state:State<'_,DavBackend>,book_id:String)->Result<()> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.clear_cache(&book_id)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn ensure_book(state:State<'_,LibraryBackend>,book_id:String)->Result<Book> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.ensure_book(&book_id)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn set_active_book(state:State<'_,DavBackend>,store:State<'_,Backend>,book_id:Option<String>)->Result<()> {
    let previous=store.active_book.lock().map_err(|e|e.to_string())?.clone();
    let closing=book_id.is_none();state.set_active_book(book_id)?;
    if closing {if let Some(previous)=previous{store.make_record_due(&previous)?;}}
    Ok(())
}
#[tauri::command]
async fn get_sync_status(state:State<'_,SyncBackend>)->Result<sync_model::SyncStatus> {state.status()}
#[tauri::command]
async fn set_sync_target(state:State<'_,SyncBackend>,target:Option<sync_model::SyncTarget>)->Result<sync_model::SyncStatus> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.set_target(target)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn sync_now(state:State<'_,SyncBackend>)->Result<sync_model::SyncStatus> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.sync_now()).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn get_sync_candidates(state:State<'_,Backend>,book_id:String)->Result<Vec<sync_model::SyncCandidate>> {blocking(state.inner().clone(),move|s|s.sync_candidates(&book_id)).await}
#[tauri::command]
async fn refresh_book_sync(state:State<'_,SyncBackend>,book_id:String)->Result<Vec<sync_model::SyncCandidate>> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.refresh_book(&book_id)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn accept_sync_candidate(state:State<'_,Backend>,book_id:String,device_id:String,sequence:u64)->Result<LocalProgress> {blocking(state.inner().clone(),move|s|s.preview_sync_candidate(&book_id,&device_id,sequence)).await}
#[tauri::command]
async fn ignore_sync_candidate(state:State<'_,Backend>,book_id:String,device_id:String,sequence:u64)->Result<()> {blocking(state.inner().clone(),move|s|s.decide_sync_candidate(&book_id,&device_id,sequence)).await}
#[tauri::command]
async fn confirm_sync_candidate(state:State<'_,Backend>,book_id:String,device_id:String,sequence:u64)->Result<()> {blocking(state.inner().clone(),move|s|s.decide_sync_candidate(&book_id,&device_id,sequence)).await}
#[tauri::command]
async fn complete_sync_candidate(state:State<'_,Backend>,book_id:String,device_id:String,sequence:u64,locator:Locator,percentage:f64,observed:Option<std::collections::BTreeMap<String,u64>>,automatic:Option<bool>)->Result<LocalProgress> {
    blocking(state.inner().clone(),move|s|s.complete_sync_candidate(&book_id,&device_id,sequence,locator,percentage,observed.unwrap_or_default(),automatic.unwrap_or(false))).await
}
#[tauri::command]
async fn get_library_status(state:State<'_,LibraryBackend>)->Result<library_model::LibraryStatus> {state.status()}
#[tauri::command]
async fn set_library_enabled(state:State<'_,LibraryBackend>,enabled:bool)->Result<library_model::LibraryStatus> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.set_enabled(enabled)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn sync_library(state:State<'_,LibraryBackend>)->Result<library_model::LibraryStatus> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.sync_now()).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn remove_library_book(state:State<'_,LibraryBackend>,book_id:String)->Result<()> {
    let service=state.inner().clone();tauri::async_runtime::spawn_blocking(move||service.remove_shared(&book_id)).await.map_err(|e|e.to_string())?
}

#[cfg_attr(mobile,tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(windows)]
            updater::setup(app).map_err(std::io::Error::other)?;
            app.manage(updater::UpdateState::default());
            let root=std::env::var_os("PURE_READER_DATA_DIR").map(std::path::PathBuf::from).unwrap_or(app.path().app_data_dir()?);
            // Schema setup runs before the UI exists; all subsequent I/O is dispatched off the UI thread.
            let store=Arc::new(Store::open(root).map_err(std::io::Error::other)?);
            let dav=Arc::new(downloads::DavService::new(store.clone()));
            dav.set_sink(Arc::new(TauriSink(app.handle().clone())));
            let sync=Arc::new(sync::SyncService::new(store.clone()));
            let library=Arc::new(library::LibraryService::new(store.clone(),dav.clone()));
            sync.start(Arc::new(TauriSink(app.handle().clone())));
            library.start(Arc::new(TauriSink(app.handle().clone())));
            app.manage(store);app.manage(dav);app.manage(sync);app.manage(library);
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("reader",|context,request,responder| {
            let state=context.app_handle().try_state::<Backend>().map(|s|s.inner().clone());
            tauri::async_runtime::spawn_blocking(move || {
                let response=match state {
                    Some(store)=>resource::respond(&store,request),
                    None=>tauri::http::Response::builder().status(503).body(b"Library not initialized".to_vec()).unwrap(),
                };
                responder.respond(response);
            });
        })
        .invoke_handler(tauri::generate_handler![fulltext::search_plan,fulltext::search_append,fulltext::search_library,list_books,get_book,import_paths,remove_book,get_reader_manifest,remap_txt,save_progress,get_bookmarks,toggle_bookmark,get_settings,save_settings,update_book_metadata,set_book_cover,list_dav_sources,save_dav_source,remove_dav_source,test_dav_source,browse_dav,start_download,list_downloads,cancel_download,retry_download,get_book_cache,clear_book_cache,ensure_book,set_active_book,get_sync_status,set_sync_target,sync_now,get_sync_candidates,refresh_book_sync,accept_sync_candidate,ignore_sync_candidate,confirm_sync_candidate,complete_sync_candidate,get_library_status,set_library_enabled,sync_library,remove_library_book,app_update_available,check_app_update,download_app_update,install_app_update])
        .run(tauri::generate_context!())
        .expect("Pure Reader could not start");
}
