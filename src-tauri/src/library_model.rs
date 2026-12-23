//! Data shapes of the full-library sync: shelf cards, status, and the portable catalog protocol.
//! Nothing here carries a password, a credential reference or an absolute local path.
use crate::model::Book;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CloudPhase { Local, UploadPending, Uploading, Cloud, Downloading, Ready, Error }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudState {
    pub state: CloudPhase,
    pub local_available: bool,
    pub remote_available: bool,
    pub indexed: bool,
    /// Body transfer 0..1 (upload or download); never the reading percentage.
    pub progress: Option<f64>,
    pub error: Option<String>,
}

/// `list_books()` item: the existing flat `Book` plus one optional-looking `cloud` object.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfBook {
    #[serde(flatten)]
    pub book: Book,
    pub cloud: CloudState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanState { Idle, Running, Complete, Error }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatus {
    pub enabled: bool,
    pub syncing: bool,
    pub source_id: Option<String>,
    pub root_path: Option<String>,
    pub pending_uploads: u64,
    pub failed_uploads: u64,
    pub remote_count: u64,
    pub local_count: u64,
    pub scan_state: ScanState,
    pub scanned_count: u64,
    pub last_success_at: Option<String>,
    pub error: Option<String>,
}

pub const CLOUD_PREFIX: &str = "cloud:";

/// Temporary shelf id of a catalog entry that has no local copy: `cloud:<content hash hex>`.
pub fn cloud_id(hex: &str) -> String { format!("{CLOUD_PREFIX}{hex}") }

/// Temporary shelf id of a scanned server file whose content identity is not known yet.
pub fn placeholder_id(path: &str) -> String {
    format!("{CLOUD_PREFIX}path:{}", percent_encoding::utf8_percent_encode(path, percent_encoding::NON_ALPHANUMERIC))
}

pub enum CloudRef { Entry(String), Placeholder(String) }

pub fn parse_cloud_id(id: &str) -> Option<CloudRef> {
    let rest = id.strip_prefix(CLOUD_PREFIX)?;
    if let Some(encoded) = rest.strip_prefix("path:") {
        let path = percent_encoding::percent_decode_str(encoded).decode_utf8().ok()?.into_owned();
        return (!path.is_empty()).then_some(CloudRef::Placeholder(path));
    }
    valid_hex(rest).then(|| CloudRef::Entry(rest.to_owned()))
}

pub fn valid_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

pub fn hex_of(hash: &str) -> &str { hash.strip_prefix("sha256:").unwrap_or(hash) }

/// Where the body of a book lives, always relative to a library root (never a disk path).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ContentRef {
    /// Managed content written by this app: `<library root>/Books/<hex>/manifest.json` plus its objects.
    Managed { manifest: String },
    /// A file that was already on the server, kept in place; relative to the book source root.
    Direct { path: String, directory: bool },
}

/// One book as one device asserts it. `record` is that device's reading contribution.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    /// Stable entry identity: the content hash hex.
    pub id: String,
    pub hash: String,
    /// Per-device revision; the highest (rev, device) wins across devices.
    pub rev: u64,
    pub removed: bool,
    /// Content is complete and verified on the server. Only then may this be true.
    pub ready: bool,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    pub media_type: String,
    pub byte_size: u64,
    /// Hex SHA-256 of the small cover image `Covers/<cover>.jpg`.
    pub cover: Option<String>,
    pub series_id: Option<String>,
    pub volume_index: Option<f64>,
    pub content: Option<ContentRef>,
    pub record: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardState { pub sequence: u64 }

/// `<catalog>/<deviceId>/index.json`: which shards exist and how new each one is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogIndex {
    pub schema_version: u8,
    pub device_id: String,
    pub device_name: String,
    pub sequence: u64,
    pub generated_at: String,
    pub shards: BTreeMap<String, ShardState>,
}

/// `<catalog>/<deviceId>/<first hex char of the entry id>.json`: the full truth of one device for one shard.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogShard {
    pub schema_version: u8,
    pub device_id: String,
    pub device_name: String,
    pub shard: String,
    pub sequence: u64,
    pub generated_at: String,
    pub entries: Vec<CatalogEntry>,
}

/// One stored block. For an image folder `name` is the page's relative name inside the book,
/// which is what the folder identity is computed from; the object itself is addressed by its hash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentObject {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// `Books/<hex>/manifest.json`, published last, after every object is complete.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentManifest {
    pub schema_version: u8,
    pub hash: String,
    /// `file` or `folder`.
    pub kind: String,
    pub name: String,
    pub byte_size: u64,
    pub objects: Vec<ContentObject>,
}

impl ContentManifest {
    /// Same description of the same bytes; `name` is display only and may differ between attempts.
    pub fn same_content(&self, other: &ContentManifest) -> bool {
        self.schema_version == other.schema_version && self.hash == other.hash && self.kind == other.kind
            && self.byte_size == other.byte_size && self.objects == other.objects
    }
}
