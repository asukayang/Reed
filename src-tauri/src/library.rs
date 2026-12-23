//! Full-library sync service: shared catalog, body upload/download, server-folder scan, covers.
//!
//! Cloud layout under the configured sync target root (all paths are server paths):
//!   Books/<hex>/manifest.json + objects   managed content, manifest published last
//!   Covers/<hex>.jpg                      small covers
//!   .pure-reader/library-v2/catalog/<deviceId>/index            (revisions of) the device index
//!   .pure-reader/library-v2/catalog/<deviceId>/<shard>          (revisions of) one catalog shard
//!
//! Every device writes only its own immutable numbered revisions (`put_revision`); readers merge all
//! devices' shards and reject older sequences. Records travel inside the catalog entries, so a new
//! device gets bookmarks and progress for books it has not downloaded with a handful of requests.
use crate::{credentials::SecretStore, dav_model::DownloadTask, downloads::DavService, events::EventSink, files::{self, Result},
    library_model::*, library_store::*, library_transfer as transfer, model::{Book, LocalProgress}, store::Store,
    sync_model::BookSyncSnapshot, sync_store::TargetBinding, webdav::{self, DavClient}};
#[cfg(not(feature = "mobile-core"))]
use crate::credentials::KeyringSecrets;
use std::{collections::{BTreeMap, HashMap, HashSet}, fs, path::{Path, PathBuf}, sync::atomic::{AtomicBool, Ordering},
    sync::{Arc, Condvar, Mutex}, time::{Duration, Instant}};

const ACTIVE: [&str; 3] = ["queued", "downloading", "indexing"];
/// Background catalog pull and record-summary republication; local changes wake the loop at once.
const PULL_INTERVAL_MS: i64 = 120_000;
/// WebDAV has no standard PROPFIND pagination. At the documented ceiling a listing may be cut.
const LISTING_LIMIT: usize = 750;
const MAX_SCAN_DIRS: usize = 20_000;
const COVER_BUDGET: usize = 16;

/// Admission to download one book: an attempt is already running, or this call starts one.
enum Reservation { Running(String), Started { task: DownloadTask, flag: Arc<AtomicBool>, hash: String } }

/// Which rows of a shard a frozen revision was built from; only those lose their dirty mark.
#[derive(serde::Serialize, serde::Deserialize)]
struct Mark { hash: String, rev: u64, record: Option<u64>, entry: String }

struct Shared {
    store: Arc<Store>,
    dav: Arc<DavService>,
    secrets: Arc<dyn SecretStore>,
    gate: Mutex<()>,
    running: AtomicBool,
    alive: AtomicBool,
    uploading: AtomicBool,
    upload_progress: Mutex<HashMap<String, f64>>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Book hash -> task id of the library download running for it.
    downloads: Mutex<HashMap<String, String>>,
    missing_covers: Mutex<HashSet<String>>,
    ensured: Mutex<HashSet<String>>,
    /// source id -> (what the client was built from, the client).
    clients: Mutex<HashMap<String, (String, Arc<DavClient>)>>,
    next_pull: Mutex<HashMap<String, i64>>,
    last_emit: Mutex<Instant>,
    changed: AtomicBool,
    app: Mutex<Option<Arc<dyn EventSink>>>,
    foreground: AtomicBool,
    wake: (Mutex<()>, Condvar),
}

fn now() -> String { chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true) }
fn millis() -> i64 { chrono::Utc::now().timestamp_millis() }
fn valid_uuid(value: &str) -> bool { uuid::Uuid::parse_str(value).is_ok() }

// The revision transport is owned by the WebDAV module; these two names are the only places it is used.
fn send_revision(client: &DavClient, base: &str, sequence: u64, bytes: &[u8]) -> Result<()> { client.put_revision(base, sequence, bytes) }
fn newest_revision(client: &DavClient, base: &str) -> Result<Option<(u64, webdav::DavObject)>> { client.latest_revision(base) }

impl Shared {
    fn emit(&self) {
        if let Some(sink) = self.app.lock().ok().and_then(|slot| slot.clone()) { sink.emit("reader:library-changed"); }
    }

    /// Emits at most every 400 ms; anything in between goes out with the next cycle.
    fn notify(&self) {
        self.changed.store(true, Ordering::Release);
        let due = match self.last_emit.lock() { Ok(mut at) => if at.elapsed() >= Duration::from_millis(400) { *at = Instant::now(); true } else { false }, Err(_) => false };
        if due { self.changed.store(false, Ordering::Release); self.emit(); }
    }
    fn flush_notify(&self) { if self.changed.swap(false, Ordering::Release) { self.emit(); } }
    fn wake(&self) { if let Ok(guard) = self.wake.0.lock() { self.wake.1.notify_all(); drop(guard); } }

    fn tmp_dir(&self) -> PathBuf { self.store.root.join("cache").join("tmp") }
    fn cache_dir(&self) -> PathBuf { self.store.root.join("cache") }

    /// One client per connection for the life of the process, so the directory confirmations
    /// it caches are not lost between cycles. Rebuilt whenever anything that could change the
    /// server-side view changes: the source row, its credential reference, or the stored password.
    fn client(&self, source_id: &str) -> Result<Arc<DavClient>> {
        let source = self.store.dav_source(source_id)?;
        let password = if source.has_password {
            Some(self.secrets.get(source.credential_ref.as_deref().ok_or("WebDAV source has no credential reference")?)?)
        } else { None };
        let fingerprint = files::hash_bytes(format!("{}\n{}\n{}\n{}\n{}\n{}", source.endpoint_url, source.username, source.root_path, source.has_password,
            source.credential_ref.as_deref().unwrap_or(""), password.as_deref().unwrap_or("")).as_bytes());
        let mut clients = self.clients.lock().map_err(|e| e.to_string())?;
        if let Some(cached) = clients.get(source_id) { if cached.0 == fingerprint { return Ok(cached.1.clone()); } }
        let client = Arc::new(DavClient::with_password(&source, password)?);
        clients.insert(source_id.to_owned(), (fingerprint, client.clone()));
        Ok(client)
    }

    /// The sync target while library sync is on and its connection is still usable.
    fn active_binding(&self) -> Result<Option<TargetBinding>> {
        if !self.store.library_enabled()? { return Ok(None); }
        let binding = self.store.sync_binding()?;
        if let Some(binding) = &binding {
            if !self.store.dav_source_enabled(&binding.target.source_id)? { return Ok(None); }
            if self.store.library_retarget(&binding.key)? {
                self.ensured.lock().map_err(|e| e.to_string())?.clear();
                self.clients.lock().map_err(|e| e.to_string())?.clear();
                self.missing_covers.lock().map_err(|e| e.to_string())?.clear();
                self.next_pull.lock().map_err(|e| e.to_string())?.clear();
            }
        }
        Ok(binding)
    }

    fn blocked_until(&self, key: &str) -> Result<i64> {
        Ok(self.store.library_state_get(&format!("retry:{key}"))?.and_then(|value| value.parse::<i64>().ok()).unwrap_or(0))
    }

    fn set_error(&self, key: &str, error: Option<&str>) -> Result<()> {
        let name = format!("error:{key}");
        match error { Some(error) => self.store.library_state_set(&name, error), None => self.store.library_state_del(&name) }
    }

    /// 401/403 stop automatic retries until the user syncs by hand; 429 follows Retry-After.
    fn back_off(&self, key: &str, error: &str) -> Result<()> {
        let delay = match webdav::http_status(error) {
            Some(401 | 403) => 6 * 3600_000,
            Some(429) => webdav::retry_after_seconds(error).unwrap_or(60).min(3600) * 1000,
            _ => return self.set_error(key, Some(error)),
        };
        self.store.library_state_set(&format!("retry:{key}"), &(millis().saturating_add(delay.min(i64::MAX as u64) as i64)).to_string())?;
        self.set_error(key, Some(error))
    }

    fn ensure_dir(&self, client: &DavClient, key: &str, path: &str) -> Result<()> {
        let name = format!("{key}:{path}");
        if !self.ensured.lock().map_err(|e| e.to_string())?.contains(&name) { client.ensure_dir(path)?; self.ensured.lock().map_err(|e| e.to_string())?.insert(name); }
        Ok(())
    }

    // ---------------------------------------------------------------- catalog

