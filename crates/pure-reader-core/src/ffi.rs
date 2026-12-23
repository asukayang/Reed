//! C ABI. See `include/pure_reader.h` for the contract.
//!
//! Memory rules:
//!   * Strings returned by pr_open/pr_call/pr_set_foreground are Rust-allocated and released by
//!     pr_string_free.
//!   * The string returned by PrSecretCallback is host-allocated (malloc/strdup); Rust clones it
//!     and releases it with libc::free.
//!   * pr_resource returns a Rust-allocated PrResource; pr_resource_free releases the struct, the
//!     headers JSON and the body.
//!   * No Rust panic crosses the FFI boundary: every entry point runs inside catch_unwind and
//!     converts a panic into an error envelope (or a 500 PrResource). `pr_close` catches its own
//!     panics and never returns a Rust unwind.
//!   * `ctx` is stored as a `usize`, never dereferenced. `pr_close` blocks new callbacks and waits
//!     (via the shared gate) for in-flight callbacks to return, so after it returns no event/secret
//!     callback fires and the host may free `ctx`. Do not call pr_close from inside a callback.

use crate::{credentials::SecretStore, events::EventSink, files::Result, Core};
use serde_json::Value;
use std::{
    collections::HashMap,
    ffi::{CStr, CString},
    os::raw::{c_char, c_void},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock, RwLock,
    },
};

type PrEventCallback = Option<unsafe extern "C" fn(*mut c_void, *const c_char)>;
type PrSecretCallback = Option<unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char, *const c_char) -> *mut c_char>;

/// Shared callback/close gate. Callbacks hold the read lock while they call into the host and
/// re-check `closed` inside it. `close` sets `closed` (blocking new callbacks) and then takes the
/// write lock, which waits for every in-flight read lock, so no callback touches `ctx` after close
/// returns.
struct CallbackGate { lock: RwLock<()>, closed: AtomicBool }
impl CallbackGate {
    fn new() -> Self { Self { lock: RwLock::new(()), closed: AtomicBool::new(false) } }
    fn is_closed(&self) -> bool { self.closed.load(Ordering::Acquire) }
    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        // Wait for in-flight callbacks (they hold the read lock) before returning. `write()`
        // blocks until every reader has released; the guard is dropped right after.
        drop(self.lock.write());
    }
}

struct HandleEntry { core: Arc<Core>, gate: Arc<CallbackGate> }

static HANDLES: OnceLock<Mutex<HashMap<u64, HandleEntry>>> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);

fn handles() -> &'static Mutex<HashMap<u64, HandleEntry>> {
    HANDLES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Event sink backed by the host callback. `ctx` is kept as a usize so the sink stays Send + Sync.
struct CbEventSink { cb: PrEventCallback, ctx: usize, gate: Arc<CallbackGate> }
impl EventSink for CbEventSink {
    fn emit(&self, name: &str) {
        if self.gate.is_closed() { return; }
        let _read = match self.gate.lock.read() { Ok(g) => g, Err(_) => return };
        if self.gate.is_closed() { return; }
        if let Some(cb) = self.cb {
            let Ok(cname) = CString::new(name) else { return; };
            unsafe { cb(self.ctx as *mut c_void, cname.as_ptr()) };
        }
    }
}

