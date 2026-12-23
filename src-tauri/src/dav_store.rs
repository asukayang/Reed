//! SQLite schema and queries for WebDAV sources, download tasks and cache state.
use crate::{dav_model::*, files::Result, store::Store, webdav};
use rusqlite::{params, Connection, OptionalExtension, Row};

/// Runs inside the caller's migration transaction; never touches `user_version`.
pub fn migrate(conn: &Connection) -> Result<()> {
    // Runs exactly once (user_version 1 -> 2) inside the caller's transaction, so incomplete
    // steps fail loudly instead of being skipped.
    conn.execute_batch("ALTER TABLE sources ADD COLUMN endpoint_url TEXT;
            ALTER TABLE sources ADD COLUMN username TEXT NOT NULL DEFAULT '';
            ALTER TABLE sources ADD COLUMN credential_ref TEXT;
            ALTER TABLE sources ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;").map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE book_locations_new(
              book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE, source_id TEXT NOT NULL REFERENCES sources(id),
              source_uri TEXT NOT NULL,local_cache_path TEXT,PRIMARY KEY(book_id,source_id,source_uri));
            INSERT INTO book_locations_new SELECT book_id,source_id,source_uri,local_cache_path FROM book_locations;
            DROP TABLE book_locations;
            ALTER TABLE book_locations_new RENAME TO book_locations;").map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE downloads(
          id TEXT PRIMARY KEY, source_id TEXT NOT NULL, remote_path TEXT NOT NULL, name TEXT NOT NULL,
          is_directory INTEGER NOT NULL, status TEXT NOT NULL, downloaded_bytes INTEGER NOT NULL DEFAULT 0,
          total_bytes INTEGER, book_id TEXT REFERENCES books(id) ON DELETE SET NULL, error TEXT,
          created_at TEXT NOT NULL);
        CREATE INDEX downloads_book ON downloads(book_id);").map_err(|e| e.to_string())?;
    Ok(())
}

const SOURCE_COLUMNS: &str = "id,name,endpoint_url,COALESCE(username,''),root_path,credential_ref IS NOT NULL,credential_ref FROM sources WHERE type='webdav'";

fn source_row(r: &Row) -> rusqlite::Result<DavSource> {
    Ok(DavSource {
        id: r.get(0)?, name: r.get(1)?, endpoint_url: r.get::<_, Option<String>>(2)?.unwrap_or_default(), username: r.get(3)?,
        root_path: r.get(4)?, has_password: r.get::<_, i64>(5)? != 0, credential_ref: r.get(6)?,
    })
}

fn task_row(r: &Row) -> rusqlite::Result<DownloadTask> {
    Ok(DownloadTask {
        id: r.get(0)?, source_id: r.get(1)?, remote_path: r.get(2)?, name: r.get(3)?, is_directory: r.get::<_, i64>(4)? != 0,
        status: r.get(5)?, downloaded_bytes: r.get::<_, i64>(6)?.max(0) as u64,
        total_bytes: r.get::<_, Option<i64>>(7)?.map(|v| v.max(0) as u64),
        book_id: r.get(8)?, error: r.get(9)?,
    })
}

const TASK_COLUMNS: &str = "id,source_id,remote_path,name,is_directory,status,downloaded_bytes,total_bytes,book_id,error";