    fn pull_catalog(&self, client: &DavClient, binding: &TargetBinding) -> Result<bool> {
        let key = &binding.key;
        let me = self.store.device_id()?;
        let catalog = transfer::catalog_dir(&binding.target.root_path);
        let devices = match client.list_resources(&catalog) {
            Ok(devices) => devices,
            Err(error) if webdav::http_status(&error) == Some(404) => return Ok(false),
            Err(error) => return Err(error),
        };
        let mut changed = false;
        let mut warnings: Vec<String> = vec![];
        for device in devices {
            let name = device.path.rsplit('/').next().unwrap_or("").to_owned();
            if !device.is_collection || name == me || !valid_uuid(&name) { continue; }
            let stored = newest_revision(client, &transfer::index_path(&catalog, &name)); let object = match stored {
                Ok(Some((_, object))) => object,
                Ok(None) => continue,
                Err(error) => return Err(error),
            };
            let index: CatalogIndex = match serde_json::from_slice::<CatalogIndex>(&object.body) {
                Ok(index) if index.schema_version == 2 && index.device_id == name => index,
                _ => { warnings.push(format!("设备 {name} 的书目索引无法读取")); continue; }
            };
            for (shard, state) in &index.shards {
                if shard.len() != 1 || state.sequence == 0 { continue; }
                let known = self.store.library_shard_sequence(key, &name, shard)?;
                if known >= state.sequence { continue; }
                let (sequence, object) = match newest_revision(client, &transfer::shard_path(&catalog, &name, shard)) {
                    Ok(Some(latest)) => latest,
                    Ok(None) => { warnings.push(format!("设备 {name} 的书目分片 {shard} 尚不可读")); continue; }
                    Err(error) => return Err(error),
                };
                // The index may already be newer than a shard whose write is still in flight.
                if sequence <= known { continue; }
                let doc = match serde_json::from_slice::<CatalogShard>(&object.body) {
                    Ok(doc) if doc.schema_version == 2 && doc.device_id == name && doc.shard == *shard && doc.sequence == sequence => doc,
                    _ => { warnings.push(format!("设备 {name} 的书目分片 {shard} 无法解析")); continue; }
                };
                changed |= self.apply_shard(binding, &name, &doc)?;
                self.store.library_shard_set(key, &name, shard, sequence)?;
            }
        }
        let name = format!("warnings:{}", binding.key);
        if warnings.is_empty() { self.store.library_state_del(&name)?; } else { self.store.library_state_set(&name, &warnings.join("；"))?; }
        self.next_pull.lock().map_err(|e| e.to_string())?.insert(binding.key.clone(), millis() + PULL_INTERVAL_MS);
        Ok(changed)
    }

    /// One shard is the complete truth of one device for it: replace, then recompute each book.
    fn apply_shard(&self, binding: &TargetBinding, device: &str, doc: &CatalogShard) -> Result<bool> {
        let key = &binding.key;
        let mut hashes: Vec<String> = vec![];
        let mut records: Vec<BookSyncSnapshot> = vec![];
        let mut rows: Vec<(String, String)> = vec![];
        for entry in &doc.entries {
            let hex = hex_of(&entry.hash);
            // A damaged entry is skipped; the rest of the shard still applies.
            if !valid_hex(hex) || entry.id != hex || transfer::shard_of(hex) != doc.shard || entry.rev == 0 { continue; }
            let mut plain = entry.clone();
            plain.record = None;
            rows.push((entry.hash.clone(), serde_json::to_string(&plain).map_err(|e| e.to_string())?));
            hashes.push(entry.hash.clone());
            if let Some(value) = &entry.record {
                // A record from a newer schema is ignored, never allowed to fail the whole shard.
                if let Ok(snapshot) = serde_json::from_value::<BookSyncSnapshot>(value.clone()) {
                    if snapshot.validate().is_ok() && snapshot.book_hash == entry.hash && snapshot.device_id == device { records.push(snapshot); }
                }
            }
        }
        self.store.library_remote_replace(key, device, &doc.shard, &rows)?;
        let mut changed = false;
        for hash in &hashes { changed |= self.settle(binding, hash)?; }
        for snapshot in records {
            // An older record than the reading engine already merged is simply refused.
            match self.store.merge_sync_snapshot(key, &snapshot) { Ok(applied) => changed |= applied, Err(_) => warnings_push(self, key, "一条阅读记录无法合并")? }
        }
        Ok(changed)
    }

    /// Recomputes one book's merged view and applies what a flip to or from "removed" means here.
    fn settle(&self, binding: &TargetBinding, hash: &str) -> Result<bool> {
        let key = &binding.key;
        let (merged, was_removed) = self.store.library_recompute_entry(key, hash)?;
        let Some(merged) = merged else { return Ok(was_removed == Some(true)); };
        let changed = was_removed != Some(merged.removed);
        if merged.removed && was_removed != Some(true) {
            // A member removal: the card goes on every device, history and server files stay.
            self.store.library_hide(key, hash, "shared")?;
            if let Some(id) = self.store.library_book_id(hash)? { let _ = self.store.remove(&id); }
        } else if !merged.removed && was_removed == Some(true) {
            self.store.library_unhide_shared(key, hash)?;
        }
        if changed { self.notify(); }
        Ok(changed)
    }

    /// Next revision number for this device's own entry: always above whatever is winning now.
    fn bumped_rev(&self, key: &str, hash: &str, mine: Option<&MineRow>) -> Result<u64> {
        let current = self.store.library_entry(key, hash)?.map(|entry| entry.rev).unwrap_or(0);
        Ok(mine.map(|row| row.rev).unwrap_or(0).max(current) + 1)
    }

    fn build_entry(&self, row: &MineRow) -> Result<CatalogEntry> {
        let hash = &row.hash;
        let book = match self.store.library_book_id(hash)? { Some(id) => Some(self.store.get(&id)?.book), None => None };
        let previous = row.entry_json.as_deref().and_then(|json| serde_json::from_str::<CatalogEntry>(json).ok());
        let (title, author, format, media_type, byte_size, series_id, volume_index) = match (&book, &previous) {
            (Some(book), _) => (book.title.clone(), book.author.clone(), book.format.clone(), book.media_type.clone(), book.byte_size, book.series_id.clone(), book.volume_index),
            (None, Some(entry)) => (entry.title.clone(), entry.author.clone(), entry.format.clone(), entry.media_type.clone(), entry.byte_size, entry.series_id.clone(), entry.volume_index),
            (None, None) => (String::new(), None, String::new(), String::new(), row.byte_size, None, None),
        };
        let content: Option<ContentRef> = if row.ready { row.content.as_deref().and_then(|json| serde_json::from_str(json).ok()) } else { None };
        let record = self.export_record(hash)?;
        Ok(CatalogEntry {
            id: hex_of(hash).to_owned(), hash: hash.clone(), rev: row.rev, removed: row.removed, ready: !row.removed && content.is_some(),
            title, author, format, media_type, byte_size, cover: row.cover_hash.clone().or_else(|| previous.as_ref().and_then(|entry| entry.cover.clone())),
            series_id, volume_index, content, record: record.map(|snapshot| serde_json::to_value(snapshot).map_err(|e| e.to_string())).transpose()?,
        })
    }

    fn export_record(&self, hash: &str) -> Result<Option<BookSyncSnapshot>> { self.store.export_sync_contribution(hash) }

    /// Publishes every dirty shard as a new immutable revision, then the index that points at them.
    fn publish(&self, client: &DavClient, binding: &TargetBinding) -> Result<bool> {
        let key = &binding.key;
        let device = self.store.device_id()?;
        let me = device.as_str();
        let device_base = format!("{}/{}", transfer::catalog_dir(&binding.target.root_path), me);
        let mut shards = self.store.library_mine_dirty_shards(key)?;
        for frozen in self.store.library_frozen_rows(key, me)? { if !shards.contains(&frozen.shard) { shards.push(frozen.shard); } }
        if shards.is_empty() { return Ok(false); }
        self.ensure_dir(client, key, &device_base)?;
        let mut changed = false;
        let mut latest: BTreeMap<String, u64> = BTreeMap::new();
        for shard in shards {
            let base = format!("{device_base}/{shard}");
            let frozen = match self.store.library_frozen_get(key, me, &shard)? {
                Some(frozen) => frozen,
                None => {
                    let rows = self.store.library_mine_shard(key, &shard)?;
                    let mut marks: Vec<Mark> = Vec::with_capacity(rows.len());
                    let mut entries: Vec<CatalogEntry> = Vec::with_capacity(rows.len());
                    for row in &rows {
                        let entry = self.build_entry(row)?;
                        marks.push(Mark { hash: row.hash.clone(), rev: row.rev, record: row.record_sequence, entry: serde_json::to_string(&entry).map_err(|e| e.to_string())? });
                        entries.push(entry);
                    }
                    let known = self.store.library_shard_sequence(key, me, &shard)?;
                    let remote = match newest_revision(client, &base) { Ok(Some((sequence, _))) => sequence, Ok(None) => 0, Err(error) => return Err(error) };
                    let sequence = known.max(remote).checked_add(1).filter(|value| *value <= 9_007_199_254_740_991).ok_or("书目修订序号超出支持范围")?;
                    let doc = CatalogShard { schema_version: 2, device_id: me.to_owned(), device_name: self.store.device_name()?, shard: shard.clone(), sequence, generated_at: now(), entries };
                    let frozen = FrozenRevision { shard: shard.clone(), sequence, marks_json: serde_json::to_string(&marks).map_err(|e| e.to_string())?, body: String::from_utf8(serde_json::to_vec(&doc).map_err(|e| e.to_string())?).map_err(|e| e.to_string())? };
                    self.store.library_frozen_put(key, me, &frozen)?;
                    self.store.library_frozen_get(key, me, &shard)?.ok_or("无法保存待发布的书目修订")?
                }
            };
            send_revision(client, &base, frozen.sequence, frozen.body.as_bytes())?;
            self.store.library_frozen_del(key, me, &shard)?;
            self.store.library_shard_set(key, me, &shard, frozen.sequence)?;
            latest.insert(shard.clone(), frozen.sequence);
            match serde_json::from_str::<Vec<Mark>>(&frozen.marks_json) {
                Ok(marks) => for mark in marks {
                    // Rows changed since this revision was built keep their dirty mark.
                    self.store.library_mine_clean(key, &mark.hash, mark.rev, mark.record, Some(&mark.entry))?;
                    changed |= self.settle(binding, &mark.hash)?;
                },
                Err(error) => return Err(format!("书目修订标记无法解析: {error}")),
            }
        }
        let index_base = format!("{device_base}/index");
        let (previous, index_sequence) = match newest_revision(client, &index_base) { Ok(Some((sequence, object))) => (Some(object.body), sequence), Ok(None) => (None, 0), Err(error) => return Err(error) };
        let mut index: CatalogIndex = match previous {
            Some(body) => serde_json::from_slice(&body).map_err(|_| "自己的书目索引无法解析".to_string())?,
            None => CatalogIndex { schema_version: 2, device_id: me.to_owned(), device_name: self.store.device_name()?, sequence: 0, generated_at: now(), shards: BTreeMap::new() },
        };
        index.device_id = me.to_owned();
        index.device_name = self.store.device_name()?;
        index.generated_at = now();
        for (shard, sequence) in &latest { index.shards.insert(shard.clone(), ShardState { sequence: *sequence }); }
        let sequence = index_sequence.max(self.store.library_shard_sequence(key, me, "_index")?).checked_add(1).filter(|value| *value <= 9_007_199_254_740_991).ok_or("书目修订序号超出支持范围")?;
        index.sequence = sequence;
        send_revision(client, &index_base, sequence, &serde_json::to_vec(&index).map_err(|e| e.to_string())?)?;
        self.store.library_shard_set(key, me, "_index", sequence)?;
        Ok(changed)
    }

