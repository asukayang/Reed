//! Download service: at most two streams at once, persisted tasks, managed cache under `<root>/cache`.
//!
//! Network I/O never holds `Store::write_gate`; it is only taken inside `import_one`/registration.
use crate::webdav::{DavClient, DavStream};
use crate::{credentials::{credential_ref, SecretStore}, dav_model::*, events::EventSink, files::{self, Result}, model::Book, store::Store};
#[cfg(not(feature = "mobile-core"))]
use crate::credentials::KeyringSecrets;
use std::{collections::HashMap, fs, io::{Read, Write}, path::{Path, PathBuf}, sync::atomic::{AtomicBool, Ordering}, sync::{Arc, Condvar, Mutex}, time::{Duration, Instant}};

const MAX_PARALLEL: usize = 2;
const ACTIVE: [&str; 3] = ["queued", "downloading", "indexing"];

enum Stop { Cancelled, Failed(String) }
type Work<T> = std::result::Result<T, Stop>;
impl From<String> for Stop { fn from(e: String) -> Self { Stop::Failed(e) } }
impl From<&str> for Stop { fn from(e: &str) -> Self { Stop::Failed(e.to_owned()) } }
impl From<std::io::Error> for Stop { fn from(e: std::io::Error) -> Self { Stop::Failed(e.to_string()) } }

/// One file name component that is safe on the local disk. Only used for cache names, never for remote paths.
fn safe_name(name: &str) -> String {
    let mut out: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    out = out.trim_end_matches([' ', '.']).to_owned();
    if out.is_empty() { out = "_".into(); }
    let stem = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || ["COM", "LPT"].iter().any(|p| stem.strip_prefix(p).is_some_and(|n| n.len() == 1 && n != "0" && n.chars().all(|c| c.is_ascii_digit()))) {
        out = format!("_{out}");
    }
    out
}

/// `\\?\D:\x` and `D:\x` are the same location; compare both forms case-insensitively.
fn plain(path: &Path) -> String {
    let text = path.to_string_lossy();
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    text.trim_end_matches('\\').to_lowercase()
}

fn inside(root: &Path, path: &Path) -> bool {
    let (root, path) = (plain(root), plain(path));
    path == root || path.starts_with(&format!("{root}\\"))
}

struct Shared {
    store: Arc<Store>,
    secrets: Arc<dyn SecretStore>,
    slots: Mutex<usize>,
    slot_free: Condvar,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    // Held from "rename finished file" to "registered in SQLite", and by clear_cache, so a
    // half-registered book can never have its directory removed underneath it.
    registration: Mutex<()>,
    // Serializes "mark book active" with the active-book check inside clear_cache.
    active_guard: Mutex<()>,
    app: Mutex<Option<Arc<dyn EventSink>>>,
}

impl Shared {
    fn notify(&self) { if let Some(sink) = self.app.lock().ok().and_then(|a| a.clone()) { sink.emit("reader:downloads-changed"); } }
    fn cache_dir(&self) -> PathBuf { self.store.root.join("cache") }
    fn tmp_dir(&self) -> PathBuf { self.store.root.join("cache").join("tmp") }

    /// A removed connection stays readable for its cache but is never contacted again.
    fn client(&self, source_id: &str) -> Result<(DavSource, DavClient)> {
        if !self.store.dav_source_enabled(source_id)? { return Err("该 WebDAV 连接已移除，不再联网".into()); }
        let source = self.store.dav_source(source_id)?;
        let client = DavClient::with_secrets(&source, self.secrets.as_ref())?;
        Ok((source, client))
    }

    /// "" = the configured book root; otherwise a decoded endpoint path inside that root.
    fn resolve(&self, source: &DavSource, path: &str) -> Result<String> {
        let path = crate::webdav::normalize_path(path)?;
        let root = crate::webdav::normalize_path(&source.root_path)?;
        if root.is_empty() { return Ok(path); }
        if path != root && !path.starts_with(&format!("{root}/")) {
            return Err("只能访问该连接配置的书籍根目录".into());
        }
        Ok(path)
    }

