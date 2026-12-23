//! Data shapes shared by the WebDAV client, the store and the download service.
use serde::{Deserialize, Serialize};

/// One configured WebDAV connection. The password itself never leaves the credential store.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DavSource {
    pub id: String,
    pub name: String,
    pub endpoint_url: String,
    pub username: String,
    /// Decoded path relative to the endpoint, e.g. "/Books".
    pub root_path: String,
    pub has_password: bool,
    #[serde(skip)]
    pub credential_ref: Option<String>,
}

/// Input for creating or updating a connection. `password: None` keeps the stored password.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDavSource {
    pub id: Option<String>,
    pub name: String,
    pub endpoint_url: String,
    pub username: String,
    pub root_path: String,
    pub password: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DavEntry {
    pub name: String,
    /// Decoded path relative to the endpoint; never ends with a slash.
    pub path: String,
    pub is_directory: bool,
    pub byte_size: Option<u64>,
    pub etag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTask {
    pub id: String,
    pub source_id: String,
    pub remote_path: String,
    pub name: String,
    pub is_directory: bool,
    /// queued | downloading | indexing | completed | failed | cancelled
    pub status: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub book_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCache {
    pub book_id: String,
    pub cached: bool,
    pub has_remote: bool,
}