    // ---------------------------------------------------------------- scan

    fn scan_due(&self, key: &str) -> Result<bool> { Ok(self.store.library_state_get(&format!("scan_due:{key}"))?.is_some()) }

    /// Lists the book source root recursively. Files show up at once as un-indexed cards; an image
    /// folder is one book only when it holds images itself and no sub-folder does, so a category
    /// folder is never glued into one comic.
    fn scan(&self, client: &DavClient, binding: &TargetBinding) -> Result<bool> {
        let key = &binding.key;
        let source = self.store.dav_source(&binding.target.source_id)?;
        let root = webdav::normalize_path(&source.root_path)?;
        let sync_root = webdav::normalize_path(&binding.target.root_path)?;
        self.store.library_state_set(&format!("scan_state:{key}"), "running")?;
        let run = millis();
        self.running.store(true, Ordering::Release);
        self.notify();
        struct Dir { name: String, images: usize, subdirs: Vec<String> }
        let mut dirs: HashMap<String, Dir> = HashMap::new();
        let mut failure: Option<String> = None;
        let mut stack = vec![root.clone()];
        while let Some(path) = stack.pop() {
            if dirs.len() > MAX_SCAN_DIRS { failure = Some("目录数量超过单次扫描上限，扫描结果不完整".into()); break; }
            let entries = match client.list_resources(&path) {
                Ok(entries) => entries,
                Err(error) if webdav::http_status(&error) == Some(404) => {
                    if path == root { failure = Some("书源根目录在服务器上不存在".into()); }
                    continue;
                },
                Err(error) if matches!(webdav::http_status(&error), Some(401 | 403 | 429)) => return Err(error),
                Err(error) => { let name = path.rsplit('/').next().unwrap_or("").to_owned(); failure.get_or_insert(format!("目录 {name} 读取失败: {error}")); continue; }
            };
            // Without a real pagination protocol a listing at the ceiling may be cut: say so.
            if entries.len() >= LISTING_LIMIT {
                let name = path.rsplit('/').next().unwrap_or("").to_owned();
                failure.get_or_insert(format!("目录 {name} 的返回条目达到服务器单次上限（{LISTING_LIMIT}），扫描结果可能不完整"));
            }
            let name = path.rsplit('/').next().unwrap_or("").to_owned();
            dirs.insert(path.clone(), Dir { name, images: 0, subdirs: vec![] });
            let mut found: Vec<ScanRow> = vec![];
            for entry in entries {
                if !files::visible_name(&entry.path) || transfer::is_managed(&entry.path, &sync_root) { continue; }
                let name = entry.path.rsplit('/').next().unwrap_or("").to_owned();
                if entry.is_collection {
                    if let Some(dir) = dirs.get_mut(&path) { dir.subdirs.push(entry.path.clone()); }
                    stack.push(entry.path);
                } else if files::is_image(&name) {
                    if let Some(dir) = dirs.get_mut(&path) { dir.images += 1; }
                } else if let Some(format) = files::format_for(Path::new(&name)) {
                    let title = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(&name).to_owned();
                    found.push(ScanRow { path: entry.path, is_directory: false, byte_size: entry.byte_size, etag: entry.etag, title, format: format.to_owned(), run, seen_at: now() });
                }
            }
            self.store.library_scan_upsert(key, &found)?;
            // Only children of a directory that listed successfully may be forgotten.
            self.store.library_scan_prune(key, run, &path)?;
        }
        let mut books: Vec<ScanRow> = vec![];
        let mut order: Vec<&String> = dirs.keys().collect();
        order.sort_by_key(|path| std::cmp::Reverse(path.matches('/').count()));
        let mut image_free: HashSet<String> = HashSet::new();
        for path in order {
            let dir = &dirs[path.as_str()];
            let nested = dir.subdirs.iter().any(|sub| !image_free.contains(sub));
            let direct = dir.images > 0;
            if direct && !nested {
                books.push(ScanRow { path: path.clone(), is_directory: true, byte_size: None, etag: None, title: dir.name.clone(), format: "folder".into(), run, seen_at: now() });
            }
            if !direct && !nested { image_free.insert(path.clone()); }
        }
        self.store.library_scan_upsert(key, &books)?;
        self.store.library_state_set(&format!("scan_state:{key}"), if failure.is_none() { "complete" } else { "error" })?;
        self.store.library_state_del(&format!("scan_due:{key}"))?;
        match &failure {
            Some(error) => self.store.library_state_set(&format!("scan_error:{key}"), error)?,
            None => self.store.library_state_del(&format!("scan_error:{key}"))?,
        }
        self.notify();
        Ok(true)
    }

    /// Reuse the content ID from a completed download. The path only locates the body;
    /// a subsequent download is indexed by its actual full hash, not its name or size.
    fn link_legacy(&self, binding: &TargetBinding) -> Result<bool> {
        let key = &binding.key;
        let root = webdav::normalize_path(&self.store.dav_source(&binding.target.source_id)?.root_path)?;
        let scanned: HashMap<String, ScanRow> = self.store.library_scan_rows(key)?.into_iter().map(|row| (row.path.clone(), row)).collect();
        let mut changed = false;
        for known in self.store.library_known_locations(&binding.target.source_id)? {
            let Some(row) = scanned.get(&known.path) else { continue };
            let directory = known.format == "folder";
            if row.is_directory != directory { continue; }
            let content = serde_json::to_string(&ContentRef::Direct { path: transfer::relative_to(&root, &known.path), directory }).map_err(|e| e.to_string())?;
            let mine = self.store.library_mine_get(key, &known.hash)?;
            if mine.as_ref().is_some_and(|row| !row.removed && row.ready && row.content.as_deref() == Some(content.as_str())) { continue; }
            let mut row = mine.unwrap_or_else(|| MineRow::new(&known.hash));
            row.rev = self.bumped_rev(key, &known.hash, Some(&row))?;
            row.removed = false;
            row.ready = true;
            row.byte_size = known.byte_size;
            row.content = Some(content);
            row.error = None;
            row.dirty = true;
            self.store.library_mine_upsert(key, &row)?;
            changed |= self.settle(binding, &known.hash)?;
        }
        Ok(changed)
    }

    // ---------------------------------------------------------------- records and covers

    /// Embeds this device's reading contribution of a book into its catalog entry when it changed.
    fn refresh_records(&self, binding: &TargetBinding, force: bool) -> Result<bool> {
        let key = &binding.key;
        let name = format!("records_at:{key}");
        if !force && self.store.library_state_get(&name)?.and_then(|value| value.parse::<i64>().ok()).is_some_and(|at| millis() - at < PULL_INTERVAL_MS) { return Ok(false); }
        self.store.library_state_set(&name, &millis().to_string())?;
        let mut changed = false;
        for hash in self.store.library_record_hashes(key)? {
            let Some(snapshot) = self.export_record(&hash)? else { continue };
            let mine = self.store.library_mine_get(key, &hash)?;
            if mine.as_ref().is_some_and(|row|row.removed) {continue;}
            if mine.as_ref().is_some_and(|row| !row.removed && row.record_sequence == Some(snapshot.snapshot_sequence)) { continue }
            let mut row = mine.unwrap_or_else(|| MineRow::new(&hash));
            if row.rev == 0 { row.rev = self.bumped_rev(key, &hash, Some(&row))?; }
            row.removed = false;
            row.record_sequence = Some(snapshot.snapshot_sequence);
            row.dirty = true;
            self.store.library_mine_upsert(key, &row)?;
            changed = true;
        }
        Ok(changed)
    }

