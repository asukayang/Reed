//! The mobile Core: one handle wraps the four domain services and routes `pr_call` commands to the
//! same operations the desktop Tauri commands perform. No Tauri runtime is involved — blocking I/O
//! (SQLite, file, HTTP) runs on the caller's thread, which the host schedules off the UI thread.

use crate::{
    credentials::SecretStore, dav_model::{DownloadTask, SaveDavSource}, downloads::DavService, events::EventSink,
    files::Result, library::LibraryService, model::Locator, store::Store,
    sync::SyncService, sync_model::SyncTarget,
};
use serde::Serialize;
use serde_json::Value;
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

pub struct Core {
    pub store: Arc<Store>,
    pub dav: Arc<DavService>,
    pub sync: Arc<SyncService>,
    pub library: Arc<LibraryService>,
}

impl Core {
    /// Opens the store under `root`, injects the host device name, credentials and event sink, and
    /// starts the foreground background loops. Call once per process (per `pr_open`).
    pub fn open(root: PathBuf, device_name: &str, sink: Arc<dyn EventSink>, secrets: Arc<dyn SecretStore>) -> Result<Arc<Core>> {
        let store = Arc::new(Store::open(root)?);
        store.set_device_name(device_name)?;
        let dav = Arc::new(DavService::with_secrets(store.clone(), secrets.clone()));
        dav.set_sink(sink.clone());
        let sync = Arc::new(SyncService::with_secrets(store.clone(), secrets.clone()));
        let library = Arc::new(LibraryService::with_secrets(store.clone(), dav.clone(), secrets.clone()));
        sync.start(sink.clone());
        library.start(sink);
        Ok(Arc::new(Core { store, dav, sync, library }))
    }

    pub fn set_foreground(&self, foreground: bool) {
        self.sync.set_foreground(foreground);
        self.library.set_foreground(foreground);
    }

    pub fn resource(&self, method: &str, path: &str, query: Option<&str>, range: Option<&str>) -> crate::resource::HttpResponse {
        crate::resource::serve_mobile(&self.store, method, path, query, range)
    }

