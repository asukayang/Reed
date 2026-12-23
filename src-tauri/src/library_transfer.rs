//! Content transfer for the shared library: body objects, chunked files, image folders and covers.
//!
//! Layout under the sync root `root` (all server paths):
//!   Books/<hex>/manifest.json                       published last, after every object
//!   Books/<hex>/file/<sha256>-<name>                a file of at most one chunk
//!   Books/<hex>/parts/<index>-<sha256>              32 MiB chunks of a larger file
//!   Books/<hex>/p/<sha256>                          one page of an image folder
//!   Covers/<sha256>.jpg                             small cover
//! Every object is addressed by the SHA-256 of its own bytes, so a retry or a source that changes
//! half-way can never overwrite a block a published manifest refers to.
//! Only `<data>/cache/tmp` and `<data>/cloud-covers` are written locally.
use crate::{files::{self, Result}, library_model::{valid_hex, ContentManifest, ContentObject}, webdav::{self, DavClient}};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs::{self, File}, io::{BufReader, Cursor, Read, Write}, path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering}, sync::mpsc::RecvTimeoutError, time::{Duration, Instant}};

pub const CHUNK_BYTES: u64 = 32 * 1024 * 1024;
const MEMORY_OBJECT: u64 = 4 * 1024 * 1024;
pub const COVER_URL: &str = "http://reader.localhost/_cloud-cover/";

pub struct Transfer<'a> {
    pub client: &'a DavClient,
    /// The sync root on the server; every content path is built from it.
    pub root: &'a str,
    pub tmp_dir: &'a Path,
    pub cancel: &'a AtomicBool,
    pub progress: &'a dyn Fn(u64, u64),
}

pub fn child(parent: &str, name: &str) -> String {
    let name = name.trim_matches('/');
    if name.is_empty() { return parent.trim_end_matches('/').to_owned(); }
    let parent = parent.trim_end_matches('/');
    if parent.is_empty() { format!("/{name}") } else { format!("{parent}/{name}") }
}
/// Server path of a book's own folder.
pub fn book_dir(root: &str, hex: &str) -> String { child(root, &format!("Books/{hex}")) }
/// `Books/<hex>/manifest.json`: relative to the sync root, as stored in the catalog.
pub fn manifest_rel(hex: &str) -> String { format!("Books/{hex}/manifest.json") }
pub fn cover_rel(root: &str, hex: &str) -> String { child(root, &format!("Covers/{hex}.jpg")) }
pub fn cover_dir(root: &str) -> String { child(root, "Covers") }
pub fn catalog_dir(root: &str) -> String { child(root, ".pure-reader/library-v2/catalog") }
pub fn shard_of(hex: &str) -> String { hex.chars().next().map(|c| c.to_ascii_lowercase().to_string()).unwrap_or_default() }
pub fn shard_path(catalog: &str, device: &str, shard: &str) -> String { format!("{catalog}/{device}/{shard}") }
pub fn index_path(catalog: &str, device: &str) -> String { format!("{catalog}/{device}/index") }
pub fn cover_file(data_root: &Path, hex: &str) -> PathBuf { data_root.join("cloud-covers").join(format!("{hex}.jpg")) }

/// `path` relative to `root` ("" when equal).
pub fn relative_to(root: &str, path: &str) -> String {
    let root = root.trim_end_matches('/');
    if root.is_empty() { return path.trim_start_matches('/').to_owned(); }
    match path.strip_prefix(&format!("{root}/")) { Some(rest) => rest.to_owned(), None if path == root => String::new(), None => path.to_owned() }
}

/// Server paths this app manages under the sync root. Legacy files are never mistaken for them:
/// a managed book folder is always named by a full content hash.
pub fn is_managed(path: &str, sync_root: &str) -> bool {
    if path.split('/').any(|part| part == ".pure-reader") { return true; }
    let books = format!("{}/", child(sync_root, "Books"));
    if let Some(rest) = path.strip_prefix(books.as_str()) { if rest.split('/').next().is_some_and(valid_hex) { return true; } }
    let covers = format!("{}/", child(sync_root, "Covers"));
    if let Some(rest) = path.strip_prefix(covers.as_str()) { if rest.len() == 68 && rest.ends_with(".jpg") && valid_hex(&rest[..64]) { return true; } }
    false
}