    fn pull_covers(&self, client: &DavClient, binding: &TargetBinding) -> Result<bool> {
        let mut changed = false;
        let mut fetched = 0;
        let mut covers: Vec<String> = self.store.library_entries(&binding.key)?.into_iter().filter_map(|entry| entry.cover_hash).collect();
        covers.extend(self.store.library_mine_all(&binding.key)?.into_iter().filter_map(|row| row.cover_hash));
        for hex in covers {
            let unavailable = self.missing_covers.lock().map_err(|e| e.to_string())?.contains(&hex);
            if unavailable || transfer::cover_file(&self.store.root, &hex).is_file() { continue; }
            // A handful per pass: a large shelf must not turn into a burst of requests.
            if fetched >= COVER_BUDGET { break; }
            fetched += 1;
            match client.get_object(&transfer::cover_rel(&binding.target.root_path, &hex)) {
                Ok(object) => { transfer::save_cover(&self.store.root, &hex, &object.body)?; changed = true; }
                Err(error) if webdav::http_status(&error) == Some(404) => { self.missing_covers.lock().map_err(|e| e.to_string())?.insert(hex); }
                Err(error) => return Err(error),
            }
        }
        Ok(changed)
    }

    fn upload_cover(&self, client: &DavClient, binding: &TargetBinding, hex: &str, bytes: &[u8]) -> Result<()> {
        if files::hash_bytes(bytes) != hex { return Err("封面身份不一致".into()); }
        let path = transfer::cover_rel(&binding.target.root_path, hex);
        client.ensure_dir(&transfer::cover_dir(&binding.target.root_path))?;
        client.put_bytes(&path, bytes)?;
        if !transfer::cover_file(&self.store.root, hex).is_file() { transfer::save_cover(&self.store.root, hex, bytes)?; }
        Ok(())
    }
    // ---------------------------------------------------------------- upload

    fn upload_one(&self, binding: &TargetBinding) -> Result<bool> {
        let Ok(_transfer) = self.store.book_transfer_gate.try_read() else { return Ok(false); };
        let key = &binding.key;
        let mut pending = None;
        for book in self.store.library_local_books()? {
            let Some(path) = book.path else { continue };
            let resolved = self.store.resolve_uri(&path);
            if !resolved.exists() { continue; }
            let mine = self.store.library_mine_get(key, &book.hash)?;
            if let Some(entry)=self.store.library_entry(key,&book.hash)?.filter(|entry|entry.ready&&!entry.removed&&entry.content.is_some()) {
                if !mine.as_ref().is_some_and(|row|row.ready&&!row.removed) {
                    let mut row=mine.unwrap_or_else(||MineRow::new(&book.hash));
                    row.rev=self.bumped_rev(key,&book.hash,Some(&row))?;row.ready=true;row.removed=false;
                    row.content=entry.content;row.cover_hash=entry.cover_hash;row.byte_size=book.byte_size;row.error=None;row.dirty=true;
                    self.store.library_mine_upsert(key,&row)?;self.settle(binding,&book.hash)?;
                }
                continue;
            }
            let rest = |row: &MineRow| !row.removed && row.ready && row.byte_size == book.byte_size;
            if mine.as_ref().is_some_and(rest) { continue; }
            if mine.as_ref().is_some_and(|row| millis() < row.next_attempt_ms) { continue; }
            pending = Some(LocalBook { id: book.id, hash: book.hash, byte_size: book.byte_size, path: Some(resolved.to_string_lossy().into_owned()) });
            break;
        }
        let Some(book) = pending else { return Ok(false) };
        self.upload_book(binding, &book, Path::new(book.path.as_deref().unwrap_or("")), self.store.library_mine_get(key, &book.hash)?)?;
        Ok(true)
    }

    fn upload_book(&self, binding: &TargetBinding, book: &LocalBook, source: &Path, mine: Option<MineRow>) -> Result<()> {
        let key = &binding.key;
        let hash = &book.hash;
        let hex = hex_of(hash).to_owned();
        let mut row = mine.unwrap_or_else(|| MineRow::new(hash));
        if row.rev == 0 || row.removed { row.rev = self.bumped_rev(key, hash, Some(&row))?; }
        row.removed = false;
        row.ready = false;
        row.byte_size = book.byte_size;
        row.content = None;
        row.error = None;
        row.dirty = true;
        self.store.library_mine_upsert(key, &row)?;
        self.settle(binding, hash)?;
        // Library sync switched off, or the target switched, while this book was uploading: nothing is
        // published, least of all to a new target.
        let still_current = self.active_binding()?.is_some_and(|current| current.key == binding.key);
        if !still_current { return Ok(()); }
        let client = match self.client(&binding.target.source_id) { Ok(client) => client, Err(error) => return self.upload_failed(binding, hash, &row, error) };
        self.upload_progress.lock().map_err(|e| e.to_string())?.insert(hex.clone(), 0.0);
        self.notify();
        let cancel = AtomicBool::new(false);
        let root = binding.target.root_path.clone();
        let upload = (|| -> Result<(Arc<DavClient>, crate::library_model::ContentManifest)> {
            let progress = |done: u64, total: u64| {
                if let Ok(mut map) = self.upload_progress.lock() { map.insert(hex.clone(), if total > 0 { done as f64 / total as f64 } else { 1.0 }); }
                self.notify();
            };
            let manifest = transfer::upload_book(&transfer::Transfer { client: &client, root: &root, tmp_dir: &self.tmp_dir(), cancel: &cancel, progress: &progress }, &hex, source, hash, &self.book_format(hash))?;
            Ok((client, manifest))
        })();
        let _ = self.upload_progress.lock().map_err(|e| e.to_string())?.remove(&hex);
        let (client, manifest) = match upload { Ok(value) => value, Err(error) => return self.upload_failed(binding, hash, &row, error) };
        if !self.active_binding()?.is_some_and(|current| current.key == binding.key) { self.notify(); return Ok(()); }
        let mut row = self.store.library_mine_get(key, hash)?.unwrap_or(row);
        // Removed from the shared library while it was uploading: the content stays, nothing is offered.
        if row.removed { self.notify(); return Ok(()); }
        if row.cover_hash.is_none() {
            let stored = self.store.library_book_id(hash)?.map(|id| self.store.get(&id).ok()).flatten();
            if let Some(cover) = stored.as_ref().and_then(|stored| transfer::extract_cover(source, &stored.book.format, stored.cover_entry.as_deref()).ok().flatten()) {
                let cover_hex = files::hash_bytes(&cover);
                if self.upload_cover(&client, binding, &cover_hex, &cover).is_ok() { row.cover_hash = Some(cover_hex); }
            }
        }
        row.ready = true;
        row.content = Some(serde_json::to_string(&ContentRef::Managed { manifest: transfer::manifest_rel(&hex) }).map_err(|e| e.to_string())?);
        row.byte_size = manifest.byte_size;
        row.error = None;
        row.failures = 0;
        row.next_attempt_ms = 0;
        row.dirty = true;
        self.store.library_mine_upsert(key, &row)?;
        self.settle(binding, hash)?;
        self.notify();
        Ok(())
    }
    fn upload_failed(&self, binding: &TargetBinding, hash: &str, row: &MineRow, error: String) -> Result<()> {
        // A failure of a target that is no longer current is not worth a row under the new one.
        if !self.active_binding()?.is_some_and(|current| current.key == binding.key) { return Ok(()); }
        // Re-read: the row may have been removed from the shared library during the attempt.
        let mut row = self.store.library_mine_get(&binding.key, hash)?.unwrap_or_else(|| row.clone());
        row.failures += 1;
        row.next_attempt_ms = millis() + match row.failures { 1 => 30_000, 2 => 120_000, 3 => 600_000, _ => 1_800_000 };
        row.error = Some(error.clone());
        row.dirty = true;
        self.store.library_mine_upsert(&binding.key, &row)?;
        self.settle(binding, hash)?;
        self.back_off(&binding.key, &error)?;
        self.notify();
        Ok(())
    }

    fn book_format(&self, hash: &str) -> String {
        self.store.library_book_id(hash).ok().flatten().and_then(|id| self.store.get(&id).ok()).map(|stored| stored.book.format).unwrap_or_default()
    }

    // ---------------------------------------------------------------- download