    /// Routes one command. `args` is the parsed camelCase argument object ({} when none).
    pub fn call(&self, command: &str, args: Value) -> Result<Value> {
        match command {
            "list_books" => to_value(self.library.shelf()?),
            "search_plan" => to_value(crate::fulltext_index::plan(&self.store, arg_strings(&args, "ids")?)?),
            "search_append" => {
                let parts = serde_json::from_value(args["parts"].clone()).map_err(|e| e.to_string())?;
                crate::fulltext_index::append(&self.store, arg_str(&args,"book")?, arg_str(&args,"stamp")?, parts, arg_bool(&args,"done")?)?;
                Ok(Value::Null)
            },
            "search_library" => to_value(crate::fulltext_index::library(&self.store, arg_str(&args,"query")?)?),
            "get_book" => to_value(self.store.get(&arg_str(&args, "bookId")?)?.book),
            "import_paths" => {
                let paths: Vec<String> = arg_strings(&args, "paths")?;
                #[cfg(target_os = "android")]
                let report = self.store.import_android(paths);
                #[cfg(not(target_os = "android"))]
                let report = self.store.import_paths(paths);
                self.library.imported_books(&report.imported)?;
                to_value(report)
            },
            "remove_book" => { self.library.hide_book(&arg_str(&args, "bookId")?)?; Ok(Value::Null) },
            "remap_txt" => {
                let stored = self.store.get(&arg_str(&args,"bookId")?)?;
                if stored.book.format != "txt" { return Err("Expected a TXT book".into()); }
                let locator: Locator = serde_json::from_value(args["locator"].clone()).map_err(|e| e.to_string())?;
                let Locator::Txt { utf16_offset, encoding, text_version: 1 } = locator else {
                    return Err("Invalid TXT position".into());
                };
                let path = self.store.unchanged_source(&stored)?;
                let raw = std::fs::read(path).map_err(|e| e.to_string())?;
                to_value(crate::text::remap_position(&raw, &encoding, utf16_offset, &arg_str(&args,"encoding")?)?)
            },
            "get_reader_manifest" => {
                let book_id = arg_str(&args, "bookId")?;
                let encoding = arg_opt_str(&args, "encodingOverride")?;
                to_value(self.store.manifest(&book_id, encoding.as_deref())?)
            },
            "save_progress" => {
                let book_id = arg_str(&args, "bookId")?;
                let locator: Locator = serde_json::from_value(args.get("locator").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())?;
                let percentage = arg_f64(&args, "percentage")?;
                to_value(self.store.save_progress(&book_id, locator, percentage)?)
            },
            "get_bookmarks" => to_value(self.store.bookmarks(&arg_str(&args, "bookId")?)?),
            "toggle_bookmark" => {
                let book_id = arg_str(&args, "bookId")?;
                let locator: Locator = serde_json::from_value(args.get("locator").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())?;
                let excerpt = arg_opt_str(&args, "excerpt")?;
                to_value(self.store.toggle_bookmark(&book_id, locator, excerpt)?)
            },
            "get_settings" => to_value(self.store.settings()?),
            "save_settings" => {
                let settings = serde_json::from_value(args.get("settings").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())?;
                self.store.save_settings(settings)?;
                Ok(Value::Null)
            },
            "update_book_metadata" => {
                let book_id = arg_str(&args, "bookId")?;
                let title = arg_opt_str(&args, "title")?;
                let author = arg_opt_str(&args, "author")?;
                self.store.update_metadata(&book_id, title, author)?;
                Ok(Value::Null)
            },
            "set_book_cover" => {
                let book_id = arg_str(&args, "bookId")?;
                let entry_name = arg_str(&args, "entryName")?;
                self.store.set_cover(&book_id, &entry_name)?;
                Ok(Value::Null)
            },
            "list_dav_sources" => to_value(self.store.dav_sources()?),
            "save_dav_source" => {
                let source: SaveDavSource = serde_json::from_value(args.get("source").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())?;
                let saved = self.dav.save_source(source)?;
                self.sync.source_changed(&saved.id)?;
                self.library.source_changed(&saved.id)?;
                to_value(saved)
            },
            "remove_dav_source" => {
                let source_id = arg_str(&args, "sourceId")?;
                self.dav.remove_source(&source_id)?;
                self.library.source_changed(&source_id)?;
                if self.sync.status()?.target.is_some_and(|t| t.source_id == source_id) { self.sync.set_target(None)?; }
                Ok(Value::Null)
            },
            "test_dav_source" => { self.dav.test_source(&arg_str(&args, "sourceId")?)?; Ok(Value::Null) },
            "browse_dav" => {
                let source_id = arg_str(&args, "sourceId")?;
                let path = arg_str(&args, "path")?;
                to_value(self.dav.browse(&source_id, &path)?)
            },
            "start_download" => {
                let source_id = arg_str(&args, "sourceId")?;
                let path = arg_str(&args, "path")?;
                let is_directory = arg_bool(&args, "isDirectory")?;
                to_value(self.dav.start_download(source_id, path, is_directory)?)
            },
            "list_downloads" => to_value(self.store.download_tasks()?),
            "cancel_download" => {
                let task_id = arg_str(&args, "taskId")?;
                match self.library.cancel_download(&task_id) {
                    Err(e) if e == "这不是藏书同步的下载任务" => self.dav.cancel_download(&task_id),
                    other => other,
                }?;
                Ok(Value::Null)
            },
            "retry_download" => {
                let task_id = arg_str(&args, "taskId")?;
                let task: DownloadTask = match self.library.retry_download(&task_id) {
                    Err(e) if e == "这不是藏书同步的下载任务" => self.dav.retry_download(&task_id),
                    other => other,
                }?;
                to_value(task)
            },
            "get_book_cache" => to_value(self.store.book_cache(&arg_str(&args, "bookId")?)?),
            "clear_book_cache" => { self.dav.clear_cache(&arg_str(&args, "bookId")?)?; Ok(Value::Null) },
            "ensure_book" => to_value(self.library.ensure_book(&arg_str(&args, "bookId")?)?),
            "set_active_book" => {
                let book_id = arg_opt_str(&args, "bookId")?;
                let previous = self.store.active_book.lock().map_err(|e| e.to_string())?.clone();
                let closing = book_id.is_none();
                self.dav.set_active_book(book_id)?;
                if closing { if let Some(previous) = previous { self.store.make_record_due(&previous)?; } }
                Ok(Value::Null)
            },
            "get_sync_status" => to_value(self.sync.status()?),
            "set_sync_target" => {
                let target: Option<SyncTarget> = if args.get("target").is_none_or(|v| v.is_null()) { None }
                    else { Some(serde_json::from_value(args.get("target").cloned().unwrap()).map_err(|e| e.to_string())?) };
                to_value(self.sync.set_target(target)?)
            },
            "sync_now" => to_value(self.sync.wake()?),
            "get_sync_candidates" => to_value(self.store.sync_candidates(&arg_str(&args, "bookId")?)?),
            "refresh_book_sync" => to_value(self.sync.refresh_book(&arg_str(&args, "bookId")?)?),
            "accept_sync_candidate" => {
                let book_id = arg_str(&args, "bookId")?;
                let device_id = arg_str(&args, "deviceId")?;
                let sequence = arg_u64(&args, "sequence")?;
                to_value(self.store.preview_sync_candidate(&book_id, &device_id, sequence)?)
            },
            "ignore_sync_candidate" => {
                let book_id = arg_str(&args, "bookId")?;
                let device_id = arg_str(&args, "deviceId")?;
                let sequence = arg_u64(&args, "sequence")?;
                self.store.decide_sync_candidate(&book_id, &device_id, sequence)?;
                Ok(Value::Null)
            },
            "confirm_sync_candidate" => {
                let book_id = arg_str(&args, "bookId")?;
                let device_id = arg_str(&args, "deviceId")?;
                let sequence = arg_u64(&args, "sequence")?;
                self.store.decide_sync_candidate(&book_id, &device_id, sequence)?;
                Ok(Value::Null)
            },
            "complete_sync_candidate" => {
                let book_id = arg_str(&args, "bookId")?;
                let device_id = arg_str(&args, "deviceId")?;
                let sequence = arg_u64(&args, "sequence")?;
                let locator: Locator = serde_json::from_value(args.get("locator").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())?;
                let percentage = arg_f64(&args, "percentage")?;
                let observed: BTreeMap<String, u64> = args.get("observed").map(|v| serde_json::from_value(v.clone()).unwrap_or_default()).unwrap_or_default();
                let automatic = args.get("automatic").and_then(|v| v.as_bool()).unwrap_or(false);
                to_value(self.store.complete_sync_candidate(&book_id, &device_id, sequence, locator, percentage, observed, automatic)?)
            },
            "get_library_status" => to_value(self.library.status()?),
            "set_library_enabled" => to_value(self.library.set_enabled(arg_bool(&args, "enabled")?)?),
            "sync_library" => to_value(self.library.sync_now()?),
            "remove_library_book" => { self.library.remove_shared(&arg_str(&args, "bookId")?)?; Ok(Value::Null) },
            "set_resource_base" => {
                let base = arg_str(&args, "baseUrl")?;
                self.store.set_resource_base(&base)?;
                Ok(Value::Null)
            },
            other => Err(format!("Unknown command: {other}")),
        }
    }
}