/// One name component that is safe on the local disk. Only for cache names, never for server paths.
pub fn safe_name(name: &str) -> String {
    let mut out: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    out = out.trim_end_matches([' ', '.']).to_owned();
    if out.is_empty() { out = "_".into(); }
    let stem = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|p| stem.strip_prefix(p).is_some_and(|n| n.len() == 1 && n != "0" && n.chars().all(|c| c.is_ascii_digit()))) {
        out = format!("_{out}");
    }
    out
}

/// The file name part of a content-addressed object; never empty, never a path.
fn remote_file_name(name: &str) -> String {
    let cleaned: String = name.chars().map(|c| if c.is_control() || "/\\".contains(c) { '_' } else { c }).collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() { "book".to_owned() } else { cleaned.to_owned() }
}

/// A relative image name this device can rebuild exactly; otherwise the folder identity would change.
fn check_local_name(name: &str) -> Result<()> {
    if !files::safe_entry(name) { return Err(format!("清单里的图片路径无效: {name}")); }
    for part in name.split('/') {
        let upper = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if part.trim_end_matches([' ', '.']) != part || part.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
            || matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ["COM", "LPT"].iter().any(|p| upper.strip_prefix(p).is_some_and(|n| n.len() == 1 && n.chars().all(|c| c.is_ascii_digit()))) {
            return Err(format!("远端文件名无法在 Windows 上保存: {name}"));
        }
    }
    Ok(())
}

enum Staged { Memory(Vec<u8>), File(PathBuf) }

impl Staged {
    fn send(self, client: &DavClient, path: &str) -> Result<()> {
        match &self {
            // Content-addressed: a plain write can only replace these bytes with the same bytes.
            Staged::Memory(bytes) => client.put_bytes(path, bytes),
            Staged::File(temp) => client.put_file(path, temp),
        }
    }
}
impl Drop for Staged {
    fn drop(&mut self) {if let Staged::File(path)=self {let _=fs::remove_file(path);}}
}

/// Reads exactly `limit` bytes, hashing them (and `whole`), keeping them for upload in memory or a temp file.
fn stage<R: Read>(mut reader: R, limit: u64, mut whole: Option<&mut Sha256>, temp: Option<&Path>) -> Result<(String, u64, Staged)> {
    let mut hash = Sha256::new();
    let mut memory = Vec::new();
    let mut file = match temp { Some(path) => Some(fs::File::create(path).map_err(|e| e.to_string())?), None => None };
    let mut buffer = vec![0u8; 256 * 1024];
    let mut count = 0u64;
    while count < limit {
        let want = std::cmp::min(buffer.len() as u64, limit - count) as usize;
        let len = reader.read(&mut buffer[..want]).map_err(|e| e.to_string())?;
        if len == 0 { break; }
        hash.update(&buffer[..len]);
        if let Some(whole) = whole.as_deref_mut() { whole.update(&buffer[..len]); }
        if let Some(file) = file.as_mut() { file.write_all(&buffer[..len]).map_err(|e| e.to_string())?; } else { memory.extend_from_slice(&buffer[..len]); }
        count += len as u64;
    }
    if count != limit { return Err("源文件在读取时被截断，未发布".into()); }
    if let Some(file) = file.as_mut() { file.sync_all().map_err(|e| e.to_string())?; }
    let staged = match file { Some(_) => Staged::File(temp.ok_or("Staging file went missing")?.to_path_buf()), None => Staged::Memory(memory) };
    Ok((format!("{:x}", hash.finalize()), count, staged))
}

fn staged_path(t: &Transfer, label: &str) -> PathBuf {
    t.tmp_dir.join(format!("library-{label}-{}.part", uuid::Uuid::new_v4().simple()))
}

fn prepare(t: &Transfer, must_keep: u64, reader: impl Read, limit: u64, whole: Option<&mut Sha256>, label: &str) -> Result<(String, Staged)> {
    fs::create_dir_all(t.tmp_dir).map_err(|e|e.to_string())?;
    let temp = if must_keep > MEMORY_OBJECT { Some(staged_path(t, label)) } else { None };
    match stage(reader, limit, whole, temp.as_deref()) {
        Ok((sha256, _, staged)) => Ok((sha256, staged)),
        Err(error) => { if let Some(temp) = &temp { let _ = fs::remove_file(temp); } Err(error) }
    }
}