    fn final_path(&self, task: &DownloadTask) -> PathBuf {
        let name = task.remote_path.rsplit('/').next().unwrap_or(&task.name);
        self.cache_dir().join(&task.id).join(safe_name(name))
    }

    fn acquire_slot(&self, cancel: &AtomicBool) -> Work<()> {
        let mut slots = self.slots.lock().map_err(|e| e.to_string())?;
        while *slots >= MAX_PARALLEL {
            if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
            slots = self.slot_free.wait(slots).map_err(|e| e.to_string())?;
        }
        if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
        *slots += 1;
        Ok(())
    }

    fn release_slot(&self) {
        if let Ok(mut slots) = self.slots.lock() { *slots -= 1; }
        self.slot_free.notify_all();
    }

    fn spawn(self: &Arc<Self>, task_id: &str) {
        let shared = self.clone();
        let run_id = task_id.to_owned();
        let task_id = run_id.clone();
        let started = std::thread::Builder::new().name("dav-download".into()).spawn(move || {
            shared.run(&run_id);
        });
        if started.is_err() {
            let _ = self.store.update_download(&task_id, "failed", Some("无法启动下载线程")); self.notify();
            self.cancels.lock().ok().map(|mut c| c.remove(&task_id));
        }
    }

    fn run(self: &Arc<Self>, task_id: &str) {
        let _transfer = self.store.book_transfer_gate.read().unwrap_or_else(|poisoned| poisoned.into_inner());
        let cancel = self.cancels.lock().ok().and_then(|c| c.get(task_id).cloned());
        let Some(cancel) = cancel else { return; };
        let acquired = self.acquire_slot(&cancel).is_ok();
        let outcome = if acquired { self.run_task(task_id, &cancel) } else { Err(Stop::Cancelled) };
        if let Err(stop) = outcome {
            let _ = fs::remove_file(self.tmp_dir().join(format!("{task_id}.part")));
            let _ = fs::remove_dir_all(self.tmp_dir().join(task_id));
            let (status, error) = match stop { Stop::Cancelled => ("cancelled", None), Stop::Failed(message) => ("failed", Some(message)) };
            let _ = self.store.update_download(task_id, status, error.as_deref()); self.notify();
        }
        if let Ok(mut cancels) = self.cancels.lock() { cancels.remove(task_id); }
        if acquired { self.release_slot(); }
    }