    fn wait_task(&self, task_id: &str) -> Result<DownloadTask> {
        let deadline = Instant::now() + Duration::from_secs(6 * 3600);
        loop {
            let task = self.store.download_task(task_id)?;
            if !ACTIVE.contains(&task.status.as_str()) { return Ok(task); }
            if Instant::now() > deadline { return Err("下载等待超时".into()); }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    fn finished(&self, task: &DownloadTask) -> Result<Book> {
        match task.status.as_str() {
            "completed" => {},
            "cancelled" => return Err("下载已取消".into()),
            _ => return Err(task.error.clone().unwrap_or_else(|| "下载失败".into())),
        }
        let book_id = task.book_id.clone().ok_or("下载的内容未能入库")?;
        Ok(self.store.get(&book_id)?.book)
    }

    fn cached_book(&self, hash: &str) -> Result<Option<Book>> {
        match self.store.library_book_id(hash)? { Some(id) if self.store.book_cache(&id)?.cached => Ok(Some(self.store.get(&id)?.book)), _ => Ok(None) }
    }

    /// A server file that stayed where it was: the download service fetches it, the full hash decides.
    fn ensure_direct(&self, binding: &TargetBinding, relative: &str, directory: bool, hash: Option<&str>) -> Result<Book> {
        let source = self.store.dav_source(&binding.target.source_id)?;
        let path = transfer::child(&webdav::normalize_path(&source.root_path)?, relative);
        let task = match self.store.download_for(&source.id, &path)? {
            Some(task) if ACTIVE.contains(&task.status.as_str()) => task,
            _ => self.dav.start_download(source.id.clone(), path.clone(), directory)?,
        };
        let book = self.finished(&self.wait_task(&task.id)?)?;
        // import_one already selected the identity from the complete downloaded bytes.
        // Different content is a different book; never copy the requested book's progress to it.
        let _=hash;
        Ok(book)
    }

    fn ensure_entry(&self, binding: &TargetBinding, entry: &MergedEntry) -> Result<Book> {
        let hash = &entry.hash;
        if entry.removed { return Err("这本书已从共享书库移除".into()); }
        if let Some(book) = self.cached_book(hash)? { return Ok(book); }
        let content: ContentRef = entry.content.as_deref().and_then(|json| serde_json::from_str(json).ok()).ok_or("云端内容尚未就绪，暂不能下载")?;
        match content {
            ContentRef::Managed { manifest } => self.ensure_managed(binding, entry, &manifest),
            ContentRef::Direct { path, directory } => self.ensure_direct(binding, &path, directory, Some(hash)),
        }
    }

    /// Admits one download per book across every caller: a second click while one runs joins it
    /// instead of queueing another task. Checking and inserting happen under the same lock.
    fn reserve_download(&self, binding: &TargetBinding, entry: &MergedEntry, remote_path: &str) -> Result<Reservation> {
        let hash = &entry.hash;
        let mut cancels = self.cancels.lock().map_err(|e| e.to_string())?;
        let mut downloads = self.downloads.lock().map_err(|e| e.to_string())?;
        if let Some(task_id) = downloads.get(hash).filter(|task_id| cancels.contains_key(*task_id)) { return Ok(Reservation::Running(task_id.clone())); }
        let folder = entry.format == "folder";
        let source = self.store.dav_source(&binding.target.source_id)?;
        let task = DownloadTask {
            id: uuid::Uuid::new_v4().to_string(), source_id: source.id.clone(), remote_path: remote_path.to_owned(),
            name: if folder || entry.title.is_empty() { transfer::safe_name(if entry.title.is_empty() { "book" } else { &entry.title }) }
                else { transfer::safe_name(&format!("{}.{}", entry.title, entry.format)) },
            is_directory: folder, status: "queued".into(), downloaded_bytes: 0, total_bytes: Some(entry.byte_size), book_id: None, error: None,
        };
        // A row that could not be written leaves both maps untouched.
        self.store.insert_download(&task)?;
        let flag = Arc::new(AtomicBool::new(false));
        cancels.insert(task.id.clone(), flag.clone());
        downloads.insert(hash.clone(), task.id.clone());
        Ok(Reservation::Started { task, flag, hash: hash.clone() })
    }

    /// Drops a reservation only when it still belongs to `task_id`.
    fn unreserve_download(&self, hash: &str, task_id: &str) {
        if let Ok(mut downloads) = self.downloads.lock() { if downloads.get(hash).is_some_and(|current| current == task_id) { downloads.remove(hash); } }
        let _ = self.cancels.lock().map(|mut cancels| { cancels.remove(task_id); });
    }

    /// Runs the reserved task now and waits for the book whatever admission this call got.
    fn run_reservation(&self, reservation: Reservation) -> Result<Book> {
        match reservation {
            Reservation::Running(task_id) => self.finished(&self.wait_task(&task_id)?),
            Reservation::Started { task, flag, hash } => {
                let outcome = self.run_download(&task, &flag, hex_of(&hash));
                self.unreserve_download(&hash, &task.id);
                self.notify();
                outcome?;
                self.finished(&self.store.download_task(&task.id)?)
            }
        }
    }

    /// Queues a new attempt for a library download that failed or was cancelled and returns its
    /// task at once; the body is fetched on a background thread. A running attempt is returned as is.
    fn queue_retry(self: &Arc<Shared>, old: &DownloadTask) -> Result<DownloadTask> {
        let hex = old.remote_path.strip_suffix("/manifest.json").and_then(|path| path.rsplit('/').next()).filter(|hex| valid_hex(hex))
            .ok_or("这不是藏书同步的下载任务")?.to_owned();
        let binding = self.active_binding()?.ok_or("藏书同步未启用，或尚未配置同步目录")?;
        let entry = self.store.library_entry(&binding.key, &format!("sha256:{hex}"))?.ok_or("云端书目里没有这本书")?;
        match self.reserve_download(&binding, &entry, &old.remote_path)? {
            Reservation::Running(task_id) => self.store.download_task(&task_id),
            Reservation::Started { task, flag, hash } => {
                let weak = Arc::downgrade(self);
                let started = task.clone();
                std::thread::spawn(move || {
                    if let Some(shared) = weak.upgrade() {
                        let _ = shared.run_download(&task, &flag, hex_of(&hash));
                        shared.unreserve_download(&hash, &task.id);
                        shared.notify();
                    }
                });
                Ok(started)
            }
        }
    }

    fn ensure_managed(&self, binding: &TargetBinding, entry: &MergedEntry, manifest: &str) -> Result<Book> {
        if let Some(book) = self.cached_book(&entry.hash)? { return Ok(book); }
        let remote_path = transfer::child(&binding.target.root_path, manifest);
        let reservation = self.reserve_download(binding, entry, &remote_path)?;
        self.run_reservation(reservation)
    }

    fn run_download(&self, task: &DownloadTask, cancel: &AtomicBool, hex: &str) -> Result<()> {
        let _transfer = self.store.book_transfer_gate.read().map_err(|e| e.to_string())?;
        let client = self.client(&task.source_id)?;
        self.store.update_download(&task.id, "downloading", None)?;
        self.notify();
        let staged = if task.is_directory { self.tmp_dir().join(&task.id) } else { self.tmp_dir().join(format!("{}.part", task.id)) };
        let result = (|| -> Result<()> {
            let manifest = transfer::read_manifest(&client, &task.remote_path, &format!("sha256:{hex}"))?;
            self.store.download_progress(&task.id, 0, Some(manifest.byte_size))?;
            let last_progress=std::cell::Cell::new(Instant::now());
            let progress = |done: u64, _: u64| {if done==manifest.byte_size || last_progress.get().elapsed()>=Duration::from_millis(200) {let _ = self.store.download_progress(&task.id, done, Some(manifest.byte_size));last_progress.set(Instant::now());self.notify();}};
            // The manifest lives under the sync root; only that root is trusted for its objects.
            let root = task.remote_path.strip_suffix(&format!("/{}", transfer::manifest_rel(hex))).ok_or("清单路径不在同步根目录内")?.to_owned();
            transfer::download_book(&transfer::Transfer { client: &client, root: &root, tmp_dir: &self.tmp_dir(), cancel, progress: &progress }, &manifest, hex, &staged)?;
            if cancel.load(Ordering::Relaxed) { return Err("下载已取消".into()); }
            let final_path = self.cache_dir().join(&task.id).join(transfer::safe_name(&manifest.name));
            fs::create_dir_all(final_path.parent().ok_or("Invalid cache path")?).map_err(|e| e.to_string())?;
            fs::rename(&staged, &final_path).map_err(|e| format!("无法保存下载文件: {e}"))?;
            self.store.update_download(&task.id, "indexing", None)?;
            let book = self.store.import_one(&final_path)?;
            if book.content_hash.as_deref() != Some(&format!("sha256:{hex}")) {
                let _ = self.store.remove(&book.id);
                let _ = fs::remove_dir_all(self.cache_dir().join(&task.id));
                return Err("下载内容与完整哈希不一致，未入库".into());
            }
            let registered = files::normalized_source(&final_path).map(|value| value.to_string_lossy().into_owned()).unwrap_or_else(|_| final_path.to_string_lossy().into_owned());
            self.store.register_download(&task.id, &book.id, &task.source_id, &task.remote_path, &registered)?;
            Ok(())
        })();
        // A failed or cancelled attempt leaves nothing readable inside the managed cache.
        if result.is_err() {
            let _ = fs::remove_file(self.tmp_dir().join(format!("{}.part", task.id)));
            let _ = fs::remove_dir_all(self.tmp_dir().join(&task.id));
            let _ = fs::remove_dir_all(self.cache_dir().join(&task.id));
        }
        if cancel.load(Ordering::Relaxed) { let _ = self.store.update_download(&task.id, "cancelled", None); }
        else if let Err(error) = &result { let _ = self.store.update_download(&task.id, "failed", Some(error)); }
        result
    }

    fn ensure_placeholder(&self, binding: &TargetBinding, path: &str) -> Result<Book> {
        let row = self.store.library_scan_get(&binding.key, path)?.ok_or("这个云端条目已不存在，请刷新书架")?;
        let root = webdav::normalize_path(&self.store.dav_source(&binding.target.source_id)?.root_path)?;
        // The scan row now matches the registered location; the next cycle vouches for it in the catalog.
        self.ensure_direct(binding, &transfer::relative_to(&root, path), row.is_directory, None)
    }

    fn ensure_local(&self, book_id: &str) -> Result<Book> {
        let book = self.store.get(book_id)?.book;
        if self.store.book_cache(book_id)?.cached { return Ok(book); }
        if let Some(binding) = self.active_binding()? {
            if let Some(hash) = book.content_hash.as_deref() {
                if let Some(entry) = self.store.library_entry(&binding.key, hash)? {
                    if entry.ready && !entry.removed && entry.content.as_deref().and_then(|json| serde_json::from_str::<ContentRef>(json).ok())
                        .is_some_and(|content| matches!(content, ContentRef::Managed { .. })) {
                        return self.ensure_entry(&binding, &entry);
                    }
                }
            }
        }
        self.dav.ensure_book(book_id)
    }

    // ---------------------------------------------------------------- cycle

    fn perform(&self, binding: &TargetBinding, everything: bool, pull: bool, scan: bool) -> Result<()> {
        let key = binding.key.clone();
        let client = self.client(&binding.target.source_id)?;
        let mut changed = false;
        if pull { changed |= self.pull_catalog(&client, binding)?; }
        if scan && self.scan_due(&key)? { changed |= self.scan(&client, binding)?; }
        changed |= self.link_legacy(binding)?;
        changed |= self.refresh_records(binding, everything)?;
        changed |= self.pull_covers(&client, binding)?;
        if everything {
            // Failed attempts are recorded, the next book still gets its turn.
            loop {
                match self.upload_one(binding) { Ok(true) => changed = true, Ok(false) => break, Err(error) => return Err(error) }
            }
        }
        changed |= self.publish(&client, binding)?;
        if changed { self.notify(); }
        Ok(())
    }

    /// One pass. Errors are stored for `status()`; only the first one is returned.
    fn run(&self, everything: bool, scan: bool) -> Result<()> {
        let Some(binding) = self.active_binding()? else { return Ok(()) };
        let key = binding.key.clone();
        if millis() < self.blocked_until(&key)? { return Ok(()); }
        let quick = self.store.library_quick_due(&key)?;
        let due = self.next_pull.lock().map_err(|e| e.to_string())?.get(&key).copied().unwrap_or(0);
        let pull = everything || quick || millis() >= due;
        if !pull && !(scan && self.scan_due(&key)?) { return Ok(()); }
        let outcome = self.perform(&binding, everything, pull, scan);
        match &outcome {
            Ok(()) => {
                self.store.library_state_set("last_success", &now())?;
                let error = self.store.library_state_get(&format!("scan_error:{key}"))?
                    .or(self.store.library_state_get(&format!("warnings:{key}"))?)
                    .or(self.store.library_first_upload_error(&key)?);
                self.set_error(&key, error.as_deref())?;
            },
            Err(error) => self.back_off(&key, error)?,
        }
        outcome
    }

    /// One complete pass on the calling thread.
    fn sync_all(&self) -> Result<()> {
        let _gate = self.gate.lock().map_err(|e| e.to_string())?;
        self.running.store(true, Ordering::Release);
        let outcome = self.run(true, true);
        self.running.store(false, Ordering::Release);
        self.flush_notify();
        outcome
    }

    fn cycle(self: &Arc<Shared>) -> Result<()> {
        if !self.store.library_enabled().unwrap_or(false) { self.running.store(false, Ordering::Release); return Ok(()); }
        let Ok(_gate) = self.gate.try_lock() else { return Ok(()) };
        self.running.store(true, Ordering::Release);
        let outcome = self.run(false, true);
        // Body uploads get their own thread, one book at a time, so a large comic never holds back
        // catalog pulls or record exchange.
        if let (Ok(true), Ok(Some(binding))) = (self.store.library_enabled(), self.active_binding()) {
            if self.blocked_until(&binding.key).is_ok_and(|until| millis() >= until) && self.store.library_counts(&binding.key).is_ok_and(|counts| counts.0 > 0) {
                self.start_upload();
            }
        }
        self.running.store(false, Ordering::Release);
        self.flush_notify();
        outcome
    }

    fn start_upload(self: &Arc<Shared>) {
        if self.uploading.swap(true, Ordering::AcqRel) { return; }
        self.running.store(true, Ordering::Release);
        let weak = Arc::downgrade(self);
        std::thread::Builder::new().name("library-upload".into()).spawn(move || {
            loop {
                let Some(shared) = weak.upgrade() else { break };
                // Re-resolve every time: the target may have been switched or switched off.
                let Some(binding) = shared.active_binding().ok().flatten() else { break };
                if !shared.blocked_until(&binding.key).is_ok_and(|until| millis() >= until) { break; }
                match shared.upload_one(&binding) { Ok(true) => (), Ok(false) => break, Err(_) => break }
            }
            if let Some(shared) = weak.upgrade() { shared.uploading.store(false, Ordering::Release); shared.running.store(false, Ordering::Release); shared.wake(); }
        }).expect("library upload thread");
    }
}

fn warnings_push(shared: &Shared, key: &str, message: &str) -> Result<()> {
    let name = format!("warnings:{key}");
    let merged = match shared.store.library_state_get(&name)? { Some(old) => format!("{old}；{message}"), None => message.to_owned() };
    shared.store.library_state_set(&name, &merged)
}

pub struct LibraryService { shared: Arc<Shared> }

impl LibraryService {
    #[cfg(not(feature = "mobile-core"))]
    pub fn new(store: Arc<Store>, dav: Arc<DavService>) -> Self { Self::with_secrets(store, dav, Arc::new(KeyringSecrets)) }

    /// Test hook: injects an in-memory credential store instead of Windows Credential Manager.
    pub fn with_secrets(store: Arc<Store>, dav: Arc<DavService>, secrets: Arc<dyn SecretStore>) -> Self {
        let service = Self { shared: Arc::new(Shared {
            store, dav, secrets, gate: Mutex::new(()), running: AtomicBool::new(false), alive: AtomicBool::new(false), uploading: AtomicBool::new(false),
            upload_progress: Mutex::new(HashMap::new()), cancels: Mutex::new(HashMap::new()), downloads: Mutex::new(HashMap::new()),
            missing_covers: Mutex::new(HashSet::new()), ensured: Mutex::new(HashSet::new()), clients: Mutex::new(HashMap::new()), next_pull: Mutex::new(HashMap::new()),
            last_emit: Mutex::new(Instant::now()), changed: AtomicBool::new(false), app: Mutex::new(None), foreground: AtomicBool::new(true), wake: (Mutex::new(()), Condvar::new()),
        }) };
        // A scan is wanted at start-up and after enabling; never again on a timer.
        if service.shared.store.library_enabled().unwrap_or(false) {
            if let Ok(Some(binding)) = service.shared.store.sync_binding() { let _ = service.shared.store.library_state_set(&format!("scan_due:{}", binding.key), "1"); }
        }
        service
    }

    /// Background loop: every few seconds it checks for local work (which it sends at once) and
    /// otherwise pulls the catalog no more often than `PULL_INTERVAL_MS`.
    pub fn start(self: &Arc<Self>, sink: Arc<dyn EventSink>) {
        if let Ok(mut slot) = self.shared.app.lock() { *slot = Some(sink); }
        self.shared.alive.store(true, Ordering::Release);
        let weak = Arc::downgrade(&self.shared);
        std::thread::Builder::new().name("library-sync".into()).spawn(move || loop {
            let held = weak.upgrade();
            let Some(shared) = held.as_ref() else { break };
            if shared.foreground.load(Ordering::Acquire) { let _ = shared.cycle(); }
            drop(held);
            let held = weak.upgrade();
            let Some(shared) = held.as_ref() else { break };
            if let Ok(guard) = shared.wake.0.lock() { let _ = shared.wake.1.wait_timeout(guard, Duration::from_secs(3)); };
        }).expect("library sync thread");
    }

    pub fn status(&self) -> Result<LibraryStatus> {
        let shared = &self.shared;
        let enabled = shared.store.library_enabled()?;
        let binding = shared.store.sync_binding()?;
        let mut status = LibraryStatus {
            enabled, syncing: shared.running.load(Ordering::Acquire), source_id: None, root_path: None, pending_uploads: 0, failed_uploads: 0,
            remote_count: 0, local_count: 0, scan_state: ScanState::Idle, scanned_count: 0, last_success_at: None, error: None,
        };
        let Some(binding) = binding else { return Ok(status) };
        status.source_id = Some(binding.target.source_id.clone());
        status.root_path = Some(binding.target.root_path.clone());
        if !enabled { return Ok(status) }
        let key = &binding.key;
        (status.pending_uploads, status.failed_uploads, status.remote_count, status.local_count, status.scanned_count) = shared.store.library_counts(key)?;
        let state = |name: &str| shared.store.library_state_get(&format!("{name}:{key}"));
        match state("scan_state")?.as_deref() {
            Some("complete") => status.scan_state = ScanState::Complete,
            Some("error") => status.scan_state = ScanState::Error,
            // "running" left by an earlier run that exited is not a scan in progress.
            Some("running") if status.syncing => status.scan_state = ScanState::Running,
            _ => status.scan_state = ScanState::Idle,
        }
        status.error = state("scan_error")?.or(state("error")?).or(state("warnings")?).or(shared.store.library_first_upload_error(key)?);
        status.last_success_at = shared.store.library_state_get("last_success")?;
        Ok(status)
    }

    /// Only an explicit "on" uploads local books. Nothing is sent before it.
    pub fn set_enabled(&self, enabled: bool) -> Result<LibraryStatus> {
        let shared = &self.shared;
        let binding = if enabled {
            let binding = shared.store.sync_binding()?.ok_or("尚未配置同步目录，请先在同步设置里选择云端目录")?;
            if !shared.store.dav_source_enabled(&binding.target.source_id)? { return Err("藏书同步使用的 WebDAV 连接已移除".into()); }
            Some(binding)
        } else { None };
        shared.store.set_library_enabled(enabled)?;
        if let Some(binding) = binding {
            let key = &binding.key;
            shared.store.library_retarget(key)?;
            shared.store.library_mine_reset_failures(key)?;
            shared.store.library_state_del(&format!("retry:{key}"))?;
            shared.store.library_state_set(&format!("scan_due:{key}"), "1")?;
            shared.next_pull.lock().map_err(|e| e.to_string())?.remove(key);
            let client = shared.client(&binding.target.source_id)?;
            shared.ensure_dir(&client, key, &transfer::catalog_dir(&binding.target.root_path))?;
            shared.ensure_dir(&client, key, &transfer::child(&binding.target.root_path, "Books"))?;
            shared.ensure_dir(&client, key, &transfer::child(&binding.target.root_path, "Covers"))?;
        }
        shared.wake();
        shared.notify();
        self.status()
    }

    /// Schedules a background refresh/retry and returns at once; never uploads on the calling thread.
    pub fn sync_now(&self) -> Result<LibraryStatus> {
        let shared = &self.shared;
        if let Some(binding) = shared.store.sync_binding()? {
            let key = &binding.key;
            shared.store.library_mine_reset_failures(key)?;
            shared.store.library_state_del(&format!("retry:{key}"))?;
            shared.store.library_state_set(&format!("scan_due:{key}"), "1")?;
            shared.store.library_state_del(&format!("records_at:{key}"))?;
            shared.next_pull.lock().map_err(|e| e.to_string())?.remove(key);
        }
        if !shared.alive.load(Ordering::Acquire) {
            let weak = Arc::downgrade(shared);
            std::thread::spawn(move || if let Some(shared) = weak.upgrade() { let _ = shared.sync_all(); });
        }
        shared.wake();
        self.status()
    }

    /// Runs one complete pass on the calling thread (tests, diagnostics): pulls, scans if asked,
    /// uploads everything pending and publishes. Returns the first error, if any.
    pub fn sync_once(&self) -> Result<()> {
        self.shared.sync_all()?;
        match self.status()?.error { Some(error) => Err(error), None => Ok(()) }
    }

    /// Called after a connection is saved or removed: the next use gets a fresh client and the
    /// folders on the server are confirmed again.
    pub fn source_changed(&self, source_id: &str) -> Result<()> {
        self.shared.clients.lock().map_err(|e| e.to_string())?.remove(source_id);
        self.shared.ensured.lock().map_err(|e| e.to_string())?.clear();
        self.shared.wake();
        Ok(())
    }

    /// Asks the loop for a pass now (after an import or a local change).
    pub fn changed_locally(&self) { self.shared.wake() }

    /// Mobile lifecycle hint: `false` parks the background loop (no new network work); `true` lets
    /// it run and wakes it for a prompt pass. Local flush state stays in SQLite either way.
    pub fn set_foreground(&self, foreground: bool) {
        self.shared.foreground.store(foreground, Ordering::Release);
        if foreground { self.shared.wake(); }
    }
    /// Only the user's explicit import can lift a hide or add a removed book again.
    pub fn imported_books(&self,books:&[Book])->Result<()> {
        let shared=&self.shared;
        if let Some(binding)=shared.store.sync_binding()? {
            for book in books {if let Some(hash)=book.content_hash.as_deref() {
                shared.store.library_unhide_imported(&binding.key,hash)?;
                if shared.store.library_enabled()? && shared.store.library_entry(&binding.key,hash)?.is_some_and(|entry|entry.removed) {
                    let previous=shared.store.library_mine_get(&binding.key,hash)?;
                    let mut row=MineRow::new(hash);row.rev=shared.bumped_rev(&binding.key,hash,previous.as_ref())?;row.byte_size=book.byte_size;
                    row.entry_json=Some(serde_json::to_string(&shared.build_entry(&row)?).map_err(|e|e.to_string())?);
                    shared.store.library_mine_upsert(&binding.key,&row)?;shared.settle(&binding,hash)?;
                }
            }}
        }
        shared.notify();shared.wake();Ok(())
    }

    pub fn shelf(&self) -> Result<Vec<ShelfBook>> { shelf(&self.shared) }

    /// Makes a book readable. `cloud:<hex>` and `cloud:path:<…>` ids download and register the
    /// content, verify the full hash and return the real local `Book`; other ids go to the
    /// download service unless the body is library-managed.
    pub fn ensure_book(self: &Arc<Self>, book_id: &str) -> Result<Book> {
        let shared = &self.shared;
        match parse_cloud_id(book_id) {
            Some(CloudRef::Entry(hex)) => {
                let binding = shared.active_binding()?.ok_or("藏书同步未启用，或尚未配置同步目录")?;
                let entry = shared.store.library_entry(&binding.key, &format!("sha256:{hex}"))?.ok_or("云端书目里没有这本书")?;
                shared.ensure_entry(&binding, &entry)
            },
            Some(CloudRef::Placeholder(path)) => {
                let binding = shared.active_binding()?.ok_or("藏书同步未启用，或尚未配置同步目录")?;
                shared.ensure_placeholder(&binding, &path)
            },
            None => shared.ensure_local(book_id),
        }
    }

    /// Removes the card from this device only. Nothing leaves the device and no file is deleted;
    /// a later catalog pull or scan does not bring the card back.
    pub fn hide_book(&self, book_id: &str) -> Result<()> {
        let shared = &self.shared;
        // What to hide: a content hash, or the server path of a file that has no identity yet.
        let item = match parse_cloud_id(book_id) {
            Some(CloudRef::Entry(hex)) => format!("sha256:{hex}"),
            Some(CloudRef::Placeholder(path)) => format!("path:{path}"),
            // A real local book: drop its row (files stay) and remember the hash.
            None => {
                let stored = shared.store.get(book_id)?;
                let hash = stored.book.content_hash.clone().unwrap_or_default();
                shared.store.remove(book_id)?;
                hash
            }
        };
        // A cloud card that was downloaded has a real row too; it goes as well.
        if let Some(CloudRef::Entry(_)) = parse_cloud_id(book_id) {
            if let Some(id) = shared.store.library_book_id(&item)? { shared.store.remove(&id)?; }
        }
        if let Some(binding) = shared.store.sync_binding()? { shared.store.library_hide(&binding.key, &item, "user")?; }
        shared.notify();
        Ok(())
    }
    /// Removes the book from the shared library on every device. Server files are never deleted.
    pub fn remove_shared(&self, book_id: &str) -> Result<()> {
        let shared = &self.shared;
        let binding = shared.active_binding()?.ok_or("藏书同步未启用，或尚未配置同步目录")?;
        let key = &binding.key;
        let hash = match parse_cloud_id(book_id) {
            Some(CloudRef::Entry(hex)) => format!("sha256:{hex}"),
            Some(CloudRef::Placeholder(_)) => return Err("这本书还没有建立内容身份，不能从共享书库移除".into()),
            None => shared.store.get(book_id)?.book.content_hash.ok_or("Book hash missing")?,
        };
        let mine = shared.store.library_mine_get(key, &hash)?;
        let mut row = mine.clone().unwrap_or_else(|| MineRow::new(&hash));
        // Above whatever any device asserts now, so the removal wins everywhere.
        row.rev = shared.bumped_rev(key, &hash, mine.as_ref())?;
        row.removed = true;
        row.ready = false;
        row.content = None;
        row.error = None;
        row.dirty = true;
        // The removal counts locally at once, before the revision that carries it is published.
        row.entry_json = Some(serde_json::to_string(&self.shared.build_entry(&row)?).map_err(|e| e.to_string())?);
        shared.store.library_mine_upsert(key, &row)?;
        shared.settle(&binding, &hash)?;
        shared.wake();
        shared.notify();
        Ok(())
    }

    /// Retry of a library download: queues a new task with a new id and returns it immediately.
    /// Other ids are rejected for the download service to handle.
    pub fn retry_download(self: &Arc<Self>, task_id: &str) -> Result<DownloadTask> {
        self.shared.queue_retry(&self.shared.store.download_task(task_id)?)
    }

    /// Acts on a download this service started; any other id is left to the download service.
    pub fn cancel_download(&self, task_id: &str) -> Result<()> {
        let shared = &self.shared;
        let flag = shared.cancels.lock().map_err(|e| e.to_string())?.get(task_id).cloned().ok_or("这不是藏书同步的下载任务")?;
        flag.store(true, Ordering::Relaxed);
        shared.store.update_download(task_id, "cancelled", None)?;
        shared.notify();
        Ok(())
    }
}

fn summary(shared: &Shared, hash: &str, id: &str) -> Option<LocalProgress> { shared.store.reading_summary(hash, id).ok().flatten() }

fn shelf(shared: &Shared) -> Result<Vec<ShelfBook>> {
    let store = &shared.store;
    let binding = shared.active_binding()?;
    let enabled = binding.is_some();
    let locations = store.library_location_rows()?;
    let tasks = match &binding { Some(binding) => store.library_download_states(&binding.target.source_id)?, None => HashMap::new() };
    let (mine, entries, hidden): (HashMap<String, MineRow>, Vec<MergedEntry>, HashSet<String>) = match &binding {
        Some(binding) => (store.library_mine_all(&binding.key)?.into_iter().map(|row| (row.hash.clone(), row)).collect(), store.library_entries(&binding.key)?, store.library_hidden_keys(&binding.key)?),
        None => (HashMap::new(), vec![], HashSet::new()),
    };
    let entries_by_hash: HashMap<&str, &MergedEntry> = entries.iter().map(|entry| (entry.hash.as_str(), entry)).collect();
    let upload_progress = shared.upload_progress.lock().map_err(|e| e.to_string())?;
    // (last read, added, card); sorted at the end, most recently read first.
    let mut cards: Vec<(Option<String>, String, ShelfBook)> = vec![];
    let mut seen: HashSet<String> = HashSet::new();
    for mut book in store.list()? {
        let hash = book.content_hash.clone().unwrap_or_default();
        seen.insert(hash.clone());
        let rows = locations.get(&book.id).cloned().unwrap_or_default();
        let local = rows.iter().any(|row| {
            matches!(row.source_type.as_str(), "local_import" | "local_folder") && store.resolve_uri(&row.source_uri).exists()
                || !matches!(row.source_type.as_str(), "local_import" | "local_folder") && row.cache_path.as_deref().is_some_and(|path| store.resolve_uri(path).exists())
        });
        let cloud = if !enabled {
            CloudState { state: CloudPhase::Local, local_available: local, remote_available: false, indexed: true, progress: None, error: None }
        } else {
            let task = rows.iter().filter_map(|row| tasks.get(&row.source_uri)).collect::<Vec<_>>().into_iter().rev().find(|task| task.active() || task.error.is_some());
            let mine = mine.get(&hash);
            let entry = entries_by_hash.get(hash.as_str()).copied();
            // A completed local upload is not yet offered to other devices until the
            // catalog entry carrying its content has been published.
            let offered = entry.is_some_and(|entry| entry.ready && !entry.removed) && !mine.is_some_and(|mine| mine.removed);
            let uploading = upload_progress.get(hex_of(&hash)).copied();
            let (state, progress) = if let Some(task) = task.filter(|task| task.active()) { (CloudPhase::Downloading, task.fraction()) }
                else if local && offered { (CloudPhase::Ready, None) }
                else if local && mine.is_some_and(|mine| mine.error.is_some()) { (CloudPhase::Error, None) }
                else if let Some(progress) = uploading.filter(|_| local) { (CloudPhase::Uploading, Some(progress)) }
                else if local { (CloudPhase::UploadPending, None) }
                else if !local && task.is_some_and(|task| task.status == "failed") { (CloudPhase::Error, None) }
                else if offered { (CloudPhase::Cloud, None) }
                else { (CloudPhase::Local, None) };
            CloudState {
                state, local_available: local, remote_available: offered,
                indexed: entry.is_none_or(|entry| entry.ready) && hash.len() == "sha256:".len() + 64,
                progress, error: task.and_then(|task| task.error.clone()).or_else(|| mine.and_then(|mine| mine.error.clone())),
            }
        };
        if !local {if let Some(cover)=entries_by_hash.get(hash.as_str()).and_then(|entry|entry.cover_hash.as_ref()).filter(|hex|valid_hex(hex)&&transfer::cover_file(&store.root,hex).is_file()){book.cover_path=Some(store.cover_url(cover));}}
        if enabled {if let Some(progress)=summary(shared,&hash,&book.id){book.last_read_at=Some(progress.updated_at.clone());book.progress=Some(progress);}}
        cards.push((book.last_read_at.clone(), book.added_at.clone(), ShelfBook { book, cloud }));
    }
    if let Some(binding) = &binding {
        let key = &binding.key;
        let root = webdav::normalize_path(&store.dav_source(&binding.target.source_id)?.root_path)?;
        let sync_root = webdav::normalize_path(&binding.target.root_path)?;
        let located: HashSet<String> = store.library_known_locations(&binding.target.source_id)?.into_iter().map(|known| known.path).collect();
        for entry in &entries {
            // A device that is still uploading a book shares its record but cannot offer the body yet.
            if !entry.ready || entry.removed || seen.contains(&entry.hash) || hidden.contains(&entry.hash) { continue; }
            let id = cloud_id(hex_of(&entry.hash));
            let content: Option<ContentRef> = entry.content.as_deref().and_then(|json| serde_json::from_str(json).ok());
            let remote_path = match &content {
                Some(ContentRef::Managed { manifest }) => transfer::child(&sync_root, manifest),
                Some(ContentRef::Direct { path, .. }) => transfer::child(&root, path),
                None => String::new(),
            };
            if let Some(ContentRef::Direct { path, .. }) = &content { seen.insert(format!("path:{}", transfer::child(&root, path))); }
            let task = tasks.get(&remote_path);
            let state = match task { Some(task) if task.active() => CloudPhase::Downloading, Some(task) if task.status == "failed" => CloudPhase::Error, _ => CloudPhase::Cloud };
            let progress = summary(shared, &entry.hash, &id);
            let cover = entry.cover_hash.as_deref().filter(|hex| transfer::cover_file(&store.root, hex).is_file()).map(|hex| store.cover_url(hex));
            cards.push((progress.as_ref().map(|progress| progress.updated_at.clone()), entry.first_seen_at.clone(), ShelfBook {
                book: Book {
                    id, content_hash: Some(entry.hash.clone()), title: if entry.title.is_empty() { "未命名书籍".into() } else { entry.title.clone() }, author: entry.author.clone(),
                    media_type: entry.media_type.clone(), format: entry.format.clone(), cover_path: cover, series_id: entry.series_id.clone(), volume_index: entry.volume_index,
                    added_at: entry.first_seen_at.clone(), last_read_at: progress.as_ref().map(|progress| progress.updated_at.clone()), progress, byte_size: entry.byte_size,
                },
                cloud: CloudState { state, local_available: false, remote_available: true, indexed: true, progress: task.filter(|task| task.active()).and_then(|task| task.fraction()), error: task.and_then(|task| task.error.clone()) },
            }));
        }
        for row in store.library_scan_rows(key)? {
            // Known by location (shows as its real book) or already an indexed entry: one card only.
            if located.contains(&row.path) || seen.contains(&format!("path:{}", row.path)) || hidden.contains(&format!("path:{}", row.path)) { continue; }
            let format = if row.is_directory { "folder" } else { row.format.as_str() };
            let task = tasks.get(&row.path);
            let state = match task { Some(task) if task.active() => CloudPhase::Downloading, Some(task) if task.status == "failed" => CloudPhase::Error, _ => CloudPhase::Cloud };
            cards.push((None, row.seen_at.clone(), ShelfBook {
                book: Book {
                    id: placeholder_id(&row.path), content_hash: None, title: row.title.clone(), author: None,
                    media_type: if row.is_directory || format == "cbz" { "comic" } else { "ebook" }.into(), format: format.into(), cover_path: None, series_id: None,
                    volume_index: None, added_at: row.seen_at.clone(), last_read_at: None,
                    // An un-indexed server file has no identity yet: no progress is invented for it.
                    progress: None, byte_size: row.byte_size.unwrap_or(0),
                },
                cloud: CloudState { state, local_available: false, remote_available: true, indexed: false, progress: task.filter(|task| task.active()).and_then(|task| task.fraction()), error: task.and_then(|task| task.error.clone()) },
            }));
        }
    }
    cards.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)).then_with(|| a.2.book.id.cmp(&b.2.book.id)));
    Ok(cards.into_iter().map(|card| card.2).collect())
}