/// Streams one object, hashing it and passing each chunk to `on_chunk`. Returns (bytes, hex SHA-256).
fn receive(t: &Transfer, path: &str, mut on_chunk: impl FnMut(&[u8]) -> Result<()>) -> Result<(u64, String)> {
    let stream = t.client.open_stream(path)?;let (tx, rx) = std::sync::mpsc::sync_channel::<std::io::Result<Vec<u8>>>(2);
    std::thread::spawn(move || {
        let mut stream = stream;
        let mut buffer = vec![0u8; 64 * 1024];
        loop {
            let len = match stream.read(&mut buffer) { Ok(0) => break, Ok(n) => n, Err(e) => { let _ = tx.send(Err(e)); break; } };
            if tx.send(Ok(buffer[..len].to_vec())).is_err() { break; }
        }
    });
    let mut hash = Sha256::new();
    let mut count = 0u64;
    let mut idle = Instant::now();
    loop {
        if t.cancel.load(Ordering::Relaxed) { return Err("下载已取消".into()); }
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(Ok(chunk)) => {
                hash.update(&chunk);
                on_chunk(&chunk)?;
                count += chunk.len() as u64;
                idle = Instant::now();
            },
            Ok(Err(e)) => return Err(format!("下载中断: {e}")),
            Err(RecvTimeoutError::Timeout) if idle.elapsed() >= Duration::from_secs(90) => return Err("下载中断: 服务器停止响应".into()),
            Err(RecvTimeoutError::Timeout) => {},
            // Sender dropped and channel drained: the body ended cleanly.
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    Ok((count, format!("{:x}", hash.finalize())))
}

fn check_object(t: &Transfer, path: &str, object: &ContentObject, on_chunk: impl FnMut(&[u8]) -> Result<()>) -> Result<u64> {
    let (count, sha256) = receive(t, path, on_chunk)?;
    if count != object.size || sha256 != object.sha256 { return Err(format!("下载的分块与清单不一致: {}", object.path)); }
    Ok(count)
}

/// Whether the object already on the server really holds these bytes. Size alone proves nothing,
/// so an existing block is read back and hashed before an upload is skipped.
fn intact(t: &Transfer, path: &str, size: u64, sha256: &str) -> Result<bool> {
    let listed = match t.client.stat(path) {
        Ok(resource) if !resource.is_collection => resource.byte_size,
        // Absent, or a listing this server cannot answer: let the upload decide.
        Err(error) if webdav::http_status(&error) == Some(404) || error.starts_with("WebDAV path is not readable") => return Ok(false),
        Ok(_) => return Ok(false),
        Err(error) => return Err(error),
    };
    if listed != Some(size) { return Ok(false); }
    let r = receive(t, path, |_| Ok(()))?;Ok(r == (size, sha256.to_owned()))
}

/// (whole-content hash, objects, bytes). A file of at most one chunk is stored under its own name.
fn upload_file(t: &Transfer, hex: &str, source: &Path, name: &str, total: u64) -> Result<(String, Vec<ContentObject>, u64)> {
    let mut file = File::open(source).map_err(|e| e.to_string())?;
    let single = total <= CHUNK_BYTES;
    let mut whole = Sha256::new();
    let mut objects = vec![];
    let mut index: u64 = 0;
    loop {
        let offset = index * CHUNK_BYTES;
        if offset >= total && !objects.is_empty() { break; }
        if t.cancel.load(Ordering::Relaxed) { return Err("已取消".into()); }
        let size = std::cmp::min(CHUNK_BYTES, total - offset);
        let (sha256, staged) = prepare(t, size, (&mut file).take(size), size, Some(&mut whole), "chunk")?;
        let relative = match (single, remote_file_name(name).as_str()) {
            (true, "book") => format!("file/{sha256}"),
            (true, name) => format!("file/{sha256}-{name}"),
            (false, _) => format!("parts/{index:06}-{sha256}"),
        };
        let path = child(t.root, &format!("{}/{}", manifest_rel(hex).trim_end_matches("/manifest.json"), relative));
        if !intact(t, &path, size, &sha256)? { staged.send(t.client, &path)?; }
        objects.push(ContentObject { path: relative, size, sha256, name: None });
        (t.progress)((offset + size).min(total), total);
        index += 1;
    }
    Ok((format!("{:x}", whole.finalize()), objects, total))
}

/// (folder hash computed exactly like `files::folder_hash`, objects, bytes)
fn upload_folder(t: &Transfer, hex: &str, source: &Path) -> Result<(String, Vec<ContentObject>, u64)> {
    let images = files::folder_images(source)?;
    if images.is_empty() { return Err("图片目录里没有支持的 PNG/JPEG/WebP 图片".into()); }
    let mut total = 0u64;
    for (_, path) in &images { total += fs::metadata(path).map_err(|e| e.to_string())?.len(); }
    let folder = book_dir(t.root, hex);
    let mut manifest: Vec<(String, u64, String)> = Vec::with_capacity(images.len());
    let mut objects = vec![];
    let mut done = 0u64;
    for (name, path) in &images {
        if t.cancel.load(Ordering::Relaxed) { return Err("已取消".into()); }
        let size = fs::metadata(path).map_err(|e| e.to_string())?.len();
        let file = File::open(path).map_err(|e| e.to_string())?;
        let (sha256, staged) = prepare(t, size, BufReader::new(file), size, None, "page")?;
        // The page changed between listing and reading: nothing of it is published.
        if fs::metadata(path).map_err(|e| e.to_string())?.len() != size { return Err("源图片在读取时被替换，未发布".into()); }
        let relative = format!("p/{sha256}");
        if !intact(t, &format!("{folder}/{relative}"), size, &sha256)? { staged.send(t.client, &format!("{folder}/{relative}"))?; }
        manifest.push((name.clone(), size, sha256.clone()));
        objects.push(ContentObject { path: relative, size, sha256, name: Some(name.clone()) });
        done += size;
        (t.progress)(done, total);
    }
    let json = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    Ok((files::hash_bytes(&json), objects, total))
}

fn modified(metadata: &fs::Metadata) -> Option<std::time::SystemTime> { metadata.modified().ok() }

/// Uploads the body under its content identity and publishes the manifest only after every byte
/// is on the server and the source still hashes to `expected_hash`.
pub fn upload_book(t: &Transfer, hex: &str, source: &Path, expected_hash: &str, format: &str) -> Result<ContentManifest> {
    let before = fs::metadata(source).map_err(|e| e.to_string())?;
    t.client.ensure_dir(&book_dir(t.root, hex))?;
    // Objects live in their own sub-folders; a server refuses a PUT into a folder that does not exist.
    for part in ["file", "parts", "p"] { t.client.ensure_dir(&child(&book_dir(t.root, hex), part))?; }
    let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "book".into());
    let (hash, objects, size) = if format == "folder" { upload_folder(t, hex, source)? } else {
        upload_file(t, hex, source, &name, before.len())?
    };
    let after = fs::metadata(source).map_err(|e| e.to_string())?;
    // A source that changed while streaming would publish mixed bytes under the old identity.
    if after.len() != before.len() || modified(&after) != modified(&before) { return Err("源文件在上传过程中发生变化，未发布".into()); }
    if format!("sha256:{hash}") != expected_hash { return Err("源文件内容与登记的身份不一致（上传时被替换），未发布".into()); }
    let manifest = ContentManifest { schema_version: 2, hash: expected_hash.to_owned(), kind: if format == "folder" { "folder" } else { "file" }.to_owned(),
        name, byte_size: size, objects };
    write_manifest(t.client, t.root, hex, &manifest)?;
    Ok(manifest)
}

