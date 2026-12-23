use crate::{epub_comic, files::{self, Result}, model::*, text};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{collections::HashMap, fs, path::{Path,PathBuf}, sync::{Mutex, RwLock}, time::Duration};

pub struct Store { pub root: PathBuf, pub(crate) write_gate: Mutex<()>, pub(crate) verified_sources: Mutex<HashMap<String,PathBuf>>, pub(crate) image_decode_gate: Mutex<()>, pub(crate) active_book: Mutex<Option<String>>, pub(crate) book_transfer_gate: RwLock<()>, pub(crate) device_name: Mutex<String>, pub(crate) resource_base: Mutex<String> }

fn now() -> String { chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis,true) }
fn id() -> String { uuid::Uuid::new_v4().to_string() }

// Promote in the same transaction as locator conversion. If even one old locator
// cannot be mapped without loss, leave the whole book in the EPUB reader.
fn promote_epub(tx:&rusqlite::Transaction<'_>,book_id:&str,index:&epub_comic::ComicIndex)->Result<()> {
    let media:String=tx.query_row("SELECT media_type FROM books WHERE id=?1",[book_id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if media=="comic" {return Ok(());}
    let progress:Option<String>=tx.query_row("SELECT locator_json FROM reading_progress WHERE book_id=?1",[book_id],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    let convert=|json:&str|serde_json::from_str::<Locator>(json).ok().and_then(|l|index.convert_locator(&l)).and_then(|l|serde_json::to_string(&l).ok());
    let new_progress=match progress.as_deref() {Some(json)=>match convert(json) {Some(v)=>Some(v),None=>return Ok(())},None=>None};
    let mut stmt=tx.prepare("SELECT id,locator_json FROM bookmarks WHERE book_id=?1").map_err(|e|e.to_string())?;
    let bookmarks=stmt.query_map([book_id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(|e|e.to_string())?.collect::<std::result::Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let mut converted=vec![];
    let mut unique=std::collections::HashSet::new();
    for (id,json) in bookmarks {
        let Some(json)=convert(&json) else {return Ok(());};
        // Two distinct CFI bookmarks on one image must not be silently merged.
        if !unique.insert(json.clone()) {return Ok(());}
        converted.push((id,json));
    }
    tx.execute("UPDATE books SET media_type='comic',pages_json=?1,cover_entry=COALESCE(cover_entry,?2) WHERE id=?3",params![serde_json::to_string(&index.pages).map_err(|e|e.to_string())?,index.pages.first().map(|p|&p.entry_name),book_id]).map_err(|e|e.to_string())?;
    if let Some(json)=new_progress {tx.execute("UPDATE reading_progress SET locator_json=?1 WHERE book_id=?2",params![json,book_id]).map_err(|e|e.to_string())?;}
    for (id,json) in converted {tx.execute("UPDATE bookmarks SET locator_json=?1 WHERE id=?2",params![json,id]).map_err(|e|e.to_string())?;}
    crate::sync_store::promote_contributions(tx,book_id,index)?;
    Ok(())
}

impl Store {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(&root).map_err(|e|e.to_string())?;
        let this = Self {root,write_gate:Mutex::new(()),verified_sources:Mutex::new(HashMap::new()),image_decode_gate:Mutex::new(()),active_book:Mutex::new(None),book_transfer_gate:RwLock::new(()),device_name:Mutex::new(std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows".into())),resource_base:Mutex::new("http://reader.localhost".into())};
        let mut conn = this.connection()?;
        let version:i64=conn.query_row("PRAGMA user_version",[],|r|r.get(0)).map_err(|e|e.to_string())?;
        if version>3 {return Err("数据库版本高于当前应用支持的版本，请使用较新版本打开".into());}
        conn.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS books(
              id TEXT PRIMARY KEY, content_hash TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
              author TEXT, media_type TEXT NOT NULL, format TEXT NOT NULL, cover_entry TEXT,
              series_id TEXT, volume_index REAL, added_at TEXT NOT NULL, last_read_at TEXT,
              byte_size INTEGER NOT NULL, entries_json TEXT NOT NULL, pages_json TEXT NOT NULL,
              text_encoding TEXT);
            CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,type TEXT NOT NULL,name TEXT NOT NULL,root_path TEXT NOT NULL);
             INSERT OR IGNORE INTO sources(id,type,name,root_path) VALUES('local-import','local_import','Local files','');
            CREATE TABLE IF NOT EXISTS book_locations(
              book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE, source_id TEXT NOT NULL REFERENCES sources(id),
              source_uri TEXT NOT NULL,local_cache_path TEXT,PRIMARY KEY(book_id,source_uri));
            CREATE TABLE IF NOT EXISTS reading_progress(
              book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE, locator_json TEXT NOT NULL,
              percentage REAL NOT NULL,updated_at TEXT NOT NULL,sequence INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS bookmarks(
              id TEXT PRIMARY KEY,book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,locator_json TEXT NOT NULL,
              excerpt TEXT,note TEXT,color TEXT,created_at TEXT NOT NULL, UNIQUE(book_id,locator_json));
            CREATE TABLE IF NOT EXISTS reader_settings(id INTEGER PRIMARY KEY CHECK(id=1),settings_json TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS installation(id INTEGER PRIMARY KEY CHECK(id=1),device_id TEXT NOT NULL);").map_err(|e|e.to_string())?;
        conn.execute("INSERT OR IGNORE INTO installation VALUES(1,?1)",[id()]).map_err(|e|e.to_string())?;
        if version<2 {
            let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
            crate::dav_store::migrate(&tx)?;
            crate::sync_store::migrate(&tx)?;
            tx.execute_batch("PRAGMA user_version=2;").map_err(|e|e.to_string())?;
            tx.commit().map_err(|e|e.to_string())?;
        }
        if version<3 {
            let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
            crate::sync_store::migrate_v3(&tx)?;
            crate::library_store::migrate(&tx)?;
            tx.execute_batch("PRAGMA user_version=3;").map_err(|e|e.to_string())?;
            tx.commit().map_err(|e|e.to_string())?;
        }
        Ok(this)
    }

    /// Device display name for sync snapshots and catalog records. The desktop defaults to the
    /// Windows `COMPUTERNAME`; the mobile core sets it from `pr_open(device_name, …)`. It is not
    /// the device identity (that is the installation UUID in SQLite) and never travels with paths.
    pub fn device_name(&self) -> Result<String> { Ok(self.device_name.lock().map_err(|e| e.to_string())?.clone()) }
    pub fn set_device_name(&self, name: &str) -> Result<()> {
        let name = name.trim();
        if name.is_empty() { return Err("Device name cannot be empty".into()); }
        *self.device_name.lock().map_err(|e| e.to_string())? = name.to_owned();
        Ok(())
    }

    /// Resource base origin without a trailing slash, e.g. `http://reader.localhost`. The mobile
    /// host rewrites this to its loopback endpoint so manifests and covers point at `pr_resource`.
    pub fn resource_base(&self) -> Result<String> { Ok(self.resource_base.lock().map_err(|e| e.to_string())?.clone()) }
    pub fn set_resource_base(&self, base: &str) -> Result<()> {
        let trimmed = base.trim().trim_end_matches('/');
        *self.resource_base.lock().map_err(|e| e.to_string())? = if trimmed.is_empty() { "http://reader.localhost".into() } else { trimmed.to_owned() };
        Ok(())
    }
    pub fn resource_base_url(&self, id: &str) -> String {
        format!("{}/{id}/", self.resource_base().unwrap_or_else(|_| "http://reader.localhost".into()))
    }
    pub fn resource_url(&self, id: &str, name: &str) -> String {
        format!("{}/{id}/{}", self.resource_base().unwrap_or_else(|_| "http://reader.localhost".into()), files::encoded_entry(name))
    }
    pub fn cover_url(&self, hex: &str) -> String {
        format!("{}/_cloud-cover/{hex}.jpg", self.resource_base().unwrap_or_else(|_| "http://reader.localhost".into()))
    }

    /// A stored `source_uri` may be a root-relative managed path (mobile local import) or an
    /// absolute path (desktop original / download cache). Resolve the former against the current
    /// root so a relocatable sandbox never makes an absolute container path the file identity.
    pub fn resolve_uri(&self, stored: &str) -> PathBuf {
        let path = Path::new(stored);
        if path.is_absolute() { path.to_owned() } else { self.root.join(stored) }
    }

    /// Local imports and download caches placed under the data root are stored root-relative;
    /// everything else keeps its absolute path. Canonicalizes `path` so the same file always maps
    /// to the same relative form (import_one and register_download both rely on this).
    pub(crate) fn managed_uri(&self, path: &Path) -> String {
        let root = fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
        let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
        match canonical.strip_prefix(&root) {
            Ok(rel) if !rel.as_os_str().is_empty() => rel.to_string_lossy().into_owned(),
            _ => path.to_string_lossy().into_owned(),
        }
    }

    pub(crate) fn connection(&self) -> Result<Connection> {
        let conn = Connection::open(self.root.join("library.sqlite3")).map_err(|e|e.to_string())?;
        conn.busy_timeout(Duration::from_secs(15)).map_err(|e|e.to_string())?;
        conn.execute_batch("PRAGMA foreign_keys=ON;").map_err(|e|e.to_string())?;
        Ok(conn)
    }

    pub fn get(&self, book_id: &str) -> Result<StoredBook> {
        let conn = self.connection()?;
        let mut stored = conn.query_row("SELECT id,content_hash,title,author,media_type,format,cover_entry,series_id,volume_index,added_at,last_read_at,byte_size,entries_json,pages_json,text_encoding FROM books WHERE id=?1",[book_id],|r| {
            let cover: Option<String> = r.get(6)?;
            let entry_json: String = r.get(12)?;
            let page_json: String = r.get(13)?;
            let parse_error = |e:serde_json::Error| rusqlite::Error::FromSqlConversionFailure(0,rusqlite::types::Type::Text,Box::new(e));
            Ok(StoredBook {book:Book {id:r.get(0)?,content_hash:Some(r.get(1)?),title:r.get(2)?,author:r.get(3)?,media_type:r.get(4)?,format:r.get(5)?,cover_path:cover.as_ref().map(|e|format!("{}?width=360",self.resource_url(book_id,e))),series_id:r.get(7)?,volume_index:r.get(8)?,added_at:r.get(9)?,last_read_at:r.get(10)?,progress:None,byte_size:r.get(11)?},paths:vec![],cover_entry:cover,entries:serde_json::from_str(&entry_json).map_err(parse_error)?,pages:serde_json::from_str(&page_json).map_err(parse_error)?,text_encoding:r.get(14)?})
        }).optional().map_err(|e|e.to_string())?.ok_or_else(||format!("Book not found: {book_id}"))?;
        let mut stmt = conn.prepare("SELECT CASE WHEN s.type IN ('local_import','local_folder') THEN l.source_uri ELSE l.local_cache_path END FROM book_locations l JOIN sources s ON s.id=l.source_id WHERE l.book_id=?1 AND (s.type IN ('local_import','local_folder') OR l.local_cache_path IS NOT NULL) ORDER BY CASE WHEN s.type IN ('local_import','local_folder') THEN 0 ELSE 1 END,l.rowid").map_err(|e|e.to_string())?;
        stored.paths = stmt.query_map([book_id],|r|r.get(0)).map_err(|e|e.to_string())?.collect::<std::result::Result<Vec<String>,_>>().map_err(|e|e.to_string())?;
        stored.book.progress = conn.query_row("SELECT locator_json,percentage,updated_at,sequence FROM reading_progress WHERE book_id=?1",[book_id],|r| {
            let locator: String = r.get(0)?;
            Ok(LocalProgress {book_id:book_id.into(),locator:serde_json::from_str(&locator).map_err(|e|rusqlite::Error::FromSqlConversionFailure(0,rusqlite::types::Type::Text,Box::new(e)))?,percentage:r.get(1)?,updated_at:r.get(2)?,sequence:r.get(3)?})
        }).optional().map_err(|e|e.to_string())?;
        Ok(stored)
    }

    pub fn list(&self) -> Result<Vec<Book>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare("SELECT id FROM books ORDER BY added_at DESC,id").map_err(|e|e.to_string())?;
        let ids = stmt.query_map([],|r|r.get(0)).map_err(|e|e.to_string())?.collect::<std::result::Result<Vec<String>,_>>().map_err(|e|e.to_string())?;
        ids.iter().map(|id|self.get(id).map(|s|s.book)).collect()
    }

    pub fn source(&self, stored: &StoredBook) -> Result<PathBuf> {
        // Use the same original whose identity was checked when opening the
        // manifest. Do not silently switch back to an earlier, modified copy,
        // and do not hash a multi-GB archive again for every page request.
        let selected=self.verified_sources.lock().map_err(|e|e.to_string())?.get(&stored.book.id).cloned();
        if let Some(path)=selected.filter(|p|p.exists()) {return Ok(path);}
        self.unchanged_source(stored)
    }

    pub fn unchanged_source(&self, stored: &StoredBook) -> Result<PathBuf> {
        // A merged book can have multiple locations; select one that still has the original identity.
        self.verified_sources.lock().map_err(|e|e.to_string())?.remove(&stored.book.id);
        let mut last_error = "Original book file/folder is missing".to_owned();
        for path in &stored.paths {
            let path = self.resolve_uri(path);
            if !path.exists() { continue; }
            let actual = if stored.book.format == "folder" { files::folder_hash(&path).map(|v|v.0) } else { files::hash_file(&path) };
            match actual {
                Ok(hash) if Some(format!("sha256:{hash}")) == stored.book.content_hash => {
                    self.verified_sources.lock().map_err(|e|e.to_string())?.insert(stored.book.id.clone(),path.clone());
                    return Ok(path);
                },
                Ok(_) => last_error = "Source content changed; import it again instead of applying old progress".into(),
                Err(e)=>last_error=e,
            }
        }
        Err(last_error)
    }

    pub(crate) fn import_one(&self, path: &Path) -> Result<Book> {
        let path = files::normalized_source(path)?;
        let name = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let format = if path.is_dir() {"folder"} else {files::format_for(&path).ok_or("Unsupported format; use EPUB/TXT/PDF/CBZ/ZIP or an image folder")?};
        if format == "pdf" {
            use std::io::Read;
            let mut header = [0u8; 1024];
            let len = fs::File::open(&path).map_err(|e|e.to_string())?.read(&mut header).map_err(|e|e.to_string())?;
            if !header[..len].windows(5).any(|bytes|bytes==b"%PDF-") {return Err("文件缺少有效 PDF 文件头".into());}
        }
        let (hash,size,entries,mut pages) = if format == "folder" {
            let (hash,size,pages) = files::folder_hash(&path)?;
            // Hash vectors are allowed to hash arbitrary bytes, but imported pages must be actual supported images.
            if let Some(p) = pages.iter().find(|p|p.width.is_none() || p.height.is_none()) { return Err(format!("Unreadable image page: {}",p.entry_name)); }
            let entries = pages.iter().map(|p|Entry {name:p.entry_name.clone(),size:p.uncompressed_bytes}).collect();
            (hash,size,entries,pages)
        } else {
            let hash = files::hash_file(&path)?;
            let size = fs::metadata(&path).map_err(|e|e.to_string())?.len();
            let (entries,pages) = if format == "epub" || format == "cbz" {files::archive_index(&path,format == "cbz")?} else {(vec![],vec![])};
            (hash,size,entries,pages)
        };
        let comic_index=if format=="epub" {epub_comic::inspect(&path)} else {None};
        if let Some(index)=&comic_index {pages=index.pages.clone();}
        let mut title = name;
        let mut author = None;
        let mut cover = pages.first().map(|p|p.entry_name.clone());
        if format == "epub" {
            let (t,a,c) = files::epub_metadata(&path)?;
            if let Some(t)=t {title=t;}
            author=a;
            cover=c.filter(|c|entries.iter().any(|e|&e.name==c)).or(cover);
        }
        let text_encoding = if format == "txt" { Some(text::ensure_index(&self.root,&path,&format!("sha256:{hash}"),None)?.encoding) } else {None};
        let _gate = self.write_gate.lock().map_err(|e|e.to_string())?;
        let mut conn = self.connection()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
        let hash = format!("sha256:{hash}");
        let existing: Option<String> = tx.query_row("SELECT id FROM books WHERE content_hash=?1",[&hash],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
        let book_id = existing.clone().unwrap_or_else(id);
        if existing.is_none() {
            tx.execute("INSERT INTO books(id,content_hash,title,author,media_type,format,cover_entry,added_at,byte_size,entries_json,pages_json,text_encoding) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![book_id,hash,title,author,if matches!(format,"epub"|"txt"|"pdf") && comic_index.is_none() {"ebook"} else {"comic"},format,cover,now(),size,serde_json::to_string(&entries).map_err(|e|e.to_string())?,serde_json::to_string(&pages).map_err(|e|e.to_string())?,text_encoding]).map_err(|e|e.to_string())?;
        } else if let Some(index)=&comic_index {
            promote_epub(&tx,&book_id,index)?;
        }
        tx.execute("INSERT OR IGNORE INTO book_locations(book_id,source_id,source_uri) VALUES(?1,'local-import',?2)",params![book_id,self.managed_uri(&path)]).map_err(|e|e.to_string())?;
        crate::sync_store::restore_book(&tx,&hash,&book_id)?;
        tx.commit().map_err(|e|e.to_string())?;
        self.get(&book_id).map(|b|b.book)
    }

    pub fn import_paths(&self, paths: Vec<String>) -> ImportReport {
        fn discover(path: &Path, candidates: &mut Vec<PathBuf>, errors: &mut Vec<ImportError>, include_image_folders: bool) {
            if !path.is_dir() {candidates.push(path.to_owned()); return;}
            let children = match fs::read_dir(path) { Ok(v)=>v,Err(e)=>{errors.push(ImportError {path:path.to_string_lossy().into(),message:e.to_string()});return;} };
            let mut dirs=vec![]; let mut files=vec![]; let mut direct_images=false;
            for child in children {
                match child {
                    Ok(c)=> {
                        let name=c.file_name().to_string_lossy().into_owned();
                        if !files::visible_name(&name) {continue;}
                        let ty=match c.file_type() {Ok(t)=>t,Err(e)=>{errors.push(ImportError{path:c.path().to_string_lossy().into(),message:e.to_string()});continue;}};
                        if ty.is_symlink() {continue;}
                        if ty.is_dir() {dirs.push(c.path());}
                        else if files::format_for(&c.path()).is_some() {files.push(c.path());}
                        else if files::is_image(&name) {direct_images=true;}
                    },
                    Err(e)=>errors.push(ImportError {path:path.to_string_lossy().into(),message:e.to_string()}),
                }
            }
            if include_image_folders && (direct_images || (files.is_empty() && files::folder_images(path).is_ok_and(|v|!v.is_empty()) && !contains_books(path))) {
                candidates.push(path.to_owned());
                candidates.extend(files);
                // This folder already includes all descendant images. Still discover
                // nested EPUB/TXT/archives without importing their images twice.
                for dir in dirs {discover(&dir,candidates,errors,false);}
            }
            else {
                candidates.extend(files);
                if include_image_folders && dirs.is_empty() && candidates.is_empty() { errors.push(ImportError{path:path.to_string_lossy().into(),message:"Folder contains no supported books/images".into()}); }
                for dir in dirs {discover(&dir,candidates,errors,include_image_folders);}
            }
        }
        fn contains_books(path:&Path)->bool {
            fs::read_dir(path).is_ok_and(|children|children.filter_map(std::result::Result::ok).any(|c|c.file_type().is_ok_and(|t|!t.is_symlink() && ((t.is_file() && files::format_for(&c.path()).is_some()) || (t.is_dir() && contains_books(&c.path()))))))
        }
        let mut report=ImportReport::default(); let mut candidates=vec![];
        for path in paths {discover(Path::new(&path),&mut candidates,&mut report.errors,true);}
        let mut seen=std::collections::HashSet::new();
        for path in candidates {
            if !seen.insert(path.clone()) {continue;}
            match self.import_one(&path) {
                Ok(book)=> {if !report.imported.iter().any(|b|b.id==book.id) {report.imported.push(book);}},
                Err(message)=>report.errors.push(ImportError {path:path.to_string_lossy().into(),message}),
            }
        }
        report
    }

    pub fn manifest(&self,book_id:&str,encoding:Option<&str>) -> Result<ReaderManifest> {
        let mut stored=self.get(book_id)?;
        let source=self.unchanged_source(&stored)?;
        let mut comic_direction=None;
        if stored.book.format=="epub" {
            if stored.book.media_type!="comic" {
                if let Some(index)=epub_comic::inspect(&source) {
                    let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
                    let mut conn=self.connection()?;
                    let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
                    promote_epub(&tx,book_id,&index)?;
                    tx.commit().map_err(|e|e.to_string())?;
                    stored=self.get(book_id)?;
                    if stored.book.media_type=="comic" {comic_direction=index.direction;}
                }
            } else {comic_direction=epub_comic::reading_direction(&source);}
        }
        let text_index=if stored.book.format=="txt" {
            let index=text::ensure_index(&self.root,&source,stored.book.content_hash.as_deref().unwrap(),encoding.or(stored.text_encoding.as_deref()))?;
            if encoding.is_some() {
                self.connection()?.execute("UPDATE books SET text_encoding=?1 WHERE id=?2",params![index.encoding,book_id]).map_err(|e|e.to_string())?;
            }
            Some(index)
        } else {None};
        Ok(ReaderManifest {resource_base_url:self.resource_base_url(book_id),entries:(stored.book.format!="txt").then_some(stored.entries),pages:(stored.book.media_type=="comic").then_some(stored.pages),text_index,comic_direction,book:stored.book})
    }

    pub fn validate_locator(&self, stored:&StoredBook, locator:&Locator) -> Result<()> {
        match locator {
            // PDF.js validates against the parsed page count before emitting a locator.
            Locator::Pdf {page_index} if stored.book.format=="pdf" && *page_index<1_000_000 => Ok(()),
            Locator::Epub {cfi} if stored.book.media_type=="ebook" && stored.book.format=="epub" && cfi.starts_with("epubcfi(") && cfi.ends_with(')') && cfi.len()>10 => Ok(()),
            Locator::Comic {page_index,page_name,within_page} if stored.book.media_type=="comic" && within_page.is_finite() && (0.0..=1.0).contains(within_page) && stored.pages.get(*page_index).is_some_and(|p|p.entry_name==*page_name) => Ok(()),
            Locator::Txt {utf16_offset,encoding,text_version} if stored.book.format=="txt" && *text_version==1 && text::valid_encoding(encoding) => {
                let source=self.source(stored)?;
                let index=text::ensure_index(&self.root,&source,stored.book.content_hash.as_deref().unwrap(),Some(encoding))?;
                if *utf16_offset>index.total_utf16_units {return Err("TXT offset is outside this encoding's normalized text".into());}
                let (i,ch)=index.chapters.iter().enumerate().find(|(_,c)| *utf16_offset>=c.utf16_start && *utf16_offset<=c.utf16_end).ok_or("TXT chapter not found")?;
                let chapter=fs::read_to_string(text::cache_dir(&self.root,stored.book.content_hash.as_deref().unwrap(),encoding)?.join(format!("{i}.txt"))).map_err(|e|e.to_string())?;
                if text::validate_utf16_offset(&chapter,*utf16_offset-ch.utf16_start) {Ok(())} else {Err("TXT offset splits a UTF-16 surrogate pair".into())}
            },
            _=>Err("Locator does not match the book, page name, encoding or supported version".into()),
        }
    }

    pub fn save_progress(&self,book_id:&str,locator:Locator,percentage:f64)->Result<LocalProgress> {
        if !percentage.is_finite() || !(0.0..=1.0).contains(&percentage) {return Err("Percentage must be finite and in [0,1]".into());}
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        let stored=self.get(book_id)?;
        self.validate_locator(&stored,&locator)?;
        let mut conn=self.connection()?;
        let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
        let previous:u64=tx.query_row("SELECT sequence FROM reading_progress WHERE book_id=?1",[book_id],|r|r.get(0)).optional().map_err(|e|e.to_string())?.unwrap_or(0);
        let previous=previous.max(crate::sync_store::last_progress_sequence(&tx,stored.book.content_hash.as_deref().ok_or("Book hash missing")?)?);
        let progress=LocalProgress {book_id:book_id.into(),locator,percentage,updated_at:now(),sequence:previous+1};
        tx.execute("INSERT INTO reading_progress VALUES(?1,?2,?3,?4,?5) ON CONFLICT(book_id) DO UPDATE SET locator_json=excluded.locator_json,percentage=excluded.percentage,updated_at=excluded.updated_at,sequence=excluded.sequence",params![book_id,serde_json::to_string(&progress.locator).map_err(|e|e.to_string())?,percentage,progress.updated_at,progress.sequence]).map_err(|e|e.to_string())?;
        tx.execute("UPDATE books SET last_read_at=?1 WHERE id=?2",params![progress.updated_at,book_id]).map_err(|e|e.to_string())?;
        crate::sync_store::record_progress(&tx,&stored.book,&progress)?;
        tx.commit().map_err(|e|e.to_string())?;
        Ok(progress)
    }

    pub fn bookmarks(&self,book_id:&str)->Result<Vec<Bookmark>> {
        self.get(book_id)?;
        let conn=self.connection()?;
        let mut stmt=conn.prepare("SELECT id,locator_json,excerpt,note,color,created_at FROM bookmarks WHERE book_id=?1 ORDER BY created_at,id").map_err(|e|e.to_string())?;
        let rows=stmt.query_map([book_id],|r| {
            let json:String=r.get(1)?;
            Ok(Bookmark {id:r.get(0)?,book_id:book_id.into(),locator:serde_json::from_str(&json).map_err(|e|rusqlite::Error::FromSqlConversionFailure(1,rusqlite::types::Type::Text,Box::new(e)))?,excerpt:r.get(2)?,note:r.get(3)?,color:r.get(4)?,created_at:r.get(5)?})
        }).map_err(|e|e.to_string())?.collect::<std::result::Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        let mut seen=std::collections::HashSet::new();
        Ok(rows.into_iter().filter(|b|seen.insert(serde_json::to_string(&b.locator).unwrap_or_default())).collect())
    }

    pub fn toggle_bookmark(&self,book_id:&str,locator:Locator,excerpt:Option<String>)->Result<Vec<Bookmark>> {
        let locator_json=serde_json::to_string(&locator).map_err(|e|e.to_string())?;
        {
            let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
            let stored=self.get(book_id)?;
            self.validate_locator(&stored,&locator)?;
            let mut conn=self.connection()?;
            let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
            crate::sync_store::toggle_bookmark(&tx,&stored.book,&locator,&locator_json,excerpt)?;
            tx.commit().map_err(|e|e.to_string())?;
        }
        self.bookmarks(book_id)
    }

    pub fn remove(&self,book_id:&str)->Result<()> {
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        self.connection()?.execute("DELETE FROM books WHERE id=?1",[book_id]).map_err(|e|e.to_string())?;
        self.verified_sources.lock().map_err(|e|e.to_string())?.remove(book_id);
        Ok(()) // Only database rows. Never delete files, including external originals.
    }

    pub fn settings(&self)->Result<Option<ReaderSettings>> {
        let json:Option<String>=self.connection()?.query_row("SELECT settings_json FROM reader_settings WHERE id=1",[],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
        json.map(|s|serde_json::from_str(&s).map_err(|e|e.to_string())).transpose()
    }

    pub fn save_settings(&self,settings:ReaderSettings)->Result<()> {
        if settings.app_appearance.as_deref().is_some_and(|v| !matches!(v,"system"|"dark"|"light")) {return Err("Unsupported app appearance".into());}
        if settings.turn_mode.as_deref().is_some_and(|v| !matches!(v,"slide"|"cover"|"instant"|"scrolled")) {return Err("Unsupported page turn mode".into());}
        if settings.comic_direction_overrides.as_ref().is_some_and(|m|m.values().any(|v|!matches!(v.as_str(),"rtl"|"ltr"))) {return Err("Unsupported comic reading direction".into());}
        if !["paper","sepia","sage","dark"].contains(&settings.theme.as_str()) || !["system","serif","kai","sans","sourceHan","wenKai"].contains(&settings.font_family.as_str()) || !["auto","single","double","scrolled"].contains(&settings.layout.as_str()) || !["single","double","webtoon"].contains(&settings.comic_mode.as_str()) || !["rtl","ltr"].contains(&settings.comic_direction.as_str()) || !settings.font_size.is_finite() || !(14.0..=28.0).contains(&settings.font_size) || !settings.line_height.is_finite() || !(1.5..=2.2).contains(&settings.line_height) {return Err("Unsupported reader settings".into());}
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        self.connection()?.execute("INSERT INTO reader_settings VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET settings_json=excluded.settings_json",[serde_json::to_string(&settings).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
        Ok(())
    }

    pub fn update_metadata(&self,book_id:&str,title:Option<String>,author:Option<String>)->Result<()> {
        self.get(book_id)?;
        if title.as_ref().is_some_and(|t|t.trim().is_empty()) {return Err("Book title cannot be empty".into());}
        self.connection()?.execute("UPDATE books SET title=COALESCE(?1,title),author=?2 WHERE id=?3",params![title,author,book_id]).map_err(|e|e.to_string())?;
        Ok(())
    }

    pub fn set_cover(&self,book_id:&str,entry_name:&str)->Result<()> {
        let stored=self.get(book_id)?;
        if !files::is_image(entry_name) || !stored.entries.iter().any(|e|e.name==entry_name) {return Err("Cover must be an image entry in this book".into());}
        self.connection()?.execute("UPDATE books SET cover_entry=?1 WHERE id=?2",params![entry_name,book_id]).map_err(|e|e.to_string())?;
        Ok(())
    }
}