/// Secret store backed by the host Keychain callback.
struct CbSecretStore { cb: PrSecretCallback, ctx: usize, gate: Arc<CallbackGate> }
impl CbSecretStore {
    fn invoke(&self, operation: &str, reference: &str, value: Option<&str>) -> Result<Option<String>> {
        if self.gate.is_closed() { return Err("Library is closed".into()); }
        let _read = match self.gate.lock.read() { Ok(g) => g, Err(_) => return Err("Library is closed".into()) };
        if self.gate.is_closed() { return Err("Library is closed".into()); }
        let Some(cb) = self.cb else { return Err("No secret callback is attached".into()); };
        let op = CString::new(operation).map_err(|e| e.to_string())?;
        let rref = CString::new(reference).map_err(|e| e.to_string())?;
        let val = value.map(|v| CString::new(v)).transpose().map_err(|e| e.to_string())?;
        let raw = unsafe {
            cb(self.ctx as *mut c_void, op.as_ptr(), rref.as_ptr(),
               val.as_ref().map(|v| v.as_ptr()).unwrap_or(std::ptr::null()))
        };
        if raw.is_null() { return Err("Secret callback returned null".into()); }
        let json = unsafe { CStr::from_ptr(raw).to_string_lossy().into_owned() };
        unsafe { libc::free(raw as *mut c_void) };
        let parsed: Value = serde_json::from_str(&json).map_err(|e| format!("Secret callback returned invalid JSON: {e}"))?;
        if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
            Ok(parsed.get("value").and_then(Value::as_str).map(str::to_owned))
        } else {
            Err(parsed.get("error").and_then(Value::as_str).unwrap_or("Secret callback failed").to_owned())
        }
    }
}
impl SecretStore for CbSecretStore {
    fn set(&self, reference: &str, secret: &str) -> Result<()> { self.invoke("set", reference, Some(secret)).map(|_| ()) }
    fn get(&self, reference: &str) -> Result<String> {
        self.invoke("get", reference, None)?.ok_or_else(|| "Password is not stored on this device".into())
    }
    fn delete(&self, reference: &str) -> Result<()> { self.invoke("delete", reference, None).map(|_| ()) }
}

#[repr(C)]
pub struct PrResource {
    pub status: i32,
    pub headers_json: *mut c_char,
    pub data: *mut u8,
    pub length: usize,
}

// ---------------------------------------------------------------- helpers

unsafe fn cstr<'a>(p: *const c_char) -> Result<&'a str> {
    if p.is_null() { return Err("Null C string argument".into()); }
    CStr::from_ptr(p).to_str().map_err(|e| e.to_string())
}

fn get_handle(handle: u64) -> Result<Arc<Core>> {
    handles().lock().map_err(|e| e.to_string())?
        .get(&handle).map(|entry| entry.core.clone())
        .ok_or_else(|| "Invalid or closed handle".into())
}

fn cstring_json(value: &Value) -> *mut c_char {
    match CString::new(value.to_string()) { Ok(c) => c.into_raw(), Err(_) => std::ptr::null_mut() }
}

fn catch_to_cstring(f: impl FnOnce() -> Result<Value>) -> *mut c_char {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(Ok(value)) => cstring_json(&value),
        Ok(Err(error)) => cstring_json(&serde_json::json!({ "ok": false, "error": error })),
        Err(_) => cstring_json(&serde_json::json!({ "ok": false, "error": "Internal panic in pure-reader-core" })),
    }
}

fn resource_error(status: i32, message: &str) -> *mut PrResource {
    let headers_json = cstring_json(&serde_json::json!({ "Content-Type": "text/plain; charset=utf-8" }));
    let (data, length) = box_slice(message.as_bytes().to_vec());
    Box::into_raw(Box::new(PrResource { status, headers_json, data, length }))
}

fn box_slice(bytes: Vec<u8>) -> (*mut u8, usize) {
    if bytes.is_empty() { return (std::ptr::null_mut(), 0); }
    let boxed: Box<[u8]> = bytes.into_boxed_slice();
    let ptr = boxed.as_ptr() as *mut u8;
    let len = boxed.len();
    std::mem::forget(boxed);
    (ptr, len)
}

// ---------------------------------------------------------------- API

