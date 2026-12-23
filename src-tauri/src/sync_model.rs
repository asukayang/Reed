use crate::{files::Result, model::Locator};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct SyncTarget { pub source_id:String, pub root_path:String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct SyncProgress {
    pub media_type:String, pub locator:Locator, pub percentage:f64,
    pub updated_at:String, pub sequence:u64,
    #[serde(default,skip_serializing_if="std::collections::BTreeMap::is_empty")]
    pub context:std::collections::BTreeMap<String,u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct SyncBookmark {
    pub id:String, pub locator:Locator, pub excerpt:Option<String>, pub note:Option<String>,
    pub color:Option<String>, pub created_at:String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct BookmarkDeletion { pub id:String, pub deleted_at:String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct BookSyncSnapshot {
    pub schema_version:u8, pub book_hash:String, pub device_id:String, pub device_name:String,
    pub snapshot_sequence:u64, pub generated_at:String, pub progress:Option<SyncProgress>,
    pub bookmarks:Vec<SyncBookmark>, pub deletions:Vec<BookmarkDeletion>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct SyncCandidate {
    pub device_id:String, pub device_name:String, pub sequence:u64, pub locator:Locator,
    pub percentage:f64, pub updated_at:String,
    pub auto_resume:bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct SyncStatus {
    pub target:Option<SyncTarget>, pub state:String, pub pending_count:u64,
    pub last_success_at:Option<String>, pub error:Option<String>,
}

pub(crate) fn now()->String {chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis,true)}
pub(crate) fn millis()->i64 {chrono::Utc::now().timestamp_millis()}
pub(crate) fn valid_sequence(value:u64)->bool {value>0 && value<=9_007_199_254_740_991}
pub(crate) fn valid_hash(hash:&str)->bool {
    hash.strip_prefix("sha256:").is_some_and(|s|s.len()==64 && s.bytes().all(|c|c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
}
pub(crate) fn validate_locator(locator:&Locator)->Result<()> {
    let valid=match locator {
        Locator::Epub{cfi}=>cfi.starts_with("epubcfi(") && cfi.ends_with(')') && cfi.len()>10,
        Locator::Pdf{page_index}=>*page_index<1_000_000,
        Locator::Txt{utf16_offset,encoding,text_version}=>*utf16_offset<=9_007_199_254_740_991 && crate::text::valid_encoding(encoding) && *text_version==1,
        Locator::Comic{page_index,page_name,within_page}=>*page_index<1_000_000 && !page_name.is_empty() && within_page.is_finite() && (0.0..=1.0).contains(within_page),
    };
    if valid {Ok(())} else {Err("同步定位格式无效".into())}
}
impl BookSyncSnapshot {
    pub fn validate(&self)->Result<()> {
        if !matches!(self.schema_version,1|2) || !valid_hash(&self.book_hash) || uuid::Uuid::parse_str(&self.device_id).is_err() || !valid_sequence(self.snapshot_sequence) || chrono::DateTime::parse_from_rfc3339(&self.generated_at).is_err() {
            return Err("同步快照版本、身份或序号无效".into());
        }
        if let Some(p)=&self.progress {
            validate_locator(&p.locator)?;
            if p.context.iter().any(|(id,seq)|uuid::Uuid::parse_str(id).is_err() || !valid_sequence(*seq)) || p.context.get(&self.device_id).is_some_and(|seq|*seq>=p.sequence) {return Err("同步阅读修订上下文无效".into());}
            let comic=matches!(p.locator,Locator::Comic{..});
            if !p.percentage.is_finite() || !(0.0..=1.0).contains(&p.percentage) || !valid_sequence(p.sequence) || chrono::DateTime::parse_from_rfc3339(&p.updated_at).is_err() || p.media_type!=(if comic {"comic"} else {"ebook"}) {
                return Err("同步阅读记录无效".into());
            }
        }
        let mut ids=std::collections::HashSet::new();
        for b in &self.bookmarks {
            validate_locator(&b.locator)?;
            if uuid::Uuid::parse_str(&b.id).is_err() || !ids.insert(&b.id) || chrono::DateTime::parse_from_rfc3339(&b.created_at).is_err() {return Err("同步书签无效".into());}
        }
        for d in &self.deletions {
            if uuid::Uuid::parse_str(&d.id).is_err() || chrono::DateTime::parse_from_rfc3339(&d.deleted_at).is_err() {return Err("同步书签删除记录无效".into());}
        }
        Ok(())
    }
}
