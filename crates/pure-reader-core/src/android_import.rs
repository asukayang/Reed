use crate::{files, model::ImportReport, store::Store};
use std::{fs, path::Path};

// Documents.kt gives every selection a fresh imports/<uuid>/<display name>.
// Never sweep the inbox: other selections may still be copying or queued.
fn private_copy(inbox: &Path, path: &Path) -> bool {
    let Some(dir) = path.parent() else {
        return false;
    };
    dir.parent() == Some(inbox)
        && dir
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
}

impl Store {
    pub(crate) fn import_android(&self, paths: Vec<String>) -> ImportReport {
        let report = self.import_paths(paths.clone());
        let Some(inbox) = self
            .root
            .parent()
            .and_then(|p| p.join("imports").canonicalize().ok())
        else {
            return report;
        };
        for selected in paths {
            let Ok(path) = fs::canonicalize(selected) else {
                continue;
            };
            if private_copy(&inbox, &path) {
                // If the DB is unavailable, keep the copy rather than guessing ownership.
                let _ = self.reclaim_copy(&inbox, &path);
            }
        }
        report
    }

    fn reclaim_copy(&self, inbox: &Path, path: &Path) -> files::Result<()> {
        let _gate = self.write_gate.lock().map_err(|e| e.to_string())?;
        let conn = self.connection()?;
        let uri = path.to_string_lossy();
        // A tree may have partially succeeded. Never remove a referenced descendant.
        let prefix = format!("{uri}{}", std::path::MAIN_SEPARATOR);
        let mut query = conn
            .prepare(
                "SELECT l.rowid,l.book_id,l.source_uri,b.content_hash FROM book_locations l
            JOIN books b ON b.id=l.book_id WHERE l.source_id='local-import'
            AND (l.source_uri=?1 OR instr(l.source_uri,?2)=1)",
            )
            .map_err(|e| e.to_string())?;
        let locations = query
            .query_map([uri.as_ref(), &prefix], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        match locations.as_slice() {
            [] => {} // Rejected before registration.
            [(row, id, source, expected)] if source == &uri => {
                // Retain the earliest intact private source, even for concurrent imports.
                let mut earlier = conn
                    .prepare(
                        "SELECT source_uri FROM book_locations WHERE book_id=?1
                    AND source_id='local-import' AND rowid < ?2",
                    )
                    .map_err(|e| e.to_string())?;
                let mut candidates = earlier
                    .query_map(rusqlite::params![id, row], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                let duplicate = candidates.any(|item| {
                    let Ok(old) = item else { return false };
                    let old = Path::new(&old);
                    if !private_copy(inbox, old) || old == path {
                        return false;
                    }
                    let hash = if old.is_dir() {
                        files::folder_hash(old).map(|v| v.0)
                    } else {
                        files::hash_file(old)
                    };
                    hash.is_ok_and(|h| expected.strip_prefix("sha256:") == Some(h.as_str()))
                });
                if !duplicate {
                    return Ok(());
                }
                drop(candidates);
                let removed = conn.execute("DELETE FROM book_locations WHERE rowid=?1 AND book_id=?2 AND source_uri=?3",
                    rusqlite::params![row,id,source]).map_err(|e| e.to_string())?;
                if removed != 1 {
                    return Ok(());
                }
            }
            _ => return Ok(()),
        }
        if path.is_dir() {
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        }
        .map_err(|e| e.to_string())?;
        if let Some(dir) = path.parent() {
            let _ = fs::remove_dir(dir);
        }
        Ok(())
    }
}


