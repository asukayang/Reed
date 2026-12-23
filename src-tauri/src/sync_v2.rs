//! Nutstore does not implement the required conditional-write semantics.
//! Immutable, bounded revision buckets make delayed requests harmless.
use crate::{files::Result,store::Store,sync_model::BookSyncSnapshot,sync_store::TargetBinding,webdav::{self,DavClient}};
use rusqlite::params;

fn directory(binding:&TargetBinding,hash:&str)->String {
    let hex=hash.strip_prefix("sha256:").unwrap_or(hash);
    format!("{}/.pure-reader/reading-v2/{}/{hex}",binding.target.root_path.trim_end_matches('/'),&hex[..2])
}
pub(crate) fn pull(store:&Store,client:&DavClient,binding:&TargetBinding,hash:&str)->Result<Vec<String>> {
    let entries=match client.list(&directory(binding,hash)) {Ok(v)=>v,Err(e) if webdav::http_status(&e)==Some(404)=>return Ok(vec![]),Err(e)=>return Err(e)};
    let me=store.device_id()?;let mut warnings=vec![];
    for entry in entries {
        if !entry.is_directory {continue;}
        let dev=entry.name.as_str();if uuid::Uuid::parse_str(dev).is_err(){continue;}
        if dev==me {continue;}
        let result:Result<()>=(|| {
            let Some((revision,object))=client.latest_revision(&entry.path)? else{return Ok(());};
            let snapshot:BookSyncSnapshot=serde_json::from_slice(&object.body).map_err(|e|format!("远端阅读记录无效：{e}"))?;
            snapshot.validate()?;
            if snapshot.device_id!=dev || snapshot.book_hash!=hash || snapshot.snapshot_sequence!=revision {return Err("阅读记录与所在文件不匹配".into());}
            store.merge_sync_snapshot(&binding.key,&snapshot)?;
            if let Some(etag)=object.etag {
                store.connection()?.execute("INSERT INTO sync_transport VALUES(?1,?2,?3,?4) ON CONFLICT(target_key,book_hash,device_id) DO UPDATE SET etag=excluded.etag",params![binding.key,hash,dev,etag]).map_err(|e|e.to_string())?;
            }
            Ok(())
        })();
        if let Err(error)=result {
            if matches!(webdav::http_status(&error),Some(401|403|429)){return Err(error);}
            warnings.push(error);
        }
    }
    Ok(warnings)
}

pub(crate) fn upload(store:&Store,client:&DavClient,binding:&TargetBinding,hash:&str,sequence:u64,json:&str)->Result<()> {
    let dev=store.device_id()?;let base=format!("{}/{dev}",directory(binding,hash));
    if store.sync_binding()?.as_ref().map(|b|&b.key)!=Some(&binding.key){return Err("同步目标已改变".into());}
    client.put_revision(&base,sequence,json.as_bytes())?;
    store.acknowledge_snapshot(&binding.key,hash,sequence)
}
