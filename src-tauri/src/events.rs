//! Minimal host-event sink shared by the desktop and the mobile core.
//!
//! The domain services (`sync`, `library`, `downloads`) used to hold a `tauri::AppHandle`
//! and call `tauri::Emitter`. To reuse those same sources from a Tauri-free static library,
//! they now hold an `Arc<dyn EventSink>` and call `emit(name)`. The desktop adapts a
//! `tauri::AppHandle` to this trait in `lib.rs`; the mobile core adapts the C `event_cb`.
//!
//! No tauri / keyring / windows types live in this module, so both crates can include it.

/// Sink for reader events. `emit(name)` fires `name` with no payload, matching the existing
/// desktop commands that emit `reader:*-changed` with a `()` payload. The host is expected to
/// re-read persistent state after receiving an event; payloads are never carried here.
pub trait EventSink: Send + Sync {
    fn emit(&self, name: &str);
}

/// A sink that discards every event (used before the host attaches a real channel).
pub struct Noop;

impl EventSink for Noop {
    fn emit(&self, _name: &str) {}
}

impl<T: EventSink + ?Sized> EventSink for Box<T> {
    fn emit(&self, name: &str) {
        (**self).emit(name)
    }
}

impl<T: EventSink + ?Sized> EventSink for std::sync::Arc<T> {
    fn emit(&self, name: &str) {
        (**self).emit(name)
    }
}
