//! pure-reader-core: the desktop domain core compiled without a Tauri runtime, exposed to the
//! iOS bridge through a small C ABI (see `include/pure_reader.h`).
//!
//! The domain sources under `src-tauri/src` are reused in place via `#[path]` — there is no
//! second copy of the library / SQLite / hashing / archive / TXT / WebDAV / transfer / sync-merge
//! logic. The only host boundaries are:
//!   * `events::EventSink` (desktop adapts `tauri::AppHandle`; the FFI adapts `PrEventCallback`)
//!   * `credentials::SecretStore` (desktop uses `KeyringSecrets` behind the `keyring` feature;
//!     the FFI adapts `PrSecretCallback` to Keychain)
//!   * `Store::device_name` / `Store::resource_base` (host-provided, not hard-coded Windows/URL)

#[path = "../../../src-tauri/src/files.rs"]
pub mod files;
#[path = "../../../src-tauri/src/fulltext_index.rs"]
mod fulltext_index;
#[path = "../../../src-tauri/src/events.rs"]
pub mod events;
#[path = "../../../src-tauri/src/model.rs"]
pub mod model;
#[path = "../../../src-tauri/src/text.rs"]
pub mod text;
#[path = "../../../src-tauri/src/epub_comic.rs"]
pub mod epub_comic;
#[path = "../../../src-tauri/src/credentials.rs"]
pub mod credentials;
#[path = "../../../src-tauri/src/dav_model.rs"]
pub mod dav_model;
#[path = "../../../src-tauri/src/sync_model.rs"]
pub mod sync_model;
#[path = "../../../src-tauri/src/library_model.rs"]
pub mod library_model;
#[path = "../../../src-tauri/src/webdav.rs"]
pub mod webdav;
#[path = "../../../src-tauri/src/store.rs"]
pub mod store;
#[path = "../../../src-tauri/src/dav_store.rs"]
pub mod dav_store;
#[path = "../../../src-tauri/src/sync_store.rs"]
pub mod sync_store;
#[path = "../../../src-tauri/src/library_store.rs"]
pub mod library_store;
#[path = "../../../src-tauri/src/library_transfer.rs"]
pub mod library_transfer;
#[path = "../../../src-tauri/src/sync_v2.rs"]
mod sync_v2;
#[path = "../../../src-tauri/src/resource.rs"]
pub mod resource;
#[path = "../../../src-tauri/src/downloads.rs"]
pub mod downloads;
#[path = "../../../src-tauri/src/sync.rs"]
pub mod sync;
#[path = "../../../src-tauri/src/library.rs"]
pub mod library;

mod core;
#[cfg(any(target_os = "android", test))]
mod android_import;
mod ffi;

pub use core::Core;