pub fn read_manifest(client: &DavClient, path: &str, expected_hash: &str) -> Result<ContentManifest> {
    let object = client.get_object(path)?;
    let manifest: ContentManifest = serde_json::from_slice(&object.body).map_err(|_| "云端内容清单无法解析".to_string())?;
    if manifest.schema_version != 2 || manifest.hash != expected_hash || !matches!(manifest.kind.as_str(), "file" | "folder") || manifest.objects.is_empty() {
        return Err("云端内容清单与书目身份不一致".into());
    }
    for object in &manifest.objects {
        if !files::safe_entry(&object.path) || !valid_hex(&object.sha256) { return Err("云端内容清单里有无效的对象路径".into()); }
    }
    Ok(manifest)
}

pub fn write_manifest(client: &DavClient, root: &str, hex: &str, manifest: &ContentManifest) -> Result<()> {
    client.ensure_dir(&book_dir(root, hex))?;
    let path = child(root, &manifest_rel(hex));
    let bytes = serde_json::to_vec(manifest).map_err(|e| e.to_string())?;
    // Only written after the source hash was confirmed, and only for this content identity.
    client.put_bytes(&path, &bytes)
}

/// Downloads the book into `staged` (a `.part` file, or a directory for an image folder) and checks
/// every object and the whole content against the manifest.
pub fn download_book(t: &Transfer, manifest: &ContentManifest, hex: &str, staged: &Path) -> Result<()> {
    fs::create_dir_all(t.tmp_dir).map_err(|e| e.to_string())?;
    let folder = book_dir(t.root, hex);
    let task_total = manifest.byte_size.max(1);
    let mut done = 0u64;
    if manifest.kind == "file" {
        let mut file = File::create(staged).map_err(|e| e.to_string())?;
        let mut whole = Sha256::new();
        for object in &manifest.objects {
            let start=done;let mut received=0;
            done += check_object(t, &format!("{folder}/{}", object.path), object, |chunk| {
                whole.update(chunk);
                file.write_all(chunk).map_err(|e| e.to_string())?;
                received+=chunk.len() as u64;(t.progress)(start+received, task_total);
                Ok(())
            })?;
        }
        file.sync_all().map_err(|e| e.to_string())?;
        if done != manifest.byte_size || format!("{:x}", whole.finalize()) != hex { return Err("下载内容与完整哈希不一致".into()); }
        return Ok(());
    }
    let mut taken = HashSet::new();
    for object in &manifest.objects {
        // The page's own relative name rebuilds the same folder identity; a renamed page would not.
        let name = object.name.as_deref().ok_or("清单里的图片缺少原始名称")?;
        check_local_name(name)?;
        if !taken.insert(name.to_lowercase()) { return Err(format!("目录里有仅大小写不同的重名文件: {name}")); }
        let target = staged.join(name);
        if !target.starts_with(staged) || target == staged { return Err(format!("清单里的图片路径无效: {name}")); }
        fs::create_dir_all(target.parent().ok_or("Invalid cache path")?).map_err(|e| e.to_string())?;
        let mut file = File::create(&target).map_err(|e| e.to_string())?;
        let start = done;
        let mut received=0;
        done += check_object(t, &format!("{folder}/{}", object.path), object, |chunk| {
            file.write_all(chunk).map_err(|e| e.to_string())?;
            received+=chunk.len() as u64;(t.progress)(start+received, task_total);
            Ok(())
        })?;
    }
    // The folder hash itself is checked by the import that follows.
    Ok(())
}

