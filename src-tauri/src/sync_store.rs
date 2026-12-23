use crate::{files::Result, model::{Book, LocalProgress, Locator}, store::Store, sync_model::*};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{de::DeserializeOwned, Serialize};
use std::collections::BTreeMap;

fn db<T>(value:rusqlite::Result<T>)->Result<T>{value.map_err(|e|e.to_string())}
fn encode<T:Serialize>(value:&T)->Result<String>{serde_json::to_string(value).map_err(|e|e.to_string())}
fn decode<T:DeserializeOwned>(value:&str)->Result<T>{serde_json::from_str(value).map_err(|e|e.to_string())}
fn device(conn:&Connection)->Result<String>{db(conn.query_row("SELECT device_id FROM installation WHERE id=1",[],|r|r.get(0)))}
fn target_key(conn:&Connection)->Result<Option<String>>{db(conn.query_row("SELECT target_key FROM sync_config WHERE id=1",[],|r|r.get(0)).optional())}
fn strings(conn:&Connection,query:&str,values:&[&dyn rusqlite::ToSql])->Result<Vec<String>> {
    let mut stmt=db(conn.prepare(query))?;
    let rows=db(stmt.query_map(values,|r|r.get(0)))?;
    db(rows.collect())
}

pub(crate) fn migrate(conn:&Connection)->Result<()> {
    db(conn.execute_batch("CREATE TABLE sync_config(id INTEGER PRIMARY KEY CHECK(id=1),target_key TEXT NOT NULL,source_id TEXT NOT NULL,root_path TEXT NOT NULL,last_success_at TEXT,error TEXT,retry_after_ms INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE sync_identity(book_hash TEXT PRIMARY KEY,progress_sequence INTEGER NOT NULL DEFAULT 0,snapshot_sequence INTEGER NOT NULL DEFAULT 0,progress_json TEXT);
      CREATE TABLE sync_bookmarks(book_hash TEXT NOT NULL,id TEXT NOT NULL,origin_device TEXT NOT NULL,bookmark_json TEXT NOT NULL,PRIMARY KEY(book_hash,id));
      CREATE TABLE sync_deletions(book_hash TEXT NOT NULL,bookmark_id TEXT NOT NULL,device_id TEXT NOT NULL,deleted_at TEXT NOT NULL,PRIMARY KEY(book_hash,bookmark_id,device_id));
      CREATE TABLE sync_remote(target_key TEXT NOT NULL,book_hash TEXT NOT NULL,device_id TEXT NOT NULL,snapshot_sequence INTEGER NOT NULL,payload_json TEXT NOT NULL,PRIMARY KEY(target_key,book_hash,device_id));
      CREATE TABLE sync_decisions(target_key TEXT NOT NULL,book_hash TEXT NOT NULL,device_id TEXT NOT NULL,progress_sequence INTEGER NOT NULL,PRIMARY KEY(target_key,book_hash,device_id));
      CREATE TABLE sync_pull_retry(target_key TEXT NOT NULL,book_hash TEXT NOT NULL,failures INTEGER NOT NULL,next_attempt_ms INTEGER NOT NULL,error TEXT NOT NULL,PRIMARY KEY(target_key,book_hash));
      CREATE TABLE sync_outbox(target_key TEXT NOT NULL,book_hash TEXT NOT NULL,dirty_sequence INTEGER NOT NULL,frozen_sequence INTEGER,frozen_json TEXT,failures INTEGER NOT NULL DEFAULT 0,next_attempt_ms INTEGER NOT NULL DEFAULT 0,first_dirty_ms INTEGER NOT NULL,ready_after_ms INTEGER NOT NULL,error TEXT,PRIMARY KEY(target_key,book_hash));
      CREATE TABLE bookmarks_v2(id TEXT PRIMARY KEY,book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,locator_json TEXT NOT NULL,excerpt TEXT,note TEXT,color TEXT,created_at TEXT NOT NULL);
      INSERT INTO bookmarks_v2 SELECT id,book_id,locator_json,excerpt,note,color,created_at FROM bookmarks;
      DROP TABLE bookmarks;
      ALTER TABLE bookmarks_v2 RENAME TO bookmarks;
      CREATE INDEX bookmarks_book ON bookmarks(book_id);"))?;
    let id=device(conn)?;
    let mut stmt=db(conn.prepare("SELECT b.content_hash,b.media_type,p.locator_json,p.percentage,p.updated_at,p.sequence FROM books b JOIN reading_progress p ON p.book_id=b.id"))?;
    let rows=db(stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,f64>(3)?,r.get::<_,String>(4)?,r.get::<_,u64>(5)?))))?;
    for row in rows {let(hash,media,loc,percentage,updated_at,sequence)=db(row)?;
        let p=SyncProgress{media_type:media,locator:decode(&loc)?,percentage,updated_at,sequence,context:BTreeMap::new()};
        db(conn.execute("INSERT INTO sync_identity(book_hash,progress_sequence,progress_json) VALUES(?1,?2,?3)",params![hash,sequence,encode(&p)?]))?;
    }
    let mut stmt=db(conn.prepare("SELECT b.content_hash,m.id,m.locator_json,m.excerpt,m.note,m.color,m.created_at FROM bookmarks m JOIN books b ON b.id=m.book_id"))?;
    let rows=db(stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,String>(6)?))))?;
    for row in rows {let(hash,mark_id,loc,excerpt,note,color,created_at)=db(row)?;
        let b=SyncBookmark{id:mark_id,locator:decode(&loc)?,excerpt,note,color,created_at};
        db(conn.execute("INSERT INTO sync_bookmarks VALUES(?1,?2,?3,?4)",params![hash,b.id,id,encode(&b)?]))?;
    }
    Ok(())
}