#[no_mangle]
pub unsafe extern "C" fn pr_open(
    root: *const c_char,
    device_name: *const c_char,
    event_cb: PrEventCallback,
    secret_cb: PrSecretCallback,
    ctx: *mut c_void,
) -> *mut c_char {
    catch_to_cstring(|| {
        let root = cstr(root)?;
        let device_name = cstr(device_name)?;
        let gate = Arc::new(CallbackGate::new());
        let sink: Arc<dyn EventSink> = Arc::new(CbEventSink { cb: event_cb, ctx: ctx as usize, gate: gate.clone() });
        let secrets: Arc<dyn SecretStore> = Arc::new(CbSecretStore { cb: secret_cb, ctx: ctx as usize, gate: gate.clone() });
        let core = Core::open(PathBuf::from(root), device_name, sink, secrets)?;
        let handle = NEXT.fetch_add(1, Ordering::SeqCst);
        handles().lock().map_err(|e| e.to_string())?.insert(handle, HandleEntry { core, gate });
        Ok(serde_json::json!({ "ok": true, "value": handle }))
    })
}

#[no_mangle]
pub unsafe extern "C" fn pr_call(handle: u64, command: *const c_char, args_json: *const c_char) -> *mut c_char {
    catch_to_cstring(|| {
        let command = cstr(command)?;
        let raw = if args_json.is_null() { "{}" } else { cstr(args_json)? };
        let args: Value = serde_json::from_str(raw).map_err(|e| format!("Invalid args JSON: {e}"))?;
        let core = get_handle(handle)?;
        let value = core.call(command, args)?;
        Ok(serde_json::json!({ "ok": true, "value": value }))
    })
}

#[no_mangle]
pub unsafe extern "C" fn pr_set_foreground(handle: u64, foreground: i32) -> *mut c_char {
    catch_to_cstring(|| {
        let core = get_handle(handle)?;
        core.set_foreground(foreground != 0);
        Ok(serde_json::json!({ "ok": true, "value": null }))
    })
}

#[no_mangle]
pub unsafe extern "C" fn pr_close(handle: u64) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let entry = match handles().lock() { Ok(mut map) => map.remove(&handle), Err(_) => None };
        if let Some(entry) = entry {
            // Block new callbacks and wait for in-flight ones before dropping, so the host may
            // free `ctx` immediately after pr_close returns.
            entry.gate.close();
            drop(entry);
        }
    }));
}

#[no_mangle]
pub unsafe extern "C" fn pr_string_free(s: *mut c_char) {
    if !s.is_null() { drop(CString::from_raw(s)); }
}

#[no_mangle]
pub unsafe extern "C" fn pr_resource(handle: u64, request_json: *const c_char) -> *mut PrResource {
    let result: Result<*mut PrResource> = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<*mut PrResource> {
        let raw = cstr(request_json)?;
        let request: Value = serde_json::from_str(raw).map_err(|e| format!("Invalid request JSON: {e}"))?;
        let method = request.get("method").and_then(Value::as_str).unwrap_or("GET");
        let path = request.get("path").and_then(Value::as_str).ok_or("Missing request field: path")?;
        let query = request.get("query").and_then(Value::as_str);
        let range = request.get("range").and_then(Value::as_str);
        let core = get_handle(handle)?;
        let response = core.resource(method, path, query, range);
        let headers_json = {
            let mut map = serde_json::Map::new();
            for (name, value) in &response.headers { map.insert(name.clone(), Value::String(value.clone())); }
            cstring_json(&Value::Object(map))
        };
        let (data, length) = box_slice(response.body);
        Ok(Box::into_raw(Box::new(PrResource { status: response.status as i32, headers_json, data, length })))
    })).unwrap_or_else(|_| Err("Internal panic in pure-reader-core".into()));
    match result {
        Ok(resource) => resource,
        Err(error) => resource_error(500, &error),
    }
}

#[no_mangle]
pub unsafe extern "C" fn pr_resource_free(resource: *mut PrResource) {
    if resource.is_null() { return; }
    let resource = Box::from_raw(resource);
    if !resource.headers_json.is_null() { drop(CString::from_raw(resource.headers_json)); }
    if !resource.data.is_null() && resource.length > 0 {
        drop(Box::from_raw(std::slice::from_raw_parts_mut(resource.data, resource.length) as *mut [u8]));
    }
}