/// Small JPEG cover extracted from a local source, or `None` when the format has none.
pub fn extract_cover(source: &Path, format: &str, cover_entry: Option<&str>) -> Result<Option<Vec<u8>>> {
    let bytes: Option<Vec<u8>> = match (format, cover_entry) {
        ("folder", Some(name)) => Some(fs::read(source.join(name)).map_err(|e| e.to_string())?),
        ("epub" | "cbz", Some(name)) => match files::read_archive_entry(source, name) { Ok(bytes) => Some(bytes), Err(_) => None },
        _ => None,
    };
    let Some(bytes) = bytes else { return Ok(None) };
    let mut reader = image::ImageReader::new(Cursor::new(&bytes)).with_guessed_format().map_err(|e| e.to_string())?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|e| e.to_string())?;
    let decoded = if decoded.width() > 360 { decoded.resize(360, u32::MAX, image::imageops::FilterType::Triangle) } else { decoded };
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(decoded.to_rgb8()).write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80)).map_err(|e| e.to_string())?;
    Ok(Some(out.into_inner()))
}

/// Stores a downloaded cover only when its bytes match the identity in the catalog.
pub fn save_cover(data_root: &Path, hex: &str, bytes: &[u8]) -> Result<PathBuf> {
    if files::hash_bytes(bytes) != hex { return Err("下载的封面与书目里的封面身份不一致".into()); }
    let path = cover_file(data_root, hex);
    fs::create_dir_all(path.parent().ok_or("Invalid cover path")?).map_err(|e| e.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&temp, bytes).map_err(|e| e.to_string())?;
    if let Err(e) = fs::rename(&temp, &path) { let _ = fs::remove_file(&temp); if !path.is_file() { return Err(e.to_string()); } }
    Ok(path)
}