fn to_value<T: Serialize>(value: T) -> Result<Value> { serde_json::to_value(value).map_err(|e| e.to_string()) }

fn arg_str(v: &Value, key: &str) -> Result<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| format!("Missing string argument: {key}"))
}
fn arg_opt_str(v: &Value, key: &str) -> Result<Option<String>> {
    match v.get(key) { None | Some(Value::Null) => Ok(None), Some(s) => s.as_str().map(|s| Some(s.to_owned())).ok_or_else(|| format!("Invalid argument: {key}")) }
}
fn arg_strings(v: &Value, key: &str) -> Result<Vec<String>> {
    v.get(key).and_then(Value::as_array).ok_or_else(|| format!("Missing array argument: {key}"))?
        .iter().map(|x| x.as_str().map(str::to_owned).ok_or_else(|| format!("Invalid array element: {key}"))).collect()
}
fn arg_u64(v: &Value, key: &str) -> Result<u64> {
    v.get(key).and_then(Value::as_u64).ok_or_else(|| format!("Missing u64 argument: {key}"))
}
fn arg_f64(v: &Value, key: &str) -> Result<f64> {
    v.get(key).and_then(Value::as_f64).ok_or_else(|| format!("Missing f64 argument: {key}"))
}
fn arg_bool(v: &Value, key: &str) -> Result<bool> {
    v.get(key).and_then(Value::as_bool).ok_or_else(|| format!("Missing bool argument: {key}"))
}