pub(crate) fn last_progress_sequence(conn:&Connection,hash:&str)->Result<u64>{
    let sequence=db(conn.query_row("SELECT progress_sequence FROM sync_identity WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?.unwrap_or(0);
    Ok(sequence.max(progress_context(conn,hash)?.get(&device(conn)?).copied().unwrap_or(0)))
}

pub(crate) fn migrate_v3(conn:&Connection)->Result<()> {
    db(conn.execute_batch("CREATE TABLE IF NOT EXISTS sync_context(book_hash TEXT PRIMARY KEY,context_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_view(book_hash TEXT PRIMARY KEY,progress_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_transport(target_key TEXT NOT NULL,book_hash TEXT NOT NULL,device_id TEXT NOT NULL,etag TEXT NOT NULL,PRIMARY KEY(target_key,book_hash,device_id));"))
}
fn save_view(conn:&Connection,hash:&str,p:&LocalProgress)->Result<()> {
    let exists:bool=db(conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_view')",[],|r|r.get(0)))?;
    if exists {db(conn.execute("INSERT INTO sync_view VALUES(?1,?2) ON CONFLICT(book_hash) DO UPDATE SET progress_json=excluded.progress_json",params![hash,encode(p)?]))?;}
    Ok(())
}
fn progress_context(conn:&Connection,hash:&str)->Result<BTreeMap<String,u64>> {
    // v2 transport tests can still open the unchanged v2 schema during the staged integration.
    let exists:bool=db(conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_context')",[],|r|r.get(0)))?;
    if !exists{return Ok(BTreeMap::new());}
    let json:Option<String>=db(conn.query_row("SELECT context_json FROM sync_context WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?;
    json.map(|s|decode(&s)).transpose().map(|v|v.unwrap_or_default())
}

#[derive(Clone)]
struct ProgressVersion {device_id:String,device_name:String,progress:SyncProgress}
fn progress_versions(conn:&Connection,key:&str,hash:&str,device_name:&str)->Result<Vec<ProgressVersion>> {
    let mut result=vec![];
    let own:Option<String>=db(conn.query_row("SELECT progress_json FROM sync_identity WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?.flatten();
    if let Some(json)=own {result.push(ProgressVersion{device_id:device(conn)?,device_name:device_name.to_owned(),progress:decode(&json)?});}
    for raw in strings(conn,"SELECT payload_json FROM sync_remote WHERE target_key=?1 AND book_hash=?2 ORDER BY device_id",&[&key,&hash])? {
        let snapshot:BookSyncSnapshot=decode(&raw)?;
        if let Some(progress)=snapshot.progress {result.push(ProgressVersion{device_id:snapshot.device_id,device_name:snapshot.device_name,progress});}
    }
    Ok(result)
}
fn frontier(versions:&[ProgressVersion])->Vec<ProgressVersion> {
    versions.iter().filter(|version|!versions.iter().any(|other|other.device_id!=version.device_id && other.progress.context.get(&version.device_id).is_some_and(|seq|*seq>=version.progress.sequence))).cloned().collect()
}
fn active_frontier(conn:&Connection,key:&str,hash:&str,device_name:&str)->Result<Vec<ProgressVersion>> {
    let me=device(conn)?;let context=progress_context(conn,hash)?;
    let view:Option<String>=db(conn.query_row("SELECT progress_json FROM sync_view WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?;
    let view=view.map(|s|decode::<LocalProgress>(&s)).transpose()?;
    let mut active=vec![];
    for version in progress_versions(conn,key,hash,device_name)? {
        let decided:u64=db(conn.query_row("SELECT progress_sequence FROM sync_decisions WHERE target_key=?1 AND book_hash=?2 AND device_id=?3",params![key,hash,version.device_id],|r|r.get(0)).optional())?.unwrap_or(0);
        // Keep the actual adopted baseline even though it has been confirmed; a genuinely
        // concurrent new branch must still conflict with that baseline. Merely ignored
        // remote positions must not suppress the user's local branch or other candidates.
        let adopted=view.as_ref().is_some_and(|v|v.locator==version.progress.locator) && context.get(&version.device_id).is_some_and(|s|*s>=version.progress.sequence);
        if version.device_id==me || version.progress.sequence>decided || adopted {active.push(version);}
    }
    Ok(frontier(&active))
}
fn location_reached(target:&Locator,reported:&Locator)->bool {
    if let (Locator::Comic{page_index:a,page_name:an,within_page:ap},Locator::Comic{page_index:b,page_name:bn,within_page:bp})=(target,reported) {
        a==b && an==bn && ap.is_finite() && bp.is_finite() && (ap-bp).abs()<0.0001
    }else{target==reported}
}
fn contribution(conn:&Connection,hash:&str,seq:u64,device_name:&str)->Result<BookSyncSnapshot> {
    let dev=device(conn)?;
    let raw:Option<String>=db(conn.query_row("SELECT progress_json FROM sync_identity WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?.flatten();
    let progress:Option<SyncProgress>=raw.map(|s|decode(&s)).transpose()?;
    let bookmarks=strings(conn,"SELECT bookmark_json FROM sync_bookmarks WHERE book_hash=?1 AND origin_device=?2 ORDER BY id",&[&hash,&dev])?.into_iter().map(|s|decode(&s)).collect::<Result<Vec<SyncBookmark>>>()?;
    let mut stmt=db(conn.prepare("SELECT bookmark_id,deleted_at FROM sync_deletions WHERE book_hash=?1 AND device_id=?2 ORDER BY bookmark_id"))?;
    let deletions=db(db(stmt.query_map(params![hash,dev],|r|Ok(BookmarkDeletion{id:r.get(0)?,deleted_at:r.get(1)?})))?.collect::<rusqlite::Result<Vec<_>>>())?;
    let generated_at=progress.iter().map(|p|p.updated_at.clone()).chain(bookmarks.iter().map(|b|b.created_at.clone())).chain(deletions.iter().map(|d|d.deleted_at.clone())).max().unwrap_or_else(||"1970-01-01T00:00:00Z".into());
    let result=BookSyncSnapshot{schema_version:2,book_hash:hash.into(),device_id:dev,device_name:device_name.to_owned(),snapshot_sequence:seq,generated_at,progress,bookmarks,deletions};
    result.validate()?;Ok(result)
}

fn dirty(conn:&Connection,hash:&str,bookmark:bool)->Result<()> {
    db(conn.execute("INSERT INTO sync_identity(book_hash,snapshot_sequence) VALUES(?1,1) ON CONFLICT(book_hash) DO UPDATE SET snapshot_sequence=snapshot_sequence+1",[hash]))?;
    let seq:u64=db(conn.query_row("SELECT snapshot_sequence FROM sync_identity WHERE book_hash=?1",[hash],|r|r.get(0)))?;
    if !valid_sequence(seq){return Err("同步序号超出支持范围".into());}
    if let Some(key)=target_key(conn)? {
        let now=millis();let delay=if bookmark {2_000} else {30_000};
        db(conn.execute("INSERT INTO sync_outbox(target_key,book_hash,dirty_sequence,first_dirty_ms,ready_after_ms) VALUES(?1,?2,?3,?4,?5)
          ON CONFLICT(target_key,book_hash) DO UPDATE SET dirty_sequence=excluded.dirty_sequence,ready_after_ms=MIN(sync_outbox.first_dirty_ms+30000,excluded.ready_after_ms)",params![key,hash,seq,now,now+delay]))?;
    }
    Ok(())
}

pub(crate) fn record_progress(conn:&Connection,book:&Book,p:&LocalProgress)->Result<()> {
    let hash=book.content_hash.as_deref().ok_or("Book hash missing")?;
    let mut context=progress_context(conn,hash)?;
    let previous=last_progress_sequence(conn,hash)?;
    if previous>0 {context.insert(device(conn)?,previous);}
    let value=SyncProgress{media_type:book.media_type.clone(),locator:p.locator.clone(),percentage:p.percentage,updated_at:p.updated_at.clone(),sequence:p.sequence,context};
    db(conn.execute("INSERT INTO sync_identity(book_hash,progress_sequence,progress_json) VALUES(?1,?2,?3) ON CONFLICT(book_hash) DO UPDATE SET progress_sequence=excluded.progress_sequence,progress_json=excluded.progress_json",params![hash,p.sequence,encode(&value)?]))?;
    save_view(conn,hash,p)?;
    dirty(conn,hash,false)
}

/// Canonicalize persistent contributions in the same transaction as the reader's
/// lossless EPUB -> comic promotion. Reimport must not project the old CFIs back.
pub(crate) fn promote_contributions(conn:&Connection,book_id:&str,index:&crate::epub_comic::ComicIndex)->Result<()> {
    let hash:String=db(conn.query_row("SELECT content_hash FROM books WHERE id=?1",[book_id],|r|r.get(0)))?;
    let progress:Option<(String,f64,String,u64)>=db(conn.query_row("SELECT locator_json,percentage,updated_at,sequence FROM reading_progress WHERE book_id=?1",[book_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional())?;
    let mut changed=false;
    if let Some((locator,percentage,updated_at,sequence))=progress {
        let p=SyncProgress{media_type:"comic".into(),locator:decode(&locator)?,percentage,updated_at,sequence,context:progress_context(conn,&hash)?};
        db(conn.execute("INSERT INTO sync_identity(book_hash,progress_sequence,progress_json) VALUES(?1,?2,?3) ON CONFLICT(book_hash) DO UPDATE SET progress_json=excluded.progress_json,progress_sequence=MAX(progress_sequence,excluded.progress_sequence)",params![hash,sequence,encode(&p)?]))?;
        save_view(conn,&hash,&LocalProgress{book_id:book_id.into(),locator:p.locator.clone(),percentage:p.percentage,updated_at:p.updated_at.clone(),sequence:p.sequence})?;
        changed=true;
    }
    for json in strings(conn,"SELECT bookmark_json FROM sync_bookmarks WHERE book_hash=?1",&[&hash])? {
        let mut mark:SyncBookmark=decode(&json)?;
        if let Some(locator)=index.convert_locator(&mark.locator) {
            if locator!=mark.locator {mark.locator=locator;db(conn.execute("UPDATE sync_bookmarks SET bookmark_json=?1 WHERE book_hash=?2 AND id=?3",params![encode(&mark)?,hash,mark.id]))?;changed=true;}
        }
    }
    if changed{dirty(conn,&hash,false)?;}
    Ok(())
}

pub(crate) fn toggle_bookmark(conn:&Connection,book:&Book,locator:&Locator,locator_json:&str,excerpt:Option<String>)->Result<()> {
    let hash=book.content_hash.as_deref().ok_or("Book hash missing")?;let dev=device(conn)?;
    let ids=strings(conn,"SELECT id FROM bookmarks WHERE book_id=?1 AND locator_json=?2",&[&book.id,&locator_json])?;
    if ids.is_empty() {
        let b=SyncBookmark{id:uuid::Uuid::new_v4().to_string(),locator:locator.clone(),excerpt,note:None,color:None,created_at:now()};
        db(conn.execute("INSERT INTO sync_bookmarks VALUES(?1,?2,?3,?4)",params![hash,b.id,dev,encode(&b)?]))?;
    } else {
        for mark_id in ids {db(conn.execute("INSERT OR IGNORE INTO sync_deletions VALUES(?1,?2,?3,?4)",params![hash,mark_id,dev,now()]))?;}
    }
    project_bookmarks(conn,hash,&book.id)?;
    dirty(conn,hash,true)
}

fn project_bookmarks(conn:&Connection,hash:&str,book_id:&str)->Result<()> {
    db(conn.execute("DELETE FROM bookmarks WHERE book_id=?1",[book_id]))?;
    let raw=strings(conn,"SELECT b.bookmark_json FROM sync_bookmarks b WHERE b.book_hash=?1 AND NOT EXISTS(SELECT 1 FROM sync_deletions d WHERE d.book_hash=b.book_hash AND d.bookmark_id=b.id)",&[&hash])?;
    for json in raw {let b:SyncBookmark=decode(&json)?;
        db(conn.execute("INSERT INTO bookmarks(id,book_id,locator_json,excerpt,note,color,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![b.id,book_id,encode(&b.locator)?,b.excerpt,b.note,b.color,b.created_at]))?;
    }
    Ok(())
}

pub(crate) fn restore_book(conn:&Connection,hash:&str,book_id:&str)->Result<()> {
    let json:Option<String>=db(conn.query_row("SELECT progress_json FROM sync_identity WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?.flatten();
    if let Some(json)=json {let p:SyncProgress=decode(&json)?;
        db(conn.execute("INSERT OR IGNORE INTO reading_progress VALUES(?1,?2,?3,?4,?5)",params![book_id,encode(&p.locator)?,p.percentage,p.updated_at,p.sequence]))?;
        db(conn.execute("UPDATE books SET last_read_at=COALESCE(last_read_at,?1) WHERE id=?2",params![p.updated_at,book_id]))?;
    }
    let view_exists:bool=db(conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_view')",[],|r|r.get(0)))?;
    if view_exists {
        let view:Option<String>=db(conn.query_row("SELECT progress_json FROM sync_view WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?;
        if let Some(json)=view {let p:LocalProgress=decode(&json)?;
            db(conn.execute("INSERT INTO reading_progress VALUES(?1,?2,?3,?4,?5) ON CONFLICT(book_id) DO UPDATE SET locator_json=excluded.locator_json,percentage=excluded.percentage,updated_at=excluded.updated_at,sequence=excluded.sequence",params![book_id,encode(&p.locator)?,p.percentage,p.updated_at,p.sequence]))?;
            db(conn.execute("UPDATE books SET last_read_at=?1 WHERE id=?2",params![p.updated_at,book_id]))?;
        }
    }
    // Do not recreate a projection when no persistent bookmark contribution exists.
    let count:i64=db(conn.query_row("SELECT COUNT(*) FROM sync_bookmarks WHERE book_hash=?1",[hash],|r|r.get(0)))?;
    if count>0 {project_bookmarks(conn,hash,book_id)?;}
    Ok(())
}

#[derive(Clone)]
pub(crate) struct TargetBinding {pub key:String,pub target:SyncTarget}
impl Store {
    pub(crate) fn make_record_due(&self,book_id:&str)->Result<()> {
        db(self.connection()?.execute("UPDATE sync_outbox SET ready_after_ms=0 WHERE book_hash=(SELECT content_hash FROM books WHERE id=?1)",[book_id]))?;Ok(())
    }
    pub fn device_id(&self)->Result<String>{device(&self.connection()?)}
    pub(crate) fn sync_binding(&self)->Result<Option<TargetBinding>> {
        db(self.connection()?.query_row("SELECT target_key,source_id,root_path FROM sync_config WHERE id=1",[],|r|Ok(TargetBinding{key:r.get(0)?,target:SyncTarget{source_id:r.get(1)?,root_path:r.get(2)?}})).optional())
    }
    pub fn sync_status(&self)->Result<SyncStatus> {
        let conn=self.connection()?;
        let binding=self.sync_binding()?;
        let Some(binding)=binding else {return Ok(SyncStatus{target:None,state:"disabled".into(),pending_count:0,last_success_at:None,error:None});};
        let (last_success_at,mut error): (Option<String>,Option<String>)=db(conn.query_row("SELECT last_success_at,error FROM sync_config WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?))))?;
        if error.is_none(){error=db(conn.query_row("SELECT error FROM sync_pull_retry WHERE target_key=?1 LIMIT 1",[&binding.key],|r|r.get(0)).optional())?;}
        if error.is_none(){error=db(conn.query_row("SELECT error FROM sync_outbox WHERE target_key=?1 AND error IS NOT NULL LIMIT 1",[&binding.key],|r|r.get(0)).optional())?;}
        let pending_count:u64=db(conn.query_row("SELECT COUNT(*) FROM sync_outbox WHERE target_key=?1",[&binding.key],|r|r.get(0)))?;
        let state=if error.is_some(){"error"}else if pending_count>0 || last_success_at.is_none(){"pending"}else{"synced"};
        Ok(SyncStatus{target:Some(binding.target),state:state.into(),pending_count,last_success_at,error})
    }
    pub(crate) fn bind_sync(&self,target:Option<SyncTarget>)->Result<()> {
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        let mut conn=self.connection()?;let tx=db(conn.transaction_with_behavior(TransactionBehavior::Immediate))?;
        if let Some(target)=target {
            let source=self.dav_source(&target.source_id)?;
            let key=crate::files::hash_bytes(format!("{}\n{}\n{}\n{}",source.id,source.endpoint_url,source.username,target.root_path).as_bytes());
            if target_key(&tx)?.as_deref()==Some(&key) {return Ok(());}
            db(tx.execute("INSERT INTO sync_config(id,target_key,source_id,root_path) VALUES(1,?1,?2,?3) ON CONFLICT(id) DO UPDATE SET target_key=excluded.target_key,source_id=excluded.source_id,root_path=excluded.root_path,last_success_at=NULL,error=NULL",params![key,target.source_id,target.root_path]))?;
            let hashes=strings(&tx,"SELECT DISTINCT book_hash FROM sync_identity UNION SELECT DISTINCT book_hash FROM sync_bookmarks",&[])?;
            for hash in hashes {dirty(&tx,&hash,true)?;}
        } else {db(tx.execute("DELETE FROM sync_config WHERE id=1",[]))?;}
        db(tx.commit())
    }
    pub(crate) fn sync_known_hashes(&self)->Result<Vec<String>> {
        strings(&self.connection()?,"SELECT content_hash FROM books ORDER BY last_read_at DESC,added_at DESC",&[])
    }
    pub(crate) fn sync_due_hashes(&self,key:&str,force:bool)->Result<Vec<String>> {
        let conn=self.connection()?;let time=if force {i64::MAX}else{millis()};
        strings(&conn,"SELECT book_hash FROM sync_outbox WHERE target_key=?1 AND ready_after_ms<=?2 AND next_attempt_ms<=?2 ORDER BY first_dirty_ms",&[&key,&time])
    }
    pub(crate) fn sync_allowed(&self,key:&str,hash:Option<&str>,force:bool)->Result<bool> {
        if force{return Ok(true);}
        let conn=self.connection()?;
        let blocked:i64=db(conn.query_row("SELECT retry_after_ms FROM sync_config WHERE id=1 AND target_key=?1",[key],|r|r.get(0)).optional())?.unwrap_or(0);
        if millis()<blocked{return Ok(false);}
        if let Some(hash)=hash {
            let blocked:i64=db(conn.query_row("SELECT next_attempt_ms FROM sync_pull_retry WHERE target_key=?1 AND book_hash=?2",params![key,hash],|r|r.get(0)).optional())?.unwrap_or(0);
            if millis()<blocked{return Ok(false);}
        }
        Ok(true)
    }
    pub(crate) fn reset_sync_retry(&self,key:&str)->Result<()> {
        let conn=self.connection()?;
        db(conn.execute("UPDATE sync_config SET retry_after_ms=0,error=NULL WHERE id=1 AND target_key=?1",[key]))?;
        db(conn.execute("DELETE FROM sync_pull_retry WHERE target_key=?1",[key]))?;
        db(conn.execute("UPDATE sync_outbox SET next_attempt_ms=0,failures=0 WHERE target_key=?1",[key]))?;
        Ok(())
    }
    pub(crate) fn sync_pull_succeeded(&self,key:&str,hash:&str)->Result<()> {
        db(self.connection()?.execute("DELETE FROM sync_pull_retry WHERE target_key=?1 AND book_hash=?2",params![key,hash]))?;Ok(())
    }
    pub(crate) fn freeze_snapshot(&self,key:&str,hash:&str)->Result<Option<(u64,String)>> {
        self.freeze_snapshot_version(key,hash,1)
    }
    pub(crate) fn freeze_snapshot_v2(&self,key:&str,hash:&str)->Result<Option<(u64,String)>> {
        self.freeze_snapshot_version(key,hash,2)
    }
    fn freeze_snapshot_version(&self,key:&str,hash:&str,version:u8)->Result<Option<(u64,String)>> {
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        let mut conn=self.connection()?;let tx=db(conn.transaction_with_behavior(TransactionBehavior::Immediate))?;
        if target_key(&tx)?.as_deref()!=Some(key){return Ok(None);}
        let item:Option<(u64,Option<u64>,Option<String>)>=db(tx.query_row("SELECT dirty_sequence,frozen_sequence,frozen_json FROM sync_outbox WHERE target_key=?1 AND book_hash=?2",params![key,hash],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional())?;
        let Some((seq,old_seq,old_json))=item else{return Ok(None);};
        if let (Some(seq),Some(json))=(old_seq,old_json){return Ok(Some((seq,json)));}
        let mut snapshot=contribution(&tx,hash,seq,&self.device_name()?)?;snapshot.schema_version=version;
        if version==1 {if let Some(p)=snapshot.progress.as_mut(){p.context.clear();}}
        snapshot.validate()?;let json=encode(&snapshot)?;
        db(tx.execute("UPDATE sync_outbox SET frozen_sequence=?1,frozen_json=?2 WHERE target_key=?3 AND book_hash=?4",params![seq,json,key,hash]))?;
        db(tx.commit())?;Ok(Some((seq,json)))
    }
    pub fn export_sync_contribution(&self,hash:&str)->Result<Option<BookSyncSnapshot>> {
        let conn=self.connection()?;
        let seq:u64=db(conn.query_row("SELECT snapshot_sequence FROM sync_identity WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?.unwrap_or(0);
        if seq==0{return Ok(None);}
        contribution(&conn,hash,seq,&self.device_name()?).map(Some)
    }
    pub fn reading_summary(&self,hash:&str,book_id:&str)->Result<Option<LocalProgress>> {
        let conn=self.connection()?;let own:Option<String>=db(conn.query_row("SELECT progress_json FROM sync_identity WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?.flatten();
        let mut fallback=own.map(|s|decode::<SyncProgress>(&s)).transpose()?;
        let view_exists:bool=db(conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_view')",[],|r|r.get(0)))?;
        if view_exists {
            let raw:Option<String>=db(conn.query_row("SELECT progress_json FROM sync_view WHERE book_hash=?1",[hash],|r|r.get(0)).optional())?;
            if let Some(raw)=raw {let p:LocalProgress=decode(&raw)?;fallback=Some(SyncProgress{media_type:if matches!(p.locator,Locator::Comic{..}){"comic".into()}else{"ebook".into()},locator:p.locator,percentage:p.percentage,updated_at:p.updated_at,sequence:p.sequence,context:progress_context(&conn,hash)?});}
        }
        let selected=if let Some(key)=target_key(&conn)? {
            let latest=active_frontier(&conn,&key,hash,&self.device_name()?)?;
            let compatible=latest.first().is_some_and(|v|latest.iter().all(|other|other.progress.locator==v.progress.locator));
            if compatible {
                if let Some(v)=latest.first() {
                    let ignored:u64=db(conn.query_row("SELECT progress_sequence FROM sync_decisions WHERE target_key=?1 AND book_hash=?2 AND device_id=?3",params![key,hash,v.device_id],|r|r.get(0)).optional())?.unwrap_or(0);
                    if v.device_id==device(&conn)? || v.progress.sequence>ignored {Some(v.progress.clone())}else{fallback}
                }else{fallback}
            }else{fallback}
        }else{fallback};
        Ok(selected.map(|p|LocalProgress{book_id:book_id.into(),locator:p.locator,percentage:p.percentage,updated_at:p.updated_at,sequence:p.sequence}))
    }
    pub(crate) fn acknowledge_snapshot(&self,key:&str,hash:&str,seq:u64)->Result<()> {
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        let conn=self.connection()?;
        db(conn.execute("DELETE FROM sync_outbox WHERE target_key=?1 AND book_hash=?2 AND frozen_sequence=?3 AND dirty_sequence=?3",params![key,hash,seq]))?;
        db(conn.execute("UPDATE sync_outbox SET frozen_sequence=NULL,frozen_json=NULL,failures=0,next_attempt_ms=0,error=NULL,first_dirty_ms=?4,ready_after_ms=?4 WHERE target_key=?1 AND book_hash=?2 AND frozen_sequence=?3",params![key,hash,seq,millis()]))?;
        Ok(())
    }
    pub(crate) fn sync_failed(&self,key:&str,hash:&str,error:&str)->Result<()> {
        self.record_sync_failure(key,hash,error,false)
    }
    pub(crate) fn sync_upload_failed(&self,key:&str,hash:&str,error:&str)->Result<()> {
        self.record_sync_failure(key,hash,error,true)
    }
    fn record_sync_failure(&self,key:&str,hash:&str,error:&str,upload:bool)->Result<()> {
        let conn=self.connection()?;
        let query=if upload {"SELECT failures FROM sync_outbox WHERE target_key=?1 AND book_hash=?2"}else{"SELECT failures FROM sync_pull_retry WHERE target_key=?1 AND book_hash=?2"};
        let failures:u32=db(conn.query_row(query,params![key,hash],|r|r.get(0)).optional())?.unwrap_or(0);
        let delay=if error.contains("HTTP 401") || error.contains("HTTP 403"){86_400_000}else{match failures {0=>5_000,1=>15_000,2=>60_000,_=>300_000}};
        let retry_after=crate::webdav::retry_after_seconds(error).map(|s|(s.min(i64::MAX as u64) as i64).saturating_mul(1_000)).unwrap_or(0);
        let next=millis().saturating_add(delay.max(retry_after)).saturating_add((uuid::Uuid::new_v4().as_u128()%1000) as i64);
        if upload {db(conn.execute("UPDATE sync_outbox SET failures=failures+1,next_attempt_ms=?1,error=?2 WHERE target_key=?3 AND book_hash=?4",params![next,error,key,hash]))?;}
        else {db(conn.execute("INSERT INTO sync_pull_retry VALUES(?1,?2,1,?3,?4) ON CONFLICT(target_key,book_hash) DO UPDATE SET failures=failures+1,next_attempt_ms=excluded.next_attempt_ms,error=excluded.error",params![key,hash,next,error]))?;}
        if matches!(crate::webdav::http_status(error),Some(401|403|429)) {
            db(conn.execute("UPDATE sync_config SET retry_after_ms=MAX(retry_after_ms,?1) WHERE id=1 AND target_key=?2",params![next,key]))?;
        }
        self.set_sync_result(key,Some(error))
    }
    pub(crate) fn set_sync_result(&self,key:&str,error:Option<&str>)->Result<()> {
        let conn=self.connection()?;
        if let Some(error)=error {db(conn.execute("UPDATE sync_config SET error=?1 WHERE id=1 AND target_key=?2",params![error,key]))?;}
        else {
            db(conn.execute("UPDATE sync_config SET error=NULL,last_success_at=?1,retry_after_ms=0 WHERE id=1 AND target_key=?2",params![now(),key]))?;
            db(conn.execute("DELETE FROM sync_pull_retry WHERE target_key=?1 AND book_hash='__root__'",[key]))?;
        }
        Ok(())
    }
    pub fn merge_sync_snapshot(&self,key:&str,snapshot:&BookSyncSnapshot)->Result<bool> {
        snapshot.validate()?;
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        let mut conn=self.connection()?;let tx=db(conn.transaction_with_behavior(TransactionBehavior::Immediate))?;
        if target_key(&tx)?.as_deref()!=Some(key){return Ok(false);}
        if device(&tx)?==snapshot.device_id {return Ok(false);}
        let previous:u64=db(tx.query_row("SELECT snapshot_sequence FROM sync_remote WHERE target_key=?1 AND book_hash=?2 AND device_id=?3",params![key,snapshot.book_hash,snapshot.device_id],|r|r.get(0)).optional())?.unwrap_or(0);
        if snapshot.snapshot_sequence<=previous {return Ok(false);}
        for b in &snapshot.bookmarks {
            db(tx.execute("INSERT OR IGNORE INTO sync_bookmarks VALUES(?1,?2,?3,?4)",params![snapshot.book_hash,b.id,snapshot.device_id,encode(b)?]))?;
        }
        for d in &snapshot.deletions {
            db(tx.execute("INSERT OR IGNORE INTO sync_deletions VALUES(?1,?2,?3,?4)",params![snapshot.book_hash,d.id,snapshot.device_id,d.deleted_at]))?;
        }
        db(tx.execute("INSERT INTO sync_remote VALUES(?1,?2,?3,?4,?5) ON CONFLICT(target_key,book_hash,device_id) DO UPDATE SET snapshot_sequence=excluded.snapshot_sequence,payload_json=excluded.payload_json",params![key,snapshot.book_hash,snapshot.device_id,snapshot.snapshot_sequence,encode(snapshot)?]))?;
        let book_id:Option<String>=db(tx.query_row("SELECT id FROM books WHERE content_hash=?1",[&snapshot.book_hash],|r|r.get(0)).optional())?;
        if let Some(book_id)=book_id {project_bookmarks(&tx,&snapshot.book_hash,&book_id)?;}
        db(tx.commit())?;Ok(true)
    }
    pub fn sync_candidates(&self,book_id:&str)->Result<Vec<SyncCandidate>> {
        let book=self.get(book_id)?.book;let hash=book.content_hash.as_deref().ok_or("Book hash missing")?;
        let conn=self.connection()?;let Some(key)=target_key(&conn)? else{return Ok(vec![]);};
        let latest=active_frontier(&conn,&key,hash,&self.device_name()?)?;
        let unambiguous=latest.first().is_some_and(|v|latest.iter().all(|other|other.progress.locator==v.progress.locator));
        let me=device(&conn)?;
        let mut result=vec![];
        for version in latest {if version.device_id==me{continue;}let p=version.progress;
            let ignored:u64=db(conn.query_row("SELECT progress_sequence FROM sync_decisions WHERE target_key=?1 AND book_hash=?2 AND device_id=?3",params![key,hash,version.device_id],|r|r.get(0)).optional())?.unwrap_or(0);
            if p.sequence<=ignored || p.media_type!=book.media_type || book.progress.as_ref().is_some_and(|local|local.locator==p.locator) {continue;}
            let matches_format=match &p.locator {Locator::Epub{..}=>book.format=="epub" && book.media_type=="ebook",Locator::Pdf{..}=>book.format=="pdf",Locator::Txt{..}=>book.format=="txt",Locator::Comic{..}=>book.media_type=="comic"};
            if !matches_format {continue;}
            result.push(SyncCandidate{device_id:version.device_id,device_name:version.device_name,sequence:p.sequence,locator:p.locator,percentage:p.percentage,updated_at:p.updated_at,auto_resume:unambiguous});
        }
        Ok(result)
    }
    pub fn complete_sync_candidate(&self,book_id:&str,device_id:&str,sequence:u64,locator:Locator,percentage:f64,observed:BTreeMap<String,u64>,automatic:bool)->Result<LocalProgress> {
        if !percentage.is_finite() || !(0.0..=1.0).contains(&percentage){return Err("阅读百分比无效".into());}
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        let stored=self.get(book_id)?;
        let candidate=self.sync_candidates(book_id)?.into_iter().find(|c|c.device_id==device_id && c.sequence==sequence).ok_or("远端阅读位置已变化，请重新读取")?;
        if !location_reached(&candidate.locator,&locator){return Err("阅读器尚未达到远端目标位置".into());}
        self.validate_locator(&stored,&locator)?;
        let locator=candidate.locator;
        let hash=stored.book.content_hash.as_deref().ok_or("Book hash missing")?;
        let mut conn=self.connection()?;let tx=db(conn.transaction_with_behavior(TransactionBehavior::Immediate))?;
        let key=target_key(&tx)?.ok_or("尚未配置同步目录")?;
        let all=progress_versions(&tx,&key,hash,&self.device_name()?)?;
        let selected=all.iter().find(|v|v.device_id==device_id && v.progress.sequence==sequence).ok_or("远端阅读位置已变化")?;
        let mut context=progress_context(&tx,hash)?;
        for(id,seq) in selected.progress.context.iter().chain(std::iter::once((&selected.device_id,&selected.progress.sequence))){context.entry(id.clone()).and_modify(|old|*old=(*old).max(*seq)).or_insert(*seq);}
        let mut acknowledged=observed;acknowledged.insert(device_id.into(),sequence);
        for(id,seq) in &acknowledged {
            if all.iter().any(|v|v.device_id==*id && v.progress.sequence>=*seq) && valid_sequence(*seq){
                context.entry(id.clone()).and_modify(|old|*old=(*old).max(*seq)).or_insert(*seq);
                db(tx.execute("INSERT INTO sync_decisions VALUES(?1,?2,?3,?4) ON CONFLICT(target_key,book_hash,device_id) DO UPDATE SET progress_sequence=MAX(progress_sequence,excluded.progress_sequence)",params![key,hash,id,seq]))?;
            }
        }
        db(tx.execute("INSERT INTO sync_context VALUES(?1,?2) ON CONFLICT(book_hash) DO UPDATE SET context_json=excluded.context_json",params![hash,encode(&context)?]))?;
        let sequence=last_progress_sequence(&tx,hash)?.saturating_add(1);
        if !valid_sequence(sequence){return Err("阅读序号超出支持范围".into());}
        let progress=LocalProgress{book_id:book_id.into(),locator,percentage,updated_at:now(),sequence};
        db(tx.execute("INSERT INTO reading_progress VALUES(?1,?2,?3,?4,?5) ON CONFLICT(book_id) DO UPDATE SET locator_json=excluded.locator_json,percentage=excluded.percentage,updated_at=excluded.updated_at,sequence=excluded.sequence",params![book_id,encode(&progress.locator)?,percentage,progress.updated_at,sequence]))?;
        db(tx.execute("UPDATE books SET last_read_at=?1 WHERE id=?2",params![progress.updated_at,book_id]))?;
        save_view(&tx,hash,&progress)?;
        if !automatic {record_progress(&tx,&stored.book,&progress)?;}
        db(tx.commit())?;Ok(progress)
    }
    pub fn preview_sync_candidate(&self,book_id:&str,device_id:&str,sequence:u64)->Result<LocalProgress> {
        let candidate=self.sync_candidates(book_id)?.into_iter().find(|c|c.device_id==device_id && c.sequence==sequence).ok_or("远端阅读位置已变化，请重新读取")?;
        self.validate_locator(&self.get(book_id)?,&candidate.locator)?;
        Ok(LocalProgress{book_id:book_id.into(),locator:candidate.locator,percentage:candidate.percentage,updated_at:candidate.updated_at,sequence:candidate.sequence})
    }
    pub fn decide_sync_candidate(&self,book_id:&str,device_id:&str,sequence:u64)->Result<()> {
        let book=self.get(book_id)?.book;let hash=book.content_hash.as_deref().ok_or("Book hash missing")?;
        let _gate=self.write_gate.lock().map_err(|e|e.to_string())?;
        let conn=self.connection()?;let key=target_key(&conn)?.ok_or("尚未配置同步目录")?;
        let json:String=db(conn.query_row("SELECT payload_json FROM sync_remote WHERE target_key=?1 AND book_hash=?2 AND device_id=?3",params![key,hash,device_id],|r|r.get(0)))?;
        let s:BookSyncSnapshot=decode(&json)?;
        if !s.progress.as_ref().is_some_and(|p|p.sequence==sequence){return Err("远端阅读位置已变化，请重新读取".into());}
        db(conn.execute("INSERT INTO sync_decisions VALUES(?1,?2,?3,?4) ON CONFLICT(target_key,book_hash,device_id) DO UPDATE SET progress_sequence=MAX(progress_sequence,excluded.progress_sequence)",params![key,hash,device_id,sequence]))?;
        Ok(())
    }
}


