//! SQLite schema and queries for the full-library sync (schema 3). Only `library_*` tables are touched.
use crate::{files::Result, library_model::*, store::Store};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::{HashMap, HashSet};

fn db<T>(value: rusqlite::Result<T>) -> Result<T> { value.map_err(|e| e.to_string()) }
fn now() -> String { chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true) }

/// Runs exactly once inside the caller's schema-3 transaction; never touches `user_version`.
pub fn migrate(conn: &Connection) -> Result<()> {
    db(conn.execute_batch("CREATE TABLE library_config(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE library_state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE library_mine(target_key TEXT NOT NULL,book_hash TEXT NOT NULL,rev INTEGER NOT NULL,removed INTEGER NOT NULL DEFAULT 0,
        ready INTEGER NOT NULL DEFAULT 0,byte_size INTEGER NOT NULL DEFAULT 0,cover_hash TEXT,record_sequence INTEGER,content_json TEXT,
        entry_json TEXT,dirty INTEGER NOT NULL DEFAULT 1,error TEXT,failures INTEGER NOT NULL DEFAULT 0,next_attempt_ms INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,PRIMARY KEY(target_key,book_hash));
      CREATE TABLE library_remote(target_key TEXT NOT NULL,device_id TEXT NOT NULL,shard TEXT NOT NULL,book_hash TEXT NOT NULL,
        entry_json TEXT NOT NULL,PRIMARY KEY(target_key,device_id,book_hash));
      CREATE TABLE library_entries(target_key TEXT NOT NULL,book_hash TEXT NOT NULL,rev INTEGER NOT NULL,rev_device TEXT NOT NULL,
        removed INTEGER NOT NULL DEFAULT 0,ready INTEGER NOT NULL DEFAULT 0,content_json TEXT,cover_hash TEXT,title TEXT NOT NULL DEFAULT '',
        author TEXT,format TEXT NOT NULL DEFAULT '',media_type TEXT NOT NULL DEFAULT '',byte_size INTEGER NOT NULL DEFAULT 0,series_id TEXT,
        volume_index REAL,first_seen_at TEXT NOT NULL,PRIMARY KEY(target_key,book_hash));
      CREATE TABLE library_shards(target_key TEXT NOT NULL,device_id TEXT NOT NULL,shard TEXT NOT NULL,sequence INTEGER NOT NULL,
        PRIMARY KEY(target_key,device_id,shard));
      CREATE TABLE library_frozen(target_key TEXT NOT NULL,device_id TEXT NOT NULL,shard TEXT NOT NULL,sequence INTEGER NOT NULL,
        marks_json TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(target_key,device_id,shard));
      CREATE TABLE library_scan(target_key TEXT NOT NULL,path TEXT NOT NULL,is_directory INTEGER NOT NULL,byte_size INTEGER,etag TEXT,
        title TEXT NOT NULL,format TEXT NOT NULL,run INTEGER NOT NULL,seen_at TEXT NOT NULL,PRIMARY KEY(target_key,path));
      CREATE TABLE library_hidden(target_key TEXT NOT NULL,item TEXT NOT NULL,kind TEXT NOT NULL,hidden_at TEXT NOT NULL,
        PRIMARY KEY(target_key,item));"))
}

/// This device's own catalog contribution for one book; the durable unit of the upload queue.
#[derive(Debug, Clone)]
pub struct MineRow {
    pub hash: String,
    pub rev: u64,
    pub removed: bool,
    pub ready: bool,
    pub byte_size: u64,
    pub cover_hash: Option<String>,
    pub record_sequence: Option<u64>,
    /// `ContentRef` JSON when this device vouches for the content.
    pub content: Option<String>,
    /// Last built `CatalogEntry` JSON, kept so metadata survives a local removal.
    pub entry_json: Option<String>,
    pub dirty: bool,
    pub error: Option<String>,
    pub failures: u32,
    pub next_attempt_ms: i64,
}

impl MineRow {
    pub fn new(hash: &str) -> Self {
        Self { hash: hash.into(), rev: 0, removed: false, ready: false, byte_size: 0, cover_hash: None, record_sequence: None,
            content: None, entry_json: None, dirty: true, error: None, failures: 0, next_attempt_ms: 0 }
    }
}

/// One book as all known devices' current entries merge into one view.
#[derive(Debug, Clone)]
pub struct MergedEntry {
    pub hash: String,
    /// The winning (rev, device) across all devices.
    pub rev: u64,
    pub rev_device: String,
    pub removed: bool,
    pub ready: bool,
    pub content: Option<String>,
    pub cover_hash: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    pub media_type: String,
    pub byte_size: u64,
    pub series_id: Option<String>,
    pub volume_index: Option<f64>,
    pub first_seen_at: String,
}

#[derive(Debug, Clone)]
pub struct ScanRow {
    pub path: String,
    pub is_directory: bool,
    pub byte_size: Option<u64>,
    pub etag: Option<String>,
    pub title: String,
    pub format: String,
    pub run: i64,
    pub seen_at: String,
}

#[derive(Debug, Clone)]
pub struct LocationRow { pub source_type: String, pub source_uri: String, pub cache_path: Option<String> }

#[derive(Debug, Clone)]
pub struct DownloadState { pub status: String, pub downloaded: u64, pub total: Option<u64>, pub error: Option<String> }

impl DownloadState {
    pub fn active(&self) -> bool { matches!(self.status.as_str(), "queued" | "downloading" | "indexing") }
    pub fn fraction(&self) -> Option<f64> {
        match (self.total, self.downloaded) { (Some(total), _) if total > 0 => Some((self.downloaded as f64 / total as f64).min(1.0)), _ => None }
    }
}

#[derive(Debug, Clone)]
pub struct LocalBook { pub id: String, pub hash: String, pub byte_size: u64, pub path: Option<String> }

/// A catalog revision whose bytes were frozen before the first send attempt. The same sequence is
/// always resent with the same body, so a late old request can only repeat itself.
#[derive(Debug, Clone)]
pub struct FrozenRevision { pub shard: String, pub sequence: u64, pub marks_json: String, pub body: String }

/// A book this installation has downloaded from `source_id` before, with the identity it had then.
#[derive(Debug, Clone)]
pub struct KnownLocation { pub path: String, pub hash: String, pub byte_size: u64, pub format: String }

const MINE_COLUMNS: &str = "book_hash,rev,removed,ready,byte_size,cover_hash,record_sequence,content_json,entry_json,dirty,error,failures,next_attempt_ms";

fn mine_row(r: &Row) -> rusqlite::Result<MineRow> {
    Ok(MineRow { hash: r.get(0)?, rev: r.get::<_, i64>(1)?.max(0) as u64, removed: r.get::<_, i64>(2)? != 0, ready: r.get::<_, i64>(3)? != 0,
        byte_size: r.get::<_, i64>(4)?.max(0) as u64, cover_hash: r.get(5)?, record_sequence: r.get::<_, Option<i64>>(6)?.map(|v| v.max(0) as u64),
        content: r.get(7)?, entry_json: r.get(8)?, dirty: r.get::<_, i64>(9)? != 0, error: r.get(10)?, failures: r.get::<_, i64>(11)?.max(0) as u32,
        next_attempt_ms: r.get(12)? })
}

const MERGED_COLUMNS: &str = "book_hash,rev,rev_device,removed,ready,content_json,cover_hash,title,author,format,media_type,byte_size,series_id,volume_index,first_seen_at";

fn merged_row(r: &Row) -> rusqlite::Result<MergedEntry> {
    Ok(MergedEntry { hash: r.get(0)?, rev: r.get::<_, i64>(1)?.max(0) as u64, rev_device: r.get(2)?, removed: r.get::<_, i64>(3)? != 0, ready: r.get::<_, i64>(4)? != 0, content: r.get(5)?, cover_hash: r.get(6)?,
        title: r.get(7)?, author: r.get(8)?, format: r.get(9)?, media_type: r.get(10)?, byte_size: r.get::<_, i64>(11)?.max(0) as u64,
        series_id: r.get(12)?, volume_index: r.get(13)?, first_seen_at: r.get(14)? })
}

const SCAN_COLUMNS: &str = "path,is_directory,COALESCE(byte_size,0),byte_size IS NOT NULL,etag,title,format,run,seen_at";

fn scan_row(r: &Row) -> rusqlite::Result<ScanRow> {
    Ok(ScanRow { path: r.get(0)?, is_directory: r.get::<_, i64>(1)? != 0, byte_size: if r.get::<_, i64>(3)? != 0 { Some(r.get::<_, i64>(2)?.max(0) as u64) } else { None },
        etag: r.get(4)?, title: r.get(5)?, format: r.get(6)?, run: r.get(7)?, seen_at: r.get(8)? })
}

fn rows<T>(conn: &Connection, sql: &str, values: &[&dyn rusqlite::ToSql], map: fn(&Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut statement = db(conn.prepare(sql))?;
    let found = db(statement.query_map(values, map))?;
    let found = db(found.collect::<rusqlite::Result<Vec<T>>>())?;
    Ok(found)
}
/// First column of every row as a string.
fn strings(conn: &Connection, sql: &str, values: &[&dyn rusqlite::ToSql]) -> Result<Vec<String>> {
    let mut statement = db(conn.prepare(sql))?;
    let found = db(statement.query_map(values, |r| r.get::<_, String>(0)))?;
    let found = db(found.collect::<rusqlite::Result<Vec<String>>>())?;
    Ok(found)
}

/// Merged view of every device's current entry for one hash. `(rev, device)` is the only order.
fn merge(candidates: Vec<(String, CatalogEntry)>) -> MergedEntry {
    let rank = |entry: &CatalogEntry, device: &str| (entry.rev, device.to_owned());
    let by_rank = |a: &(String, CatalogEntry), b: &(String, CatalogEntry)| rank(&a.1, &a.0).cmp(&rank(&b.1, &b.0));
    let pick = |test: &dyn Fn(&CatalogEntry) -> bool| candidates.iter().filter(|(_, entry)| test(entry)).max_by(|a, b| by_rank(a, b));
    let state = pick(&|_| true).expect("at least one candidate");
    let named = |entry: &CatalogEntry| !entry.title.is_empty();
    let meta = pick(&|e| named(e) && (e.ready || e.content.is_some())).or_else(|| pick(&named)).unwrap_or(state);
    let content = pick(&|e| e.ready && e.content.is_some());
    let removed = state.1.removed;
    MergedEntry {
        hash: state.1.hash.clone(), rev: state.1.rev, rev_device: state.0.clone(), removed, ready: !removed && content.is_some(), content: content.and_then(|(_, entry)| entry.content.as_ref()).and_then(|content| serde_json::to_string(content).ok()),
        cover_hash: meta.1.cover.clone(), title: meta.1.title.clone(), author: meta.1.author.clone(), format: meta.1.format.clone(),
        media_type: meta.1.media_type.clone(), byte_size: meta.1.byte_size, series_id: meta.1.series_id.clone(), volume_index: meta.1.volume_index,
        first_seen_at: String::new(),
    }
}

impl Store {
    pub fn library_enabled(&self) -> Result<bool> {
        let enabled: Option<i64> = db(self.connection()?.query_row("SELECT enabled FROM library_config WHERE id=1", [], |r| r.get(0)).optional())?;
        Ok(enabled.is_some_and(|v| v != 0))
    }

    pub fn set_library_enabled(&self, enabled: bool) -> Result<()> {
        db(self.connection()?.execute("INSERT INTO library_config(id,enabled) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled", [enabled]))?;
        Ok(())
    }

    /// Content identities this device knows without owning a local copy; the record engine pulls for them too.
    pub fn library_known_hashes(&self) -> Result<Vec<String>> {
        let conn = self.connection()?;
        strings(&conn, "SELECT book_hash FROM library_mine WHERE removed=0 UNION SELECT book_hash FROM library_entries WHERE removed=0", &[])
    }

    pub fn library_state_get(&self, key: &str) -> Result<Option<String>> {
        Ok(db(self.connection()?.query_row("SELECT value FROM library_state WHERE key=?1", [key], |r| r.get(0)).optional())?)
    }
    pub fn library_state_set(&self, key: &str, value: &str) -> Result<()> {
        db(self.connection()?.execute("INSERT INTO library_state(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value]))?;
        Ok(())
    }
    pub fn library_state_del(&self, key: &str) -> Result<()> { db(self.connection()?.execute("DELETE FROM library_state WHERE key=?1", [key]))?; Ok(()) }

    /// Drops everything cached for another sync target. `true` when the target changed.
    pub fn library_retarget(&self, key: &str) -> Result<bool> {
        let conn = self.connection()?;
        let current: Option<String> = db(conn.query_row("SELECT value FROM library_state WHERE key='target'", [], |r| r.get(0)).optional())?;
        if current.as_deref() == Some(key) { return Ok(false); }
        db(conn.execute("DELETE FROM library_state", []))?;
        for table in ["library_mine", "library_remote", "library_entries", "library_shards", "library_frozen", "library_scan", "library_hidden"] {
            db(conn.execute(&format!("DELETE FROM {table} WHERE target_key<>?1"), [key]))?;
        }
        db(conn.execute("INSERT INTO library_state(key,value) VALUES('target',?1)", [key]))?;
        Ok(true)
    }

    pub fn library_mine_get(&self, key: &str, hash: &str) -> Result<Option<MineRow>> {
        Ok(db(self.connection()?.query_row(&format!("SELECT {MINE_COLUMNS} FROM library_mine WHERE target_key=?1 AND book_hash=?2"), params![key, hash], mine_row).optional())?)
    }

    pub fn library_mine_upsert(&self, key: &str, row: &MineRow) -> Result<()> {
        db(self.connection()?.execute("INSERT INTO library_mine(target_key,book_hash,rev,removed,ready,byte_size,cover_hash,record_sequence,content_json,entry_json,dirty,error,failures,next_attempt_ms,updated_at)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
            ON CONFLICT(target_key,book_hash) DO UPDATE SET rev=excluded.rev,removed=excluded.removed,ready=excluded.ready,byte_size=excluded.byte_size,
            cover_hash=excluded.cover_hash,record_sequence=excluded.record_sequence,content_json=excluded.content_json,entry_json=excluded.entry_json,
            dirty=excluded.dirty,error=excluded.error,failures=excluded.failures,next_attempt_ms=excluded.next_attempt_ms,updated_at=excluded.updated_at",
            params![key, row.hash, row.rev as i64, row.removed, row.ready, row.byte_size as i64, row.cover_hash, row.record_sequence.map(|v| v as i64),
                row.content, row.entry_json, row.dirty, row.error, row.failures, row.next_attempt_ms, now()]))?;
        Ok(())
    }

    pub fn library_mine_all(&self, key: &str) -> Result<Vec<MineRow>> {
        rows(&self.connection()?, &format!("SELECT {MINE_COLUMNS} FROM library_mine WHERE target_key=?1 ORDER BY rowid"), &[&key], mine_row)
    }

    /// Entry ids start with `sha256:` (7 characters); the shard key is the first hex character.
    pub fn library_mine_shard(&self, key: &str, shard: &str) -> Result<Vec<MineRow>> {
        rows(&self.connection()?, &format!("SELECT {MINE_COLUMNS} FROM library_mine WHERE target_key=?1 AND substr(book_hash,8,1)=?2 ORDER BY rowid"), &[&key, &shard], mine_row)
    }

    pub fn library_mine_dirty_shards(&self, key: &str) -> Result<Vec<String>> {
        strings(&self.connection()?, "SELECT DISTINCT substr(book_hash,8,1) FROM library_mine WHERE target_key=?1 AND dirty=1", &[&key])?;
        strings(&self.connection()?, "SELECT DISTINCT substr(book_hash,8,1) FROM library_mine WHERE target_key=?1 AND dirty=1", &[&key])
    }

    /// Clears the dirty mark only for the exact revision that was just published.
    pub fn library_mine_clean(&self, key: &str, hash: &str, rev: u64, record_sequence: Option<u64>, entry_json: Option<&str>) -> Result<()> {
        db(self.connection()?.execute("UPDATE library_mine SET dirty=0,entry_json=COALESCE(?4,entry_json) WHERE target_key=?1 AND book_hash=?2 AND rev=?3 AND record_sequence IS ?5",
            params![key, hash, rev as i64, entry_json, record_sequence.map(|v| v as i64)]))?;
        Ok(())
    }

    pub fn library_mine_reset_failures(&self, key: &str) -> Result<()> {
        db(self.connection()?.execute("UPDATE library_mine SET failures=0,next_attempt_ms=0 WHERE target_key=?1", [key]))?;
        Ok(())
    }

    /// Local work that should reach the server right away instead of waiting for the slow cycle.
    pub fn library_quick_due(&self, key: &str) -> Result<bool> {
        let conn = self.connection()?;
        let undeclared: i64 = db(conn.query_row("SELECT COUNT(*) FROM books b JOIN book_locations l ON l.book_id=b.id JOIN sources s ON s.id=l.source_id
            WHERE s.type IN ('local_import','local_folder') AND NOT EXISTS(SELECT 1 FROM library_mine m WHERE m.target_key=?1 AND m.book_hash=b.content_hash) LIMIT 1", [key], |r| r.get(0)))?;
        let dirty: i64 = db(conn.query_row("SELECT COUNT(*) FROM library_mine WHERE target_key=?1 AND dirty=1 LIMIT 1", [key], |r| r.get(0)))?;
        let frozen: i64 = db(conn.query_row("SELECT COUNT(*) FROM library_frozen WHERE target_key=?1 LIMIT 1", [key], |r| r.get(0)))?;
        Ok(undeclared > 0 || dirty > 0 || frozen > 0)
    }

    pub fn library_frozen_get(&self, key: &str, device: &str, shard: &str) -> Result<Option<FrozenRevision>> {
        Ok(db(self.connection()?.query_row("SELECT sequence,marks_json,body FROM library_frozen WHERE target_key=?1 AND device_id=?2 AND shard=?3", params![key, device, shard],
            |r| Ok(FrozenRevision { shard: shard.to_owned(), sequence: r.get::<_, i64>(0)?.max(0) as u64, marks_json: r.get(1)?, body: r.get(2)? })).optional())?)
    }

    pub fn library_frozen_rows(&self, key: &str, device: &str) -> Result<Vec<FrozenRevision>> {
        rows(&self.connection()?, "SELECT shard,sequence,marks_json,body FROM library_frozen WHERE target_key=?1 AND device_id=?2 ORDER BY rowid", &[&key, &device], |r| Ok(FrozenRevision {
            shard: r.get(0)?, sequence: r.get::<_, i64>(1)?.max(0) as u64, marks_json: r.get(2)?, body: r.get(3)? }))
    }

    pub fn library_frozen_put(&self, key: &str, device: &str, frozen: &FrozenRevision) -> Result<()> {
        db(self.connection()?.execute("INSERT INTO library_frozen(target_key,device_id,shard,sequence,marks_json,body) VALUES(?1,?2,?3,?4,?5,?6)
            ON CONFLICT(target_key,device_id,shard) DO NOTHING", params![key, device, frozen.shard, frozen.sequence as i64, frozen.marks_json, frozen.body]))?;
        Ok(())
    }

    pub fn library_frozen_del(&self, key: &str, device: &str, shard: &str) -> Result<()> {
        db(self.connection()?.execute("DELETE FROM library_frozen WHERE target_key=?1 AND device_id=?2 AND shard=?3", params![key, device, shard]))?;
        Ok(())
    }

    pub fn library_first_upload_error(&self, key: &str) -> Result<Option<String>> {
        Ok(db(self.connection()?.query_row("SELECT error FROM library_mine WHERE target_key=?1 AND removed=0 AND error IS NOT NULL ORDER BY updated_at LIMIT 1", [key], |r| r.get(0)).optional())?)
    }

    /// A whole (device, shard) is replaced at once: the shard file is that device's complete truth for it.
    pub fn library_remote_replace(&self, key: &str, device: &str, shard: &str, entries: &[(String, String)]) -> Result<()> {
        let mut conn = self.connection()?;
        let tx = db(conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate))?;
        db(tx.execute("DELETE FROM library_remote WHERE target_key=?1 AND device_id=?2 AND shard=?3", params![key, device, shard]))?;
        for (hash, json) in entries {
            db(tx.execute("INSERT INTO library_remote(target_key,device_id,shard,book_hash,entry_json) VALUES(?1,?2,?3,?4,?5)", params![key, device, shard, hash, json]))?;
        }
        db(tx.commit())
    }

    pub fn library_shard_sequence(&self, key: &str, device: &str, shard: &str) -> Result<u64> {
        let sequence: Option<i64> = db(self.connection()?.query_row("SELECT sequence FROM library_shards WHERE target_key=?1 AND device_id=?2 AND shard=?3", params![key, device, shard], |r| r.get(0)).optional())?;
        Ok(sequence.unwrap_or(0).max(0) as u64)
    }

    pub fn library_shard_set(&self, key: &str, device: &str, shard: &str, sequence: u64) -> Result<()> {
        db(self.connection()?.execute("INSERT INTO library_shards(target_key,device_id,shard,sequence) VALUES(?1,?2,?3,?4)
            ON CONFLICT(target_key,device_id,shard) DO UPDATE SET sequence=MAX(library_shards.sequence,excluded.sequence)", params![key, device, shard, sequence as i64]))?;
        Ok(())
    }

    pub fn library_entries(&self, key: &str) -> Result<Vec<MergedEntry>> {
        rows(&self.connection()?, &format!("SELECT {MERGED_COLUMNS} FROM library_entries WHERE target_key=?1 ORDER BY first_seen_at DESC,book_hash"), &[&key], merged_row)
    }

    pub fn library_entry(&self, key: &str, hash: &str) -> Result<Option<MergedEntry>> {
        Ok(db(self.connection()?.query_row(&format!("SELECT {MERGED_COLUMNS} FROM library_entries WHERE target_key=?1 AND book_hash=?2"), params![key, hash], merged_row).optional())?)
    }

    /// Recomputes the merged view of one hash from every current entry. Returns the view and whether it
    /// was removed before (`None` = no view existed).
    pub fn library_recompute_entry(&self, key: &str, hash: &str) -> Result<(Option<MergedEntry>, Option<bool>)> {
        let conn = self.connection()?;
        let previous: Option<(i64, String)> = db(conn.query_row("SELECT removed,first_seen_at FROM library_entries WHERE target_key=?1 AND book_hash=?2", params![key, hash], |r| Ok((r.get(0)?, r.get(1)?))).optional())?;
        let mut candidates: Vec<(String, CatalogEntry)> = vec![];
        let device: String = db(conn.query_row("SELECT device_id FROM installation WHERE id=1", [], |r| r.get(0)))?;
        let own: Option<String> = db(conn.query_row("SELECT entry_json FROM library_mine WHERE target_key=?1 AND book_hash=?2 AND entry_json IS NOT NULL", params![key, hash], |r| r.get(0)).optional())?;
        if let Some(json) = &own { if let Ok(entry) = serde_json::from_str::<CatalogEntry>(json) { candidates.push((device.clone(), entry)); } }
        {
            let mut statement = db(conn.prepare("SELECT device_id,entry_json FROM library_remote WHERE target_key=?1 AND book_hash=?2"))?;
            let found = db(statement.query_map(params![key, hash], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))))?;
            let found = db(found.collect::<rusqlite::Result<Vec<_>>>())?;
            for (device, json) in found { if let Ok(entry) = serde_json::from_str::<CatalogEntry>(&json) { candidates.push((device, entry)); } }
        }
        let was_removed = previous.as_ref().map(|(removed, _)| *removed != 0);
        // Nothing asserts this book any more: the view disappears with it.
        if candidates.is_empty() {
            db(conn.execute("DELETE FROM library_entries WHERE target_key=?1 AND book_hash=?2", params![key, hash]))?;
            return Ok((None, was_removed));
        }
        let mut merged = merge(candidates);
        let first_seen = previous.map(|(_, seen)| seen).unwrap_or_else(now);
        merged.first_seen_at = first_seen.clone();
        let content = merged.content.clone();
        db(conn.execute("INSERT INTO library_entries(target_key,book_hash,rev,rev_device,removed,ready,content_json,cover_hash,title,author,format,media_type,byte_size,series_id,volume_index,first_seen_at)
            VALUES(?1,?2,?15,?16,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)
            ON CONFLICT(target_key,book_hash) DO UPDATE SET rev=excluded.rev,rev_device=excluded.rev_device,removed=excluded.removed,ready=excluded.ready,content_json=excluded.content_json,cover_hash=excluded.cover_hash,
            title=excluded.title,author=excluded.author,format=excluded.format,media_type=excluded.media_type,byte_size=excluded.byte_size,series_id=excluded.series_id,
            volume_index=excluded.volume_index", params![key, hash, merged.removed, merged.ready, content, merged.cover_hash, merged.title, merged.author, merged.format,
            merged.media_type, merged.byte_size as i64, merged.series_id, merged.volume_index, first_seen, merged.rev as i64, merged.rev_device]))?;
        Ok((Some(merged), was_removed))
    }

    /// The file a direct entry pointed at no longer matches its book: stop offering it until re-verified.
    pub fn library_mark_unready(&self, key: &str, hash: &str) -> Result<()> {
        let conn = self.connection()?;
        db(conn.execute("UPDATE library_entries SET ready=0,content_json=NULL WHERE target_key=?1 AND book_hash=?2", params![key, hash]))?;
        db(conn.execute("UPDATE library_mine SET ready=0,content_json=NULL,dirty=1 WHERE target_key=?1 AND book_hash=?2 AND removed=0", params![key, hash]))?;
        Ok(())
    }

    pub fn library_scan_upsert(&self, key: &str, entries: &[ScanRow]) -> Result<()> {
        if entries.is_empty() { return Ok(()); }
        let mut conn = self.connection()?;
        let tx = db(conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate))?;
        for row in entries {
            db(tx.execute("INSERT INTO library_scan(target_key,path,is_directory,byte_size,etag,title,format,run,seen_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
                ON CONFLICT(target_key,path) DO UPDATE SET is_directory=excluded.is_directory,byte_size=excluded.byte_size,etag=excluded.etag,title=excluded.title,
                format=excluded.format,run=excluded.run", params![key, row.path, row.is_directory, row.byte_size.map(|v| v as i64), row.etag, row.title, row.format, row.run, row.seen_at]))?;
        }
        db(tx.commit())
    }

    /// Forgets entries directly inside `dir` that this scan run did not see again. Only called for
    /// directories that listed successfully, so a failed read never removes a book.
    pub fn library_scan_prune(&self, key: &str, run: i64, dir: &str) -> Result<()> {
        let conn = self.connection()?;
        if dir.is_empty() {
            db(conn.execute("DELETE FROM library_scan WHERE target_key=?1 AND run<>?2 AND substr(path,1,1)='/' AND instr(substr(path,2),'/')=0", params![key, run]))?;
        } else {
            db(conn.execute("DELETE FROM library_scan WHERE target_key=?1 AND run<>?2 AND substr(path,1,length(?3)+1)=?3||'/' AND instr(substr(path,length(?3)+2),'/')=0", params![key, run, dir]))?;
        }
        Ok(())
    }

    pub fn library_scan_rows(&self, key: &str) -> Result<Vec<ScanRow>> {
        rows(&self.connection()?, &format!("SELECT {SCAN_COLUMNS} FROM library_scan WHERE target_key=?1 ORDER BY rowid"), &[&key], scan_row)
    }

    pub fn library_scan_get(&self, key: &str, path: &str) -> Result<Option<ScanRow>> {
        Ok(db(self.connection()?.query_row(&format!("SELECT {SCAN_COLUMNS} FROM library_scan WHERE target_key=?1 AND path=?2"), params![key, path], scan_row).optional())?)
    }

    pub fn library_hide(&self, key: &str, item: &str, kind: &str) -> Result<()> {
        db(self.connection()?.execute("INSERT INTO library_hidden(target_key,item,kind,hidden_at) VALUES(?1,?2,?3,?4)
            ON CONFLICT(target_key,item) DO UPDATE SET kind=excluded.kind,hidden_at=excluded.hidden_at", params![key, item, kind, now()]))?;
        Ok(())
    }

    /// Only a removal that arrived from another device is lifted by a newer live entry; the user's own hide stays.
    pub fn library_unhide_shared(&self, key: &str, item: &str) -> Result<()> {
        db(self.connection()?.execute("DELETE FROM library_hidden WHERE target_key=?1 AND item=?2 AND kind='shared'", params![key, item]))?;
        Ok(())
    }
    pub fn library_unhide_imported(&self,key:&str,hash:&str)->Result<()> {
        db(self.connection()?.execute("DELETE FROM library_hidden WHERE target_key=?1 AND (item=?2 OR item=?3)",params![key,hash,hex_of(hash)]))?;Ok(())
    }

    pub fn library_hidden_keys(&self, key: &str) -> Result<HashSet<String>> {
        Ok(strings(&self.connection()?, "SELECT item FROM library_hidden WHERE target_key=?1", &[&key])?.into_iter().collect())
    }

    /// Every book with a user-owned original (not a download cache), with that original's path.
    pub fn library_local_books(&self) -> Result<Vec<LocalBook>> {
        let conn = self.connection()?;
        let mut statement = db(conn.prepare("SELECT b.id,b.content_hash,b.byte_size,(SELECT l.source_uri FROM book_locations l JOIN sources s ON s.id=l.source_id
            WHERE l.book_id=b.id AND s.type IN ('local_import','local_folder') ORDER BY l.rowid LIMIT 1) FROM books b ORDER BY b.added_at DESC,b.id"))?;
        let found = db(statement.query_map([], |r| Ok(LocalBook { id: r.get(0)?, hash: r.get(1)?, byte_size: r.get::<_, i64>(2)?.max(0) as u64, path: r.get(3)? })))?;
        Ok(db(found.collect::<rusqlite::Result<Vec<_>>>())?)
    }

    pub fn library_book_id(&self, hash: &str) -> Result<Option<String>> {
        Ok(db(self.connection()?.query_row("SELECT id FROM books WHERE content_hash=?1", [hash], |r| r.get(0)).optional())?)
    }

    pub fn library_known_locations(&self, source_id: &str) -> Result<Vec<KnownLocation>> {
        let conn = self.connection()?;
        let mut statement = db(conn.prepare("SELECT l.source_uri,b.content_hash,b.byte_size,b.format FROM book_locations l JOIN books b ON b.id=l.book_id WHERE l.source_id=?1"))?;
        let found = db(statement.query_map([source_id], |r| Ok(KnownLocation { path: r.get(0)?, hash: r.get(1)?, byte_size: r.get::<_, i64>(2)?.max(0) as u64, format: r.get(3)? })))?;
        Ok(db(found.collect::<rusqlite::Result<Vec<_>>>())?)
    }

    pub fn library_location_rows(&self) -> Result<HashMap<String, Vec<LocationRow>>> {
        let conn = self.connection()?;
        let mut statement = db(conn.prepare("SELECT l.book_id,s.type,l.source_uri,l.local_cache_path FROM book_locations l JOIN sources s ON s.id=l.source_id"))?;
        let found = db(statement.query_map([], |r| Ok((r.get::<_, String>(0)?, LocationRow { source_type: r.get(1)?, source_uri: r.get(2)?, cache_path: r.get(3)? }))))?;
        let found = db(found.collect::<rusqlite::Result<Vec<_>>>())?;
        let mut out: HashMap<String, Vec<LocationRow>> = HashMap::new();
        for (book_id, row) in found { out.entry(book_id).or_default().push(row); }
        Ok(out)
    }

    /// Hashes this device may hold a reading contribution for.
    pub fn library_record_hashes(&self, key: &str) -> Result<Vec<String>> {
        let _conn = ();
        Ok(strings(&self.connection()?, "SELECT DISTINCT book_hash FROM sync_identity WHERE progress_json IS NOT NULL UNION SELECT DISTINCT book_hash FROM sync_bookmarks
            UNION SELECT DISTINCT book_hash FROM sync_deletions UNION SELECT DISTINCT book_hash FROM library_entries WHERE target_key=?1 AND removed=0", &[&key])?)
    }

    /// Newest download task per remote path of one source.
    pub fn library_download_states(&self, source_id: &str) -> Result<HashMap<String, DownloadState>> {
        let conn = self.connection()?;
        let mut statement = db(conn.prepare("SELECT remote_path,status,downloaded_bytes,total_bytes,error FROM downloads WHERE source_id=?1 ORDER BY rowid"))?;
        let found = db(statement.query_map([source_id], |r| Ok((r.get::<_, String>(0)?, DownloadState { status: r.get(1)?, downloaded: r.get::<_, i64>(2)?.max(0) as u64,
            total: r.get::<_, Option<i64>>(3)?.map(|v| v.max(0) as u64), error: r.get(4)? }))))?;
        let found = db(found.collect::<rusqlite::Result<Vec<_>>>())?;
        Ok(found.into_iter().collect())
    }

    /// (pending uploads, failed uploads, live catalog entries, local books, scanned server entries)
    pub fn library_counts(&self, key: &str) -> Result<(u64, u64, u64, u64, u64)> {
        let conn = self.connection()?;
        let count = |sql: &str, values: &[&dyn rusqlite::ToSql]| -> Result<u64> { Ok(db(conn.query_row(sql, values, |r| r.get::<_, i64>(0)))?.max(0) as u64) };
        let pending = count("SELECT COUNT(*) FROM (SELECT DISTINCT b.content_hash FROM books b JOIN book_locations l ON l.book_id=b.id JOIN sources s ON s.id=l.source_id
            WHERE s.type IN ('local_import','local_folder')) WHERE NOT EXISTS(SELECT 1 FROM library_mine m WHERE m.target_key=?1 AND m.book_hash=content_hash AND m.ready=1 AND m.removed=0)", &[&key])?;
        let failed = count("SELECT COUNT(*) FROM library_mine WHERE target_key=?1 AND removed=0 AND error IS NOT NULL", &[&key])?;
        let remote = count("SELECT COUNT(*) FROM library_entries WHERE target_key=?1 AND removed=0", &[&key])?;
        let local = count("SELECT COUNT(*) FROM books", &[])?;
        let scanned = count("SELECT COUNT(*) FROM library_scan WHERE target_key=?1", &[&key])?;
        Ok((pending, failed, remote, local, scanned))
    }
}