fn rows<T>(conn: &Connection, sql: &str, params: impl rusqlite::Params, map: fn(&Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let out = stmt.query_map(params, map).map_err(|e| e.to_string())?.collect::<std::result::Result<_, _>>().map_err(|e| e.to_string())?;
    Ok(out)
}

/// A book's managed download location, if any.
pub struct DavLocation { pub source_id: String, pub remote_path: String, pub cache_path: Option<String> }

impl Store {
    /// Enabled connections only; removed ones stay reachable through `dav_source` for cache display.
    pub fn dav_sources(&self) -> Result<Vec<DavSource>> {
        rows(&self.connection()?, &format!("SELECT {SOURCE_COLUMNS} AND COALESCE(enabled,1)=1 ORDER BY rowid"), [], source_row)
    }

    /// Also returns a removed (disabled) connection.
    pub fn dav_source(&self, id: &str) -> Result<DavSource> {
        self.connection()?.query_row(&format!("SELECT {SOURCE_COLUMNS} AND id=?1"), [id], source_row).optional().map_err(|e| e.to_string())?
            .ok_or_else(|| "WebDAV source not found".into())
    }

    pub fn save_dav_source(&self, input: SaveDavSource) -> Result<DavSource> {
        Self::validate_dav_source(&input)?;
        let root_path = webdav::normalize_path(&input.root_path)?;
        let _gate = self.write_gate.lock().map_err(|e| e.to_string())?;
        let conn = self.connection()?;
        // A client-supplied id may belong to a connection that does not exist yet (the service
        // generates ids before the first save), so absence is not an error here.
        let id = input.id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let existing = self.dav_source(&id).ok();
        let credential_ref = if input.password.as_deref() == Some("") { None }
            else { existing.as_ref().and_then(|s| s.credential_ref.clone())
                .or_else(|| input.password.as_ref().filter(|p| !p.is_empty()).map(|_| crate::credentials::credential_ref(&id))) };
        conn.execute("INSERT INTO sources(id,type,name,root_path,endpoint_url,username,credential_ref,enabled) VALUES(?1,'webdav',?2,?3,?4,?5,?6,1)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,root_path=excluded.root_path,endpoint_url=excluded.endpoint_url,
            username=excluded.username,credential_ref=excluded.credential_ref,enabled=1",
            params![id, input.name.trim(), root_path, input.endpoint_url.trim(), input.username.trim(), credential_ref]).map_err(|e| e.to_string())?;
        self.dav_source(&id)
    }

    /// Pure checks on the form; no database or credential access.
    pub(crate) fn validate_dav_source_form(&self, input: &SaveDavSource) -> Result<()> {
        Self::validate_dav_source(input)
    }

    pub(crate) fn validate_dav_source(input: &SaveDavSource) -> Result<()> {
        if input.name.trim().is_empty() { return Err("连接名称不能为空".into()); }
        // The password belongs to the credential store only; it must never sit inside the URL
        // that is saved in SQLite and returned to the frontend.
        match url::Url::parse(input.endpoint_url.trim()) {
            Ok(url) if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() => return Err("服务地址必须是 http(s) 地址".into()),
            Ok(url) if !url.username().is_empty() || url.password().is_some() => return Err("服务地址里不能包含用户名或密码，请填在各自的输入框".into()),
            Ok(_) => {},
            Err(_) => return Err("服务地址格式不正确".into()),
        }
        webdav::normalize_path(&input.root_path)?;
        Ok(())
    }

    pub fn dav_source_enabled(&self, id: &str) -> Result<bool> {
        self.connection()?.query_row("SELECT COALESCE(enabled,1)!=0 FROM sources WHERE id=?1 AND type='webdav'", [id], |r| r.get(0))
            .optional().map_err(|e| e.to_string())?.ok_or_else(|| "WebDAV source not found".into())
    }

    /// Disables the connection. Locations, cached files and tasks are kept.
    pub fn remove_dav_source(&self, id: &str) -> Result<()> {
        let _gate = self.write_gate.lock().map_err(|e| e.to_string())?;
        let changed = self.connection()?.execute("UPDATE sources SET enabled=0,credential_ref=NULL WHERE id=?1 AND type='webdav'", [id]).map_err(|e| e.to_string())?;
        if changed == 0 { return Err("WebDAV source not found".into()); }
        Ok(())
    }

    pub fn download_tasks(&self) -> Result<Vec<DownloadTask>> {
        rows(&self.connection()?, &format!("SELECT {TASK_COLUMNS} FROM downloads ORDER BY rowid"), [], task_row)
    }

    pub(crate) fn download_task(&self, id: &str) -> Result<DownloadTask> {
        self.connection()?.query_row(&format!("SELECT {TASK_COLUMNS} FROM downloads WHERE id=?1"), [id], task_row).optional().map_err(|e| e.to_string())?
            .ok_or_else(|| "Download task not found".into())
    }

    pub(crate) fn unfinished_downloads(&self) -> Result<Vec<DownloadTask>> {
        rows(&self.connection()?, &format!("SELECT {TASK_COLUMNS} FROM downloads WHERE status IN ('queued','downloading','indexing') ORDER BY rowid"), [], task_row)
    }

    pub(crate) fn insert_download(&self, task: &DownloadTask) -> Result<()> {
        self.connection()?.execute("INSERT INTO downloads(id,source_id,remote_path,name,is_directory,status,downloaded_bytes,book_id,created_at) VALUES(?1,?2,?3,?4,?5,?6,0,NULL,?7)",
            params![task.id, task.source_id, task.remote_path, task.name, task.is_directory, task.status, chrono::Utc::now().to_rfc3339()]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// A finished task is final: a late worker update cannot overwrite completed or cancelled.
    pub(crate) fn update_download(&self, id: &str, status: &str, error: Option<&str>) -> Result<()> {
        let final_state = matches!(status, "failed" | "cancelled" | "completed");
        self.connection()?.execute(&format!("UPDATE downloads SET status=?2,error=?3 WHERE id=?1 AND status NOT IN ('completed'{})", if final_state { ",'cancelled'" } else { "" }),
            params![id, status, error]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn download_progress(&self, id: &str, downloaded: u64, total: Option<u64>) -> Result<()> {
        self.connection()?.execute("UPDATE downloads SET downloaded_bytes=?2,total_bytes=COALESCE(?3,total_bytes) WHERE id=?1", params![id, downloaded as i64, total.map(|v| v as i64)]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn download_for(&self, source_id: &str, remote_path: &str) -> Result<Option<DownloadTask>> {
        self.connection()?.query_row(&format!("SELECT {TASK_COLUMNS} FROM downloads WHERE source_id=?1 AND remote_path=?2 ORDER BY rowid DESC LIMIT 1"), params![source_id, remote_path], task_row)
            .optional().map_err(|e| e.to_string())
    }

    /// Registers the imported cache file under its remote location and finishes the task.
    pub(crate) fn register_download(&self, task_id: &str, book_id: &str, source_id: &str, remote_path: &str, cache_path: &str) -> Result<()> {
        let _gate = self.write_gate.lock().map_err(|e| e.to_string())?;
        let mut conn = self.connection()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
        // The managed copy must not stay registered as a user-owned "local-import" original.
        // import_one stored the location root-relative; delete both that relative form and the
        // older absolute form so the cache never survives as a fake user original (a real user
        // import under a different source_uri is left untouched).
        let relative = self.managed_uri(std::path::Path::new(cache_path));
        tx.execute("DELETE FROM book_locations WHERE book_id=?1 AND source_id='local-import' AND source_uri IN (?2,?3)", params![book_id, cache_path, relative]).map_err(|e| e.to_string())?;
        // The local cache path is stored root-relative so it survives an iOS container move.
        tx.execute("INSERT INTO book_locations(book_id,source_id,source_uri,local_cache_path) VALUES(?1,?2,?3,?4)
            ON CONFLICT(book_id,source_id,source_uri) DO UPDATE SET local_cache_path=excluded.local_cache_path", params![book_id, source_id, remote_path, relative]).map_err(|e| e.to_string())?;
        tx.execute("UPDATE downloads SET status='completed',book_id=?2,error=NULL,downloaded_bytes=COALESCE(total_bytes,downloaded_bytes) WHERE id=?1", params![task_id, book_id]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        self.verified_sources.lock().map_err(|e| e.to_string())?.remove(book_id);
        Ok(())
    }

    pub(crate) fn dav_location(&self, book_id: &str) -> Result<Option<DavLocation>> {
        self.connection()?.query_row("SELECT source_id,source_uri,local_cache_path FROM book_locations WHERE book_id=?1 AND source_id!='local-import' AND source_id!='local_folder' ORDER BY rowid LIMIT 1", [book_id],
            |r| Ok(DavLocation { source_id: r.get(0)?, remote_path: r.get(1)?, cache_path: r.get(2)? })).optional().map_err(|e| e.to_string())
    }

    pub fn book_cache(&self, book_id: &str) -> Result<BookCache> {
        self.get(book_id)?;
        let conn = self.connection()?;
        let rows = conn.prepare("SELECT source_id,local_cache_path FROM book_locations WHERE book_id=?1").map_err(|e| e.to_string())?
            .query_map([book_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))).map_err(|e| e.to_string())?
            .collect::<std::result::Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
        let mut cache = BookCache { book_id: book_id.into(), cached: false, has_remote: false };
        for (source_id, cache_path) in rows {
            if source_id == "local-import" || source_id == "local_folder" { cache.cached = true; continue; }
            cache.has_remote = true;
            if cache_path.as_deref().is_some_and(|p| self.resolve_uri(p).exists()) { cache.cached = true; }
        }
        Ok(cache)
    }

    /// Drops the cache paths of a book's remote locations. Files are removed by `DavService::clear_cache`.
    pub fn clear_book_cache(&self, book_id: &str) -> Result<()> {
        self.connection()?.execute("UPDATE book_locations SET local_cache_path=NULL WHERE book_id=?1", [book_id]).map_err(|e| e.to_string())?;
        self.verified_sources.lock().map_err(|e| e.to_string())?.remove(book_id);
        Ok(())
    }
}


