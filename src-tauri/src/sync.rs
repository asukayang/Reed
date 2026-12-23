use crate::{credentials::SecretStore, events::EventSink, files::Result, store::Store, sync_model::*, sync_store::TargetBinding, webdav::DavClient};
use std::sync::{Arc, Mutex, atomic::{AtomicBool,Ordering}};
#[cfg(not(feature = "mobile-core"))]
use crate::credentials::KeyringSecrets;

#[derive(Default)]
struct Schedule {binding:String,next_pull:i64,cursor:usize,legacy_checked:std::collections::HashSet<String>}
pub struct SyncService {
    store:Arc<Store>, gate:Mutex<()>, running:AtomicBool, schedule:Mutex<Schedule>, sink:Mutex<Option<Arc<dyn EventSink>>>,
    secrets:Arc<dyn SecretStore>, foreground:Arc<AtomicBool>,
    clients:Mutex<std::collections::HashMap<String,Arc<DavClient>>>,
}
impl SyncService {
    #[cfg(not(feature = "mobile-core"))]
    pub fn new(store:Arc<Store>)->Self {Self::with_secrets(store,Arc::new(KeyringSecrets))}

    /// Test/mobile hook: injects a credential store instead of the OS keyring.
    pub fn with_secrets(store:Arc<Store>,secrets:Arc<dyn SecretStore>)->Self {
        Self{store,gate:Mutex::new(()),running:AtomicBool::new(false),schedule:Mutex::new(Schedule::default()),sink:Mutex::new(None),secrets,foreground:Arc::new(AtomicBool::new(true)),clients:Mutex::new(std::collections::HashMap::new())}
    }
    /// Mobile lifecycle hint: `false` parks the background tick (the persistent outbox and retry
    /// state stay in SQLite), `true` lets the next tick run. Desktop never calls this.
    pub fn set_foreground(&self, foreground:bool) { self.foreground.store(foreground,Ordering::Release); }
    fn client(&self,binding:&TargetBinding)->Result<Arc<DavClient>> {
        self.enabled_source(&binding.target.source_id)?;
        let mut clients=self.clients.lock().map_err(|e|e.to_string())?;
        if let Some(client)=clients.get(&binding.key){return Ok(client.clone());}
        let client=Arc::new(DavClient::with_secrets(&self.store.dav_source(&binding.target.source_id)?,self.secrets.as_ref())?);clients.insert(binding.key.clone(),client.clone());Ok(client)
    }
    pub fn start(self:&Arc<Self>,sink:Arc<dyn EventSink>) {
        if let Ok(mut handle)=self.sink.lock(){*handle=Some(sink);}
        let weak=Arc::downgrade(self);
        std::thread::spawn(move ||loop {
            let Some(service)=weak.upgrade() else {break;};
            if service.foreground.load(Ordering::Acquire) { let _=service.cycle(false); }
            drop(service);
            std::thread::sleep(std::time::Duration::from_secs(3));
        });
    }
    fn emit(&self) {
        if let Ok(slot)=self.sink.lock(){if let Some(sink)=slot.as_ref(){sink.emit("reader:sync-changed");sink.emit("reader:bookmarks-changed");}}
    }
    pub fn status(&self)->Result<SyncStatus> {
        let mut status=self.store.sync_status()?;
        if self.running.load(Ordering::Acquire) && status.target.is_some(){status.state="syncing".into();}
        Ok(status)
    }
    pub fn set_target(&self,target:Option<SyncTarget>)->Result<SyncStatus> {
        let _gate=self.gate.lock().map_err(|e|e.to_string())?;
        let target=target.map(|mut t| {
            let parts=t.root_path.split('/').filter(|p|!p.is_empty()).collect::<Vec<_>>();
            if parts.iter().any(|p|*p=="." || *p==".." || p.contains('\\') || p.contains('\0')) {return Err("同步目录格式无效".to_owned());}
            t.root_path=if parts.is_empty(){"/".into()}else{format!("/{}",parts.join("/"))};Ok(t)
        }).transpose()?;
        if let Some(t)=&target {
            self.enabled_source(&t.source_id)?;
            let source=self.store.dav_source(&t.source_id)?;
            let client=DavClient::with_secrets(&source,self.secrets.as_ref())?;
            let directory=format!("{}/.pure-reader/sync/v1/books",t.root_path.trim_end_matches('/'));
            client.ensure_dir(&directory)?;
            client.test_write(&directory)?;
        }
        self.store.bind_sync(target)?;
        self.clients.lock().map_err(|e|e.to_string())?.clear();
        if let Some(binding)=self.store.sync_binding()? {self.store.reset_sync_retry(&binding.key)?;}
        *self.schedule.lock().map_err(|e|e.to_string())?=Schedule::default();
        self.emit();self.status()
    }
    fn enabled_source(&self,id:&str)->Result<()> {
        let conn=self.store.connection()?;
        let enabled:bool=conn.query_row("SELECT enabled FROM sources WHERE id=?1",[id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if enabled{Ok(())}else{Err("同步书源已停用".into())}
    }
    pub fn sync_now(&self)->Result<SyncStatus> {self.cycle(true)?;self.status()}
    /// Mobile: ask the background loop to run a pass soon and return the current status at once.
    /// No network I/O on the calling thread (the loop, not this call, does the pull/upload).
    pub fn wake(&self)->Result<SyncStatus> {
        if let Ok(mut schedule)=self.schedule.lock(){schedule.next_pull=0;}
        self.status()
    }
    pub fn source_changed(&self,source_id:&str)->Result<()> {
        let _gate=self.gate.lock().map_err(|e|e.to_string())?;
        self.clients.lock().map_err(|e|e.to_string())?.clear();
        if let Some(binding)=self.store.sync_binding()? {
            if binding.target.source_id==source_id {
                self.store.bind_sync(Some(binding.target))?;
                if let Some(updated)=self.store.sync_binding()?{self.store.reset_sync_retry(&updated.key)?;}
                *self.schedule.lock().map_err(|e|e.to_string())?=Schedule::default();
                self.emit();
            }
        }
        Ok(())
    }
    /// Refresh only the opening book. Cached candidate queries remain network-free so
    /// a sync-changed event cannot recursively trigger another network cycle.
    pub fn refresh_book(&self,book_id:&str)->Result<Vec<SyncCandidate>> {
        let hash=self.store.get(book_id)?.book.content_hash.ok_or("Book hash missing")?;
        let _gate=match self.gate.try_lock(){
            Ok(g)=>g,
            Err(std::sync::TryLockError::WouldBlock)=>{
                self.schedule.lock().map_err(|e|e.to_string())?.next_pull=0;
                return self.store.sync_candidates(book_id);
            },
            Err(e)=>return Err(e.to_string()),
        };
        if let Some(binding)=self.store.sync_binding()? {
            if !self.store.sync_allowed(&binding.key,Some(&hash),false)?{return self.store.sync_candidates(book_id);}
            let result:Result<()>=(||{
                self.enabled_source(&binding.target.source_id)?;
                let client=self.client(&binding)?;
                let warnings=self.pull_book(&client,&binding,&hash)?;
                self.store.sync_pull_succeeded(&binding.key,&hash)?;
                if !warnings.is_empty(){self.store.set_sync_result(&binding.key,Some(&warnings.join("；")))?;}
                else if self.store.sync_status()?.pending_count==0 {self.store.set_sync_result(&binding.key,None)?;}
                Ok(())
            })();
            if let Err(error)=result {self.store.sync_failed(&binding.key,&hash,&error)?;}
            self.emit();
        }
        self.store.sync_candidates(book_id)
    }
    fn cycle(&self,force:bool)->Result<()> {
        let _gate=if force {self.gate.lock().map_err(|e|e.to_string())?}
            else {match self.gate.try_lock(){Ok(g)=>g,Err(std::sync::TryLockError::WouldBlock)=>return Ok(()),Err(e)=>return Err(e.to_string())}};
        let Some(binding)=self.store.sync_binding()? else{return Ok(());};
        let result=self.perform(&binding,force);
        self.running.store(false,Ordering::Release);
        if let Err(error)=&result {self.store.set_sync_result(&binding.key,Some(error))?;}
        self.emit();result
    }
    fn perform(&self,binding:&TargetBinding,force:bool)->Result<()> {
        if !self.store.sync_allowed(&binding.key,None,force)?{return Ok(());}
        let mut hashes=self.store.sync_due_hashes(&binding.key,force)?;
        let full_library=self.store.library_enabled()?;
        {
            let mut schedule=self.schedule.lock().map_err(|e|e.to_string())?;
            if schedule.binding!=binding.key {*schedule=Schedule{binding:binding.key.clone(),..Schedule::default()};}
            if force || millis()>=schedule.next_pull {
                let known=if full_library{vec![]}else{self.store.sync_known_hashes()?};
                if force && !full_library {hashes.extend(known);}else {
                    if let Some(book_id)=self.store.active_book.lock().map_err(|e|e.to_string())?.clone() {
                        if let Ok(book)=self.store.get(&book_id){if let Some(hash)=book.book.content_hash{hashes.push(hash);}}
                    }
                    let start=schedule.cursor.min(known.len());let end=(start+3).min(known.len());
                    hashes.extend(known[start..end].iter().cloned());
                    if end>=known.len(){schedule.cursor=0;schedule.next_pull=millis()+60_000;}else{schedule.cursor=end;schedule.next_pull=millis()+5_000;}
                }
            }
        }
        let mut seen=std::collections::HashSet::new();hashes.retain(|hash|seen.insert(hash.clone()));
        if hashes.is_empty(){
            if self.store.sync_status()?.last_success_at.is_none() {
                if !self.store.sync_allowed(&binding.key,Some("__root__"),force)?{return Ok(());}
                self.enabled_source(&binding.target.source_id)?;
                let client=self.client(binding)?;
                if let Err(error)=client.test_read(&binding.target.root_path){self.store.sync_failed(&binding.key,"__root__",&error)?;return Err(error);}
                self.store.set_sync_result(&binding.key,None)?;
            }
            return Ok(());
        }
        self.running.store(true,Ordering::Release);
        self.enabled_source(&binding.target.source_id)?;
        let client=self.client(binding)?;
        let mut errors=vec![];
        for hash in hashes {
            if self.store.sync_binding()?.as_ref().map(|b|&b.key)!=Some(&binding.key){break;}
            if !self.store.sync_allowed(&binding.key,Some(&hash),force)?{continue;}
            match self.pull_book(&client,binding,&hash) {
                Ok(warnings)=>{self.store.sync_pull_succeeded(&binding.key,&hash)?;errors.extend(warnings);},
                Err(error)=>{
                    let stop=matches!(crate::webdav::http_status(&error),Some(401|403|429));
                    self.store.sync_failed(&binding.key,&hash,&error)?;errors.push(error);if stop{break;}continue;
                },
            }
            // Pull-only visits must not bypass the debounce/retry deadline.
            if !self.store.sync_due_hashes(&binding.key,force)?.contains(&hash){continue;}
            let snapshot=if full_library{self.store.freeze_snapshot_v2(&binding.key,&hash)?}else{self.store.freeze_snapshot(&binding.key,&hash)?};
            if let Some((sequence,json))=snapshot {
                let dev=self.store.device_id()?;
                let directory=format!("{}/{dev}",book_directory(binding,&hash));
                let path=format!("{directory}/{sequence}.json");
                let upload:Result<()>=if full_library {crate::sync_v2::upload(&self.store,&client,binding,&hash,sequence,&json)}else{(||{client.ensure_dir(&directory)?;client.put_bytes(&path,json.as_bytes())?;Ok(())})()};
                match upload {
                    Ok(())=>{if !full_library{self.store.acknowledge_snapshot(&binding.key,&hash,sequence)?;}},
                    Err(error)=>{
                        let stop=matches!(crate::webdav::http_status(&error),Some(401|403|429));
                        self.store.sync_upload_failed(&binding.key,&hash,&error)?;errors.push(error);if stop{break;}
                    },
                }
            }
        }
        if errors.is_empty(){self.store.set_sync_result(&binding.key,None)?;Ok(())}
        else {Err(errors.into_iter().take(3).collect::<Vec<_>>().join("；"))}
    }
    fn pull_book(&self,client:&DavClient,binding:&TargetBinding,hash:&str)->Result<Vec<String>> {
        if !self.store.library_enabled()? {return self.pull_book_legacy(client,binding,hash);}
        let mut warnings=crate::sync_v2::pull(&self.store,client,binding,hash)?;
        let legacy_key=format!("{}:{hash}",binding.key);
        if !self.schedule.lock().map_err(|e|e.to_string())?.legacy_checked.contains(&legacy_key) {
            warnings.extend(self.pull_book_legacy(client,binding,hash)?);
            self.schedule.lock().map_err(|e|e.to_string())?.legacy_checked.insert(legacy_key);
        }
        Ok(warnings)
    }
    fn pull_book_legacy(&self,client:&DavClient,binding:&TargetBinding,hash:&str)->Result<Vec<String>> {
        let directory=book_directory(binding,hash);
        let entries=match client.list(&directory){Ok(v)=>v,Err(e) if e.contains("HTTP 404")=>return Ok(vec![]),Err(e)=>return Err(e)};
        let me=self.store.device_id()?;let mut errors=vec![];
        for entry in entries {
            if !entry.is_directory || entry.name==me || uuid::Uuid::parse_str(&entry.name).is_err(){continue;}
            let files=match client.list(&entry.path) {
                Ok(files)=>files,
                Err(e) if crate::webdav::http_status(&e)==Some(404)=>continue,
                Err(e) if matches!(crate::webdav::http_status(&e),Some(401|403|429))=>return Err(e),
                Err(e)=>{errors.push(e);continue;},
            };
            let mut versions=files.into_iter().filter(|f|!f.is_directory).filter_map(|f|f.name.strip_suffix(".json").and_then(|s|s.parse::<u64>().ok()).filter(|v|valid_sequence(*v)).map(|seq|(seq,f.path))).collect::<Vec<_>>();
            versions.sort_by(|a,b|b.0.cmp(&a.0));
            // Try previous valid versions if a concurrent PUT is not fully readable yet.
            for (seq,path) in versions {
                let result:Result<()>=(|| {
                    let bytes=client.get_bytes(&path)?;
                    let snapshot:BookSyncSnapshot=serde_json::from_slice(&bytes).map_err(|e|format!("同步快照尚不可读：{e}"))?;
                    snapshot.validate()?;
                    if snapshot.book_hash!=hash || snapshot.device_id!=entry.name || snapshot.snapshot_sequence!=seq {return Err("同步快照与所在路径不匹配".into());}
                    self.store.merge_sync_snapshot(&binding.key,&snapshot)?;Ok(())
                })();
                match result {Ok(())=>break,Err(error) if matches!(crate::webdav::http_status(&error),Some(401|403|429))=>return Err(error),Err(error)=>errors.push(error)}
            }
        }
        Ok(errors)
    }
}
fn book_directory(binding:&TargetBinding,hash:&str)->String {
    format!("{}/.pure-reader/sync/v1/books/{}",binding.target.root_path.trim_end_matches('/'),hash.strip_prefix("sha256:").unwrap_or(hash))
}