    fn run_task(&self, task_id: &str, cancel: &AtomicBool) -> Work<()> {
        let task = self.store.download_task(task_id)?;
        let (_source, client) = self.client(&task.source_id)?;
        let final_path = self.final_path(&task);
        if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
        self.store.update_download(task_id, "downloading", None)?; self.notify();
        {
            if !final_path.exists() {
                // Network first, lock second: a slow download must not block clear_cache of other books.
                let (bytes, total) = if task.is_directory { self.download_folder(&client, &task, cancel)? } else { self.download_file(&client, &task, cancel)? };
                if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
                let _registration = self.registration.lock().map_err(|e| e.to_string())?;
                let staged = if task.is_directory { self.tmp_dir().join(&task.id) } else { self.tmp_dir().join(format!("{}.part", task.id)) };
                if final_path.exists() {
                    let _ = fs::remove_file(&staged).or_else(|_| fs::remove_dir_all(&staged));
                } else {
                fs::create_dir_all(final_path.parent().ok_or("Invalid cache path")?)?;
                fs::rename(&staged, &final_path).map_err(|e| format!("无法保存下载文件: {e}"))?;
                self.store.download_progress(task_id, bytes, total)?; self.notify();
                }
            }
            if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
            self.store.update_download(task_id, "indexing", None)?; self.notify();
            let book = self.store.import_one(&final_path)?;
            let registered = files::normalized_source(&final_path).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| final_path.to_string_lossy().into_owned());
            self.store.register_download(task_id, &book.id, &task.source_id, &task.remote_path, &registered)?;
        }
        self.notify();
        Ok(())
    }

    fn progress(&self, task_id: &str, downloaded: u64, total: Option<u64>, last: &mut Instant) -> Work<()> {
        if last.elapsed() >= Duration::from_millis(400) {
            self.store.download_progress(task_id, downloaded, total)?; self.notify();
            *last = Instant::now();
        }
        Ok(())
    }

    /// Reads the body on a pump thread so that cancel is noticed within ~200 ms and a stalled
    /// server is reported, even though the blocking client has no per-read timeout.
    fn copy(&self, mut stream: DavStream, cancel: &AtomicBool, mut sink: impl FnMut(&[u8], u64) -> Work<()>) -> Work<u64> {
        let (tx, rx) = std::sync::mpsc::sync_channel::<std::io::Result<Vec<u8>>>(2);
        std::thread::spawn(move || {
            let mut buffer = vec![0u8; 64 * 1024];
            loop {
                let len = match stream.read(&mut buffer) { Ok(0) => break, Ok(n) => n, Err(e) => { let _ = tx.send(Err(e)); break; } };
                if tx.send(Ok(buffer[..len].to_vec())).is_err() { break; }
            }
        });
        let mut count = 0u64;
        let mut idle = Instant::now();
        loop {
            if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(Ok(chunk)) => { sink(&chunk, count)?; count += chunk.len() as u64; idle = Instant::now(); },
                Ok(Err(e)) => return Err(Stop::Failed(format!("下载中断: {e}"))),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) if idle.elapsed() >= Duration::from_secs(90) => {
                    return Err(Stop::Failed("下载中断: 服务器停止响应".into()));
                },
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {},
                // Sender dropped and channel drained: the body ended cleanly.
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        Ok(count)
    }

    /// Streams one file to `tmp/<task>.part`. Returns (bytes written, size the server announced).
    fn download_file(&self, client: &DavClient, task: &DownloadTask, cancel: &AtomicBool) -> Work<(u64, Option<u64>)> {
        let stream = client.open_stream(&task.remote_path)?;
        let total = stream.total_bytes;
        fs::create_dir_all(&self.tmp_dir())?;
        let mut file = fs::File::create(self.tmp_dir().join(format!("{}.part", task.id)))?;
        let mut last = Instant::now();
        let task_id = task.id.clone();
        let count = self.copy(stream, cancel, |chunk, done| {
            file.write_all(chunk)?;
            self.progress(&task_id, done + chunk.len() as u64, total, &mut last)
        })?;
        file.sync_all()?;
        match total {
            Some(total) if total != count => return Err(Stop::Failed(format!("下载不完整（收到 {count} 字节，应为 {total} 字节"))),
            _ => {},
        }
        Ok((count, total))
    }

    /// Collects images recursively, then downloads them under `tmp/<task>/`.
    /// Each item is (true local relative name, true remote path, listed size).
    fn download_folder(&self, client: &DavClient, task: &DownloadTask, cancel: &AtomicBool) -> Work<(u64, Option<u64>)> {
        let mut items: Vec<(String, String, Option<u64>)> = vec![];
        let mut taken = std::collections::HashSet::new();
        self.collect(client, &task.remote_path, "", 0, cancel, &mut items, &mut taken)?;
        if items.is_empty() { return Err(Stop::Failed("目录中没有可用的 PNG/JPEG/WebP 图片".into())); }
        let root = self.tmp_dir().join(&task.id);
        fs::create_dir_all(&root)?;
        let listed_total: Option<u64> = items.iter().try_fold(0u64, |sum, (_, _, size)| size.map(|s| sum + s));
        let (mut total, mut last) = (0u64, Instant::now());
        for (relative, remote, listed) in &items {
            if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
            let stream = client.open_stream(remote)?;
            let announced = stream.total_bytes;
            let target = root.join(relative);
            // Belt and braces: a page must never resolve outside this task's temp folder.
            let inside = Path::new(relative).components().all(|c| matches!(c, std::path::Component::Normal(_)))
                && target.starts_with(&root) && target != root;
            if !inside { return Err(Stop::Failed(format!("远端路径无法映射到本地缓存目录: {relative}"))); }
            fs::create_dir_all(target.parent().ok_or("Invalid cache path")?)?;
            let mut file = fs::File::create(&target)?;
            let count = self.copy(stream, cancel, |chunk, _| file.write_all(chunk).map_err(Stop::from))?;
            if listed.is_some_and(|listed| listed != count) || announced.is_some_and(|announced| announced != count) {
                return Err(Stop::Failed(format!("下载不完整: {relative}")));
            }
            total += count;
            self.progress(&task.id, total, listed_total, &mut last)?;
        }
        Ok((total, listed_total))
    }

    /// One level of the remote tree. Names are kept exactly as the server reports them: a name
    /// Windows cannot store, or two names that differ only by case, fails the task instead of
    /// being renamed (a renamed page would change the folder hash and break progress matching).
    fn collect(&self, client: &DavClient, remote_dir: &str, relative_dir: &str, depth: usize, cancel: &AtomicBool, out: &mut Vec<(String, String, Option<u64>)>, taken: &mut std::collections::HashSet<String>) -> Work<()> {
        if depth > 32 { return Err(Stop::Failed("目录层级过深".into())); }
        if cancel.load(Ordering::Relaxed) { return Err(Stop::Cancelled); }
        for entry in client.list(remote_dir)? {
            if !files::visible_name(&format!("{relative_dir}/{}", entry.name)) { continue; }
            if !files::safe_entry(&entry.name) || entry.name.contains('\\') || entry.name.trim_end_matches([' ', '.']) != entry.name
                || entry.name.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c)) {
                return Err(Stop::Failed(format!("远端文件名无法在 Windows 上保存: {}", entry.name)));
            }
            let relative = if relative_dir.is_empty() { entry.name.clone() } else { format!("{relative_dir}/{}", entry.name) };
            if !taken.insert(relative.to_lowercase()) {
                return Err(Stop::Failed(format!("目录里有仅大小写不同的重名文件: {relative}")));
            }
            if entry.is_directory {
                self.collect(client, &entry.path, &relative, depth + 1, cancel, out, taken)?;
            } else if files::is_image(&entry.name) {
                out.push((relative, entry.path, entry.byte_size));
            }
        }
        Ok(())
    }

    /// Queues a task row and wakes a worker. Caller has already validated the inputs.
    /// Every attempt gets its own id: a cancelled task's worker may still be winding down and
    /// must never write into the new attempt's row, temp file or cache directory.
    fn queue(self: &Arc<Self>, source_id: String, remote_path: String, is_directory: bool) -> Result<DownloadTask> {
        let task = {
                let name = remote_path.rsplit('/').next().unwrap_or("").to_owned();
                let task = DownloadTask {
                    id: uuid::Uuid::new_v4().to_string(), source_id, remote_path,
                    name, is_directory,
                    status: "queued".into(), downloaded_bytes: 0, total_bytes: None, book_id: None, error: None,
                };
                self.store.insert_download(&task)?;
                task
        };
        self.cancels.lock().map_err(|e| e.to_string())?.insert(task.id.clone(), Arc::new(AtomicBool::new(false)));
        self.spawn(&task.id);
        Ok(task)
    }

    fn wait_terminal(&self, task_id: &str) -> Result<DownloadTask> {
        let deadline = Instant::now() + Duration::from_secs(6 * 3600);
        loop {
            let task = self.store.download_task(task_id)?;
            if !ACTIVE.contains(&task.status.as_str()) { return Ok(task); }
            if Instant::now() > deadline { return Err("下载等待超时".into()); }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

pub struct DavService { shared: Arc<Shared> }

impl DavService {
    #[cfg(not(feature = "mobile-core"))]
    pub fn new(store: Arc<Store>) -> Self {
        Self::with_secrets(store, Arc::new(KeyringSecrets))
    }

    /// Test hook: injects an in-memory credential store instead of Windows Credential Manager.
    pub fn with_secrets(store: Arc<Store>, secrets: Arc<dyn SecretStore>) -> Self {
        let service = Self { shared: Arc::new(Shared { store, secrets, slots: Mutex::new(0), slot_free: Condvar::new(), cancels: Mutex::new(HashMap::new()), registration: Mutex::new(()), active_guard: Mutex::new(()), app: Mutex::new(None) }) };
        if let Ok(tasks) = service.shared.store.unfinished_downloads() {
            for task in tasks { let _ = service.shared.store.update_download(&task.id, "failed", Some("上次运行中断了下载，可重试")); }
        }
        service
    }

    /// Optional: emits `reader:downloads-changed` (payload `()`) whenever a task's state or progress row changes.
    pub fn set_sink(&self, sink: Arc<dyn EventSink>) {
        if let Ok(mut slot) = self.shared.app.lock() { *slot = Some(sink); }
    }

    pub fn save_source(&self, input: SaveDavSource) -> Result<DavSource> {
        let mut input = input;
        if input.id.is_none() { input.id = Some(uuid::Uuid::new_v4().to_string()); }
        // Validate the whole form before touching the credential store: a rejected save must not
        // silently replace the password that is already stored.
        self.shared.store.validate_dav_source_form(&input)?;
        let reference = credential_ref(input.id.as_deref().ok_or("Missing source id")?);
        let previous = self.shared.secrets.get(&reference).ok();
        let written = match input.password.as_deref() {
            Some("") => self.shared.secrets.delete(&reference),
            Some(password) => self.shared.secrets.set(&reference, password),
            None => Ok(()),
        };
        written?;
        let changes_secret = input.password.is_some();
        match self.shared.store.save_dav_source(input) {
            Ok(source) => Ok(source),
            Err(error) if changes_secret => {
                // Put the previous secret back so the stored config and the credential stay consistent.
                match previous {
                    Some(old) => self.shared.secrets.set(&reference, &old)?,
                    None => { self.shared.secrets.delete(&reference)?; },
                }
                Err(error)
            },
            Err(error) => Err(error),
        }
    }

    /// Removes the connection and its password. Books, caches and locations are kept.
    pub fn remove_source(&self, id: &str) -> Result<()> {
        let source = self.shared.store.dav_source(id)?;
        let mut active = vec![];
        for task in self.shared.store.download_tasks()? { if task.source_id == id && ACTIVE.contains(&task.status.as_str()) { active.push(task.id); } }
        {
            let cancels = self.shared.cancels.lock().map_err(|e| e.to_string())?;
            for task_id in active { if let Some(flag) = cancels.get(&task_id) { flag.store(true, Ordering::Relaxed); } }
        }
        self.shared.slot_free.notify_all();
        if let Some(r) = &source.credential_ref { self.shared.secrets.delete(r)?; }
        self.shared.store.remove_dav_source(id)
    }

    pub fn browse(&self, source_id: &str, path: &str) -> Result<Vec<DavEntry>> {
        let (source, client) = self.shared.client(source_id)?;
        let path = self.shared.resolve(&source, if path.trim().is_empty() { &source.root_path } else { path })?;
        client.list(&path)
    }

    pub fn test_source(&self, source_id: &str) -> Result<()> {
        let (source, client) = self.shared.client(source_id)?;
        client.test_read(&source.root_path)
    }

    pub fn start_download(self: &Arc<Self>, source_id: String, path: String, is_directory: bool) -> Result<DownloadTask> {
        let (source, _client) = self.shared.client(&source_id)?;
        let path = self.shared.resolve(&source, &path)?;
        if !is_directory && files::format_for(Path::new(&path)).is_none() {
            return Err("不支持该文件格式，请选择 EPUB/TXT/PDF/CBZ/ZIP".into());
        }
        self.shared.queue(source_id, path, is_directory)
    }

    pub fn cancel_download(&self, task_id: &str) -> Result<()> {
        let task = self.shared.store.download_task(task_id)?;
        if !ACTIVE.contains(&task.status.as_str()) { return Ok(()); }
        if task.status == "indexing" { return Err("文件已下载完，正在入库，无法取消".into()); }
        let flag = self.shared.cancels.lock().map_err(|e| e.to_string())?.get(task_id).cloned().ok_or("下载任务已结束")?;
        flag.store(true, Ordering::Relaxed);
        self.shared.slot_free.notify_all();
        self.shared.store.update_download(task_id, "cancelled", None)?;
        self.shared.notify();
        Ok(())
    }

    pub fn retry_download(self: &Arc<Self>, task_id: &str) -> Result<DownloadTask> {
        let task = self.shared.store.download_task(task_id)?;
        if !matches!(task.status.as_str(), "failed" | "cancelled") { return Err("只有失败或已取消的任务可以重试".into()); }
        let (source, _client) = self.shared.client(&task.source_id)?;
        self.shared.resolve(&source, &task.remote_path)?;
        // The old row stays as history (failed/cancelled); the new attempt gets a new id.
        self.shared.queue(task.source_id, task.remote_path, task.is_directory)
    }

    /// Makes the book readable: an existing local copy is used as is, otherwise the remote
    /// original is downloaded (waiting for a running task for the same path).
    pub fn ensure_book(self: &Arc<Self>, book_id: &str) -> Result<Book> {
        let book = self.shared.store.get(book_id)?.book;
        if self.shared.store.book_cache(book_id)?.cached { return Ok(book); }
        let location = self.shared.store.dav_location(book_id)?.ok_or("本地原文件不存在，且这本书没有远端来源")?;
        let task = match self.shared.store.download_for(&location.source_id, &location.remote_path)? {
            Some(task) if ACTIVE.contains(&task.status.as_str()) => task,
            _ => self.start_download(location.source_id, location.remote_path, book.format == "folder")?,
        };
        let finished = self.shared.wait_terminal(&task.id)?;
        match finished.status.as_str() {
            "completed" => {},
            "cancelled" => return Err("下载已取消".into()),
            _ => return Err(finished.error.unwrap_or_else(|| "下载失败".into())),
        }
        if self.shared.store.book_cache(book_id)?.cached { return Ok(self.shared.store.get(book_id)?.book); }
        // The remote file was replaced: it was imported as a new book. Old progress never follows it.
        let new_id = finished.book_id.ok_or_else(|| "远端文件已变化，但未能入库".to_string())?;
        self.shared.store.get(&new_id).map(|s| s.book)
    }

    /// The reader sets this while a book is open; such a book's cache cannot be cleared.
    pub fn set_active_book(&self, book_id: Option<String>) -> Result<()> {
        let _guard = self.shared.active_guard.lock().map_err(|e| e.to_string())?;
        *self.shared.store.active_book.lock().map_err(|e| e.to_string())? = book_id;
        Ok(())
    }

    /// Deletes managed download copies only. Never the user's own originals, never reading state.
    pub fn clear_cache(&self, book_id: &str) -> Result<()> {
        if self.shared.store.dav_location(book_id)?.is_none() { return Err("这本书没有可清理的下载缓存".into()); }
        let _registration = self.shared.registration.lock().map_err(|e| e.to_string())?;
        // Marking a book active goes through the same guard, so it cannot slip in between the
        // check below and the deletion.
        let _active = self.shared.active_guard.lock().map_err(|e| e.to_string())?;
        if self.shared.store.active_book.lock().map_err(|e| e.to_string())?.as_deref() == Some(book_id) {
            return Err("正在阅读的书不能清理缓存".into());
        }
        let cache_dir = self.shared.cache_dir();
        let rows: Vec<String> = self.shared.store.connection()?.prepare("SELECT local_cache_path FROM book_locations WHERE book_id=?1 AND local_cache_path IS NOT NULL")
            .map_err(|e| e.to_string())?.query_map([book_id], |r| r.get(0)).map_err(|e| e.to_string())?.collect::<std::result::Result<_, _>>().map_err(|e| e.to_string())?;
        for path in rows {
            let path = self.shared.store.resolve_uri(&path);
            if !inside(&cache_dir, &path) { return Err("缓存路径不在托管目录内，已停止清理".into()); }
            if path.is_dir() { fs::remove_dir_all(&path).map_err(|e| e.to_string())?; } else if path.exists() { fs::remove_file(&path).map_err(|e| e.to_string())?; }
            let _ = fs::remove_dir(path.parent().unwrap_or(&cache_dir));
        }
        self.shared.store.clear_book_cache(book_id)
    }
}
