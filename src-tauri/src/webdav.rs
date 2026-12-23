//! Blocking WebDAV client. Call it only from `spawn_blocking`/plain threads, never on the async runtime.
//!
//! Paths passed in are decoded and relative to the endpoint ("/Books/中文 a%b.epub"); they are
//! percent-encoded exactly once on the way out and decoded exactly once on the way in.
use crate::{credentials::SecretStore, dav_model::{DavEntry, DavSource}, files::Result};
#[cfg(not(feature = "mobile-core"))]
use crate::credentials::KeyringSecrets;
use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, CONTROLS};
use reqwest::blocking::{Client, RequestBuilder};
use reqwest::header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use reqwest::{Method, StatusCode, Url};
use std::{io::Read, path::Path};
use std::time::Duration;

// '%' is encoded too, so a literal percent in a file name survives one round trip.
const SEGMENT: &AsciiSet = &CONTROLS.add(b' ').add(b'"').add(b'#').add(b'<').add(b'>').add(b'?').add(b'`').add(b'{').add(b'}').add(b'%');
const MAX_LIST_BODY: u64 = 16 * 1024 * 1024;
const MAX_BYTES_BODY: u64 = 8 * 1024 * 1024;
/// Whole-request bound for small control requests (listing, stat, small GET/PUT/DELETE).
const SMALL_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// One WebDAV PROPFIND returns at most this many entries (the documented Nutstore ceiling). A
/// listing this large may be cut off, so it is reported instead of treated as complete.
const LISTING_MAY_BE_TRUNCATED: usize = 750;
/// Revision search budget: group folders and bucket folders tried per level, file bodies read.
const MAX_REVISION_LEVELS: usize = 4;
const MAX_REVISION_READS: usize = 8;
const PROPFIND_BODY: &str = "<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:resourcetype/><d:getcontentlength/><d:getetag/></d:prop></d:propfind>";

/// Seconds a server asked us to wait, parsed from one of this module's error strings.
pub fn retry_after_seconds(error: &str) -> Option<u64> {
    let value = error.split("; Retry-After: ").nth(1)?.split(';').next()?.trim();
    if let Ok(secs) = value.parse::<u64>() { return Some(secs); }
    // HTTP-date form (IMF-fixdate).
    let at = chrono::NaiveDateTime::parse_from_str(value, "%a, %d %b %Y %H:%M:%S GMT").ok()?;
    Some((at - chrono::Utc::now().naive_utc()).num_seconds().max(0) as u64)
}

/// HTTP status code carried by one of this module's error strings.
pub fn http_status(error: &str) -> Option<u16> { error.strip_prefix("HTTP ")?.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok() }

fn http_error(status: StatusCode, headers: &reqwest::header::HeaderMap) -> String {
    let retry = headers.get("retry-after").and_then(|v| v.to_str().ok()).map(|v| format!("; Retry-After: {v}")).unwrap_or_default();
    format!("HTTP {} {}{}", status.as_u16(), status.canonical_reason().unwrap_or(""), retry)
}

fn transport(error: reqwest::Error) -> String {
    match error {
        e if e.is_timeout() => "Network timeout".into(),
        e if e.is_connect() => "Cannot connect to the WebDAV server".into(),
        e => e.without_url().to_string(),
    }
}

fn local(node: roxmltree::Node, name: &str) -> bool { node.is_element() && node.tag_name().name() == name }

fn check_listing(count: usize, folder: &str) -> Result<()> {
    if count >= LISTING_MAY_BE_TRUNCATED {
        return Err(format!("The listing of {folder} returned {count} entries and may be incomplete; nothing is treated as fully scanned"));
    }
    Ok(())
}

/// "" or "/a/b": no empty, "." or ".." segments, no backslashes or NUL.
pub fn normalize_path(path: &str) -> Result<String> {
    let path = path.replace('\\', "/");
    let path = path.strip_prefix('/').unwrap_or(&path).trim_end_matches('/');
    if path.is_empty() { return Ok(String::new()); }
    let mut parts = vec![];
    for part in path.split('/') {
        if part.is_empty() { continue; }
        if part == "." || part == ".." || part.contains('\0') || part.contains('/') {
            return Err(format!("Invalid WebDAV path: {path}"));
        }
        parts.push(part);
    }
    Ok(format!("/{}", parts.join("/")))
}

fn encode_path(path: &str) -> String {
    path.split('/').map(|s| if s.is_empty() { String::new() } else { utf8_percent_encode(s, SEGMENT).to_string() }).collect::<Vec<_>>().join("/")
}

/// Decoded path of a response href relative to the endpoint; collections lose their trailing
/// slash. `None` when the server points outside the endpoint path.
fn href_path(url: &Url, base: &str) -> Result<Option<String>> {
    let decoded = percent_decode_str(url.path()).decode_utf8().map_err(|_| "Server returned a non-UTF-8 path")?.into_owned();
    let decoded = normalize_path(&decoded)?;
    if base.is_empty() { return Ok(Some(decoded)); }
    if decoded == base { return Ok(Some(String::new())); }
    Ok(decoded.strip_prefix(&format!("{base}/")).map(normalize_path).transpose()?)
}

#[derive(Debug, Clone, PartialEq)]
pub struct DavResource {
    pub path: String,
    pub is_collection: bool,
    pub byte_size: Option<u64>,
    pub etag: Option<String>,
}

/// Parses a 207 multi-status body into paths relative to the endpoint path `base`.
/// Resources whose only propstats failed are left out.
pub fn parse_multistatus(xml: &str, request_url: &Url, base: &str) -> Result<Vec<DavResource>> {
    let base = normalize_path(base)?;
    let base = base.as_str();
    let doc = roxmltree::Document::parse_with_options(xml, roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() })
        .map_err(|e| format!("Server returned an invalid WebDAV response: {e}"))?;
    let mut out = vec![];
    for response in doc.descendants().filter(|n| local(*n, "response")) {
        let Some(href) = response.children().find(|n| local(*n, "href")).and_then(|n| n.text().map(str::trim)).filter(|h| !h.is_empty()) else { continue; };
        let url = match request_url.join(href) { Ok(u) => u, Err(_) => continue };
        // Never follow hrefs handed out by another origin.
        if url.origin() != request_url.origin() { continue; }
        let Some(path) = href_path(&url, base)? else { continue };
        let mut resource = DavResource { path, is_collection: url.path().ends_with('/'), byte_size: None, etag: None };
        let mut ok = false;
        for stat in response.descendants().filter(|n| local(*n, "propstat")) {
            let status = stat.children().find(|n| local(*n, "status")).and_then(|n| n.text()).unwrap_or("");
            if !status.trim_end().ends_with("200 OK") { continue; }
            let prop = stat.children().find(|n| local(*n, "prop"));
            let props = prop.map(|p| p.descendants().collect::<Vec<_>>()).unwrap_or_default();
            if props.iter().any(|n| local(*n, "collection")) { resource.is_collection = true; }
            let text = |name: &str| props.iter().find(|n| local(**n, name)).and_then(|n| n.text()).map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned);
            resource.byte_size = text("getcontentlength").and_then(|v| v.parse().ok()).or(resource.byte_size);
            resource.etag = text("getetag").map(|v| v.trim().trim_matches('"').to_owned()).or(resource.etag);
            ok = true;
        }
        if ok { out.push(resource); }
    }
    Ok(out)
}

pub struct DavStream {
    pub total_bytes: Option<u64>,
    pub etag: Option<String>,
    reader: Box<dyn Read + Send>,
}

/// A small object read in one piece, with the ETag the GET response carried (quotes removed).
#[derive(Debug, Clone, PartialEq)]
pub struct DavObject {
    pub body: Vec<u8>,
    pub etag: Option<String>,
}

/// What the sync protocol may rely on for conditional writes. `false` means "not proven on this
/// server"; it must be reported, never treated as success.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DavCapabilities {
    /// Updates: `If-Match` with the current ETag is accepted and any other ETag gets 412.
    pub if_match_reliable: bool,
    /// Creates: `If-None-Match: *` on an existing file gets 412 instead of overwriting it.
    pub create_protected: bool,
    /// Both of the above. Only then may the sync protocol rely on conditional writes alone.
    pub conditional_write: bool,
    /// GET returned a non-weak ETag that changed when the content changed.
    pub strong_etag: bool,
    /// One line per check: name, expected/observed HTTP status or boolean. No paths or secrets.
    pub report: Vec<String>,
}

fn header_etag(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers.get("etag").and_then(|v| v.to_str().ok()).map(|v| {
        // A strong tag loses its quotes; a weak one (`W/"…"`) is kept whole.
        match v.trim().strip_prefix('"') { Some(inner) => inner.trim_end_matches('"').to_owned(), None => v.trim().to_owned() }
    }).filter(|v| !v.is_empty())
}

/// Entity-tag as sent in If-Match: our stored form is the quoted tag without quotes, or `W/"…"`.
fn quote_etag(etag: &str) -> String {
    if etag.starts_with("W/") || etag.starts_with('"') { etag.to_owned() } else { format!("\"{etag}\"") }
}

impl Read for DavStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> { self.reader.read(buf) }
}

pub struct DavClient {
    http: Client,
    endpoint: Url,
    base_path: String,
    username: String,
    password: Option<String>,
    /// How this server wants the tag in `If-Match`: `true` quoted (`"abc"`), `false` bare.
    /// `None` until a 412 on the quoted form showed the bare form is the accepted one.
    quoted_etag: std::sync::Mutex<Option<bool>>,
    /// Folder paths already proven to exist on this endpoint, so repeated record writes do not
    /// send MKCOL/PROPFIND for every level again. Holds paths only, never credentials.
    known_dirs: std::sync::Mutex<std::collections::HashSet<String>>,
}

impl DavClient {
    #[cfg(not(feature = "mobile-core"))]
    pub fn new(source: &DavSource) -> Result<Self> { Self::with_secrets(source, &KeyringSecrets) }

    pub fn with_secrets(source: &DavSource, secrets: &dyn SecretStore) -> Result<Self> {
        let password = if source.has_password {
            Some(secrets.get(source.credential_ref.as_deref().ok_or("WebDAV source has no credential reference")?)?)
        } else { None };
        Self::with_password(source, password)
    }

    pub fn with_password(source: &DavSource, password: Option<String>) -> Result<Self> {
        let endpoint = Url::parse(source.endpoint_url.trim()).map_err(|_| "Invalid WebDAV endpoint URL")?;
        if !matches!(endpoint.scheme(), "http" | "https") || endpoint.host_str().is_none() {
            return Err("WebDAV endpoint must be an http(s) URL".into());
        }
        let origin = endpoint.origin();
        let policy = reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 5 { attempt.stop() }
            else if attempt.url().origin() != origin { attempt.error("Redirect to another origin refused") }
            else { attempt.follow() }
        });
        let http = Client::builder()
            .redirect(policy)
            .connect_timeout(Duration::from_secs(20))
            // Upper bound for one whole request, body included: a stalled read thread ends here at the latest.
            .timeout(Duration::from_secs(6 * 3600))
            .build().map_err(transport)?;
        Ok(Self { http, base_path: normalize_path(endpoint.path())?, endpoint, username: source.username.trim().to_owned(), password, quoted_etag: std::sync::Mutex::new(None), known_dirs: std::sync::Mutex::new(std::collections::HashSet::new()) })
    }

    /// Password-free clone of the endpoint/path logic, for tests and the download service.
    pub fn url_for(&self, path: &str) -> Result<Url> {
        let path = normalize_path(path)?;
        let mut url = self.endpoint.clone();
        let base = url.path().trim_end_matches('/');
        url.set_path(&format!("{base}/{}", encode_path(&path).trim_start_matches('/')));
        url.set_query(None);
        url.set_fragment(None);
        Ok(url)
    }

    fn request(&self, method: Method, path: &str) -> Result<RequestBuilder> {
        let mut request = self.http.request(method, self.url_for(path)?);
        if !self.username.is_empty() {
            let password = self.password.as_deref().unwrap_or("");
            let mut value = b"Basic ".to_vec();
            base64(&format!("{}:{}", self.username, password), &mut value);
            request = request.header(AUTHORIZATION, HeaderValue::from_bytes(&value).map_err(|_| "Invalid WebDAV credentials")?);
        }
        Ok(request)
    }

    /// Small request: the 30 s bound replaces the client-wide 6 h streaming bound.
    fn small(&self, method: Method, path: &str) -> Result<RequestBuilder> {
        Ok(self.request(method, path)?.timeout(SMALL_REQUEST_TIMEOUT))
    }

    /// A 404 on `path`: its folder or one above it may be gone, so no folder at or below it is
    /// trusted as existing until `ensure_dir` proves it again.
    fn forget_dirs(&self, path: &str) {
        let Some((folder, _)) = path.rsplit_once('/') else { return; };
        let folder = normalize_path(folder).unwrap_or_default();
        let Ok(mut known) = self.known_dirs.lock() else { return; };
        known.retain(|known| !(known == &folder || known.starts_with(&format!("{folder}/"))));
    }

    fn send(&self, path: &str, request: RequestBuilder, accepted: &[u16], body_limit: u64) -> Result<(StatusCode, Vec<u8>)> {
        let mut response = request.send().map_err(transport)?;
        let status = response.status();
        if !accepted.contains(&status.as_u16()) {
            if status.as_u16() == 404 { self.forget_dirs(path); }
            return Err(http_error(status, response.headers())); }
        let mut body = vec![];
        response.by_ref().take(body_limit + 1).read_to_end(&mut body).map_err(|e| e.to_string())?;
        if body.len() as u64 > body_limit { return Err("Server response exceeds the size limit".into()); }
        Ok((status, body))
    }

    /// Single level of `path` as plain entries. The directory itself is not included.
    pub fn list(&self, path: &str) -> Result<Vec<DavEntry>> {
        Ok(self.list_resources(path)?.into_iter()
            .map(|r| DavEntry { name: r.path.rsplit('/').next().unwrap_or("").to_owned(), path: r.path, is_directory: r.is_collection, byte_size: r.byte_size, etag: r.etag })
            .collect())
    }

    /// Same request with the raw resource flags, for callers that do their own mapping.
    pub fn list_resources(&self, path: &str) -> Result<Vec<DavResource>> {
        let url = self.url_for(path)?;
        let request = self.small(Method::from_bytes(b"PROPFIND").expect("valid method"), path)?
            .header("Depth", "1").header(CONTENT_TYPE, "application/xml; charset=utf-8").body(PROPFIND_BODY);
        let (status, body) = self.send(path, request, &[207], MAX_LIST_BODY)?;
        debug_assert_eq!(status.as_u16(), 207);
        let text = std::str::from_utf8(&body).map_err(|_| "Server returned a non-UTF-8 WebDAV response")?;
        let own = normalize_path(path)?;
        Ok(parse_multistatus(text, &url, &self.base_path)?.into_iter().filter(|r| r.path != own).collect())
    }

    /// `Ok` when `path` exists and is readable (PROPFIND Depth 0 with a successful propstat).
    pub fn stat(&self, path: &str) -> Result<DavResource> {
        let url = self.url_for(path)?;
        let request = self.small(Method::from_bytes(b"PROPFIND").expect("valid method"), path)?
            .header("Depth", "0").header(CONTENT_TYPE, "application/xml; charset=utf-8").body(PROPFIND_BODY);
        let (status, body) = self.send(path, request, &[207], MAX_LIST_BODY)?;
        debug_assert_eq!(status.as_u16(), 207);
        let own = normalize_path(path)?;
        let text = std::str::from_utf8(&body).map_err(|_| "Server returned a non-UTF-8 WebDAV response")?;
        parse_multistatus(text, &url, &self.base_path)?.into_iter().find(|r| r.path == own).ok_or_else(|| format!("WebDAV path is not readable: {own}"))
    }

    pub fn test_read(&self, path: &str) -> Result<()> { self.stat(path).map(|_| ()) }

    pub fn get_bytes(&self, path: &str) -> Result<Vec<u8>> {
        let request = self.small(Method::GET, path)?;
        let (_, body) = self.send(path, request, &[200], MAX_BYTES_BODY)?;
        Ok(body)
    }

    /// GET of at most 8 MiB with the response ETag. 30 s bound; use `open_stream` for bodies.
    pub fn get_object(&self, path: &str) -> Result<DavObject> {
        let request = self.small(Method::GET, path)?;
        let response = request.send().map_err(transport)?;
        let status = response.status();
        if status.as_u16() != 200 {
            if status.as_u16() == 404 { self.forget_dirs(path); }
            return Err(http_error(status, response.headers()));
        }
        let etag = header_etag(response.headers());
        let mut body = vec![];
        let mut response = response;
        response.by_ref().take(MAX_BYTES_BODY + 1).read_to_end(&mut body).map_err(|e| e.to_string())?;
        if body.len() as u64 > MAX_BYTES_BODY { return Err("Server response exceeds the size limit".into()); }
        Ok(DavObject { body, etag })
    }

    pub fn put_bytes(&self, path: &str, bytes: &[u8]) -> Result<()> {
        let request = self.small(Method::PUT, path)?.body(bytes.to_vec());
        self.send(path, request, &[200, 201, 204], 1024 * 1024).map(|_| ())
    }

    /// PUT of at most 8 MiB under a condition. `etag: None` sends `If-None-Match: *` (create
    /// only); `Some` sends `If-Match` with that tag (update only). A failed condition is the
    /// server's 412, returned as the usual HTTP error. Returns the ETag of the stored object when
    /// the PUT response carried one; `None` means the caller has to GET to learn the new tag.
    pub fn put_conditional(&self, path: &str, bytes: &[u8], etag: Option<&str>) -> Result<Option<String>> {
        let (status, etag) = self.put_conditional_status(path, bytes, etag)?;
        if status == 412 { return Err("HTTP 412 Precondition Failed".to_owned()); }
        Ok(etag)
    }

    /// `put_conditional` with a 412 reported as `Ok((412, _))` instead of an error.
    pub fn put_conditional_status(&self, path: &str, bytes: &[u8], etag: Option<&str>) -> Result<(u16, Option<String>)> {
        let tag = match etag {
            None => return self.put_conditioned(path, bytes, Some(("If-None-Match", "*".to_owned()))),
            Some(tag) if tag.is_empty() => return Err("Conditional write needs a non-empty ETag".into()),
            Some(tag) => tag,
        };
        let known = *self.quoted_etag.lock().map_err(|e| e.to_string())?;
        let quoted = if known == Some(false) { false } else {
            let outcome = self.put_conditioned(path, bytes, Some(("If-Match", quote_etag(tag))))?;
            // A server that refuses the quoted form while it accepts the bare one gets the bare
            // form from now on. A real stale tag is still refused twice and changes nothing.
            if outcome.0 != 412 || known == Some(true) { return Ok(outcome); }
            false
        };
        let outcome = self.put_conditioned(path, bytes, Some(("If-Match", if quoted { quote_etag(tag) } else { tag.to_owned() })))?;
        // Only an accepted bare tag proves the form; a stale tag is refused in both forms.
        if !quoted && outcome.0 != 412 { *self.quoted_etag.lock().map_err(|e| e.to_string())? = Some(false); }
        Ok(outcome)
    }

    /// PUT with one raw condition header (`("If-Match", "\"abc\"")`) or none. Returns the status
    /// for 2xx and 412 so a probe can tell "rejected" from "accepted"; anything else is an error.
    pub fn put_conditioned(&self, path: &str, bytes: &[u8], condition: Option<(&str, String)>) -> Result<(u16, Option<String>)> {
        if bytes.len() as u64 > MAX_BYTES_BODY { return Err("Object exceeds the 8 MiB limit for conditional writes".into()); }
        let mut request = self.small(Method::PUT, path)?;
        if let Some((name, value)) = &condition { request = request.header(*name, value.as_str()); }
        let response = request.body(bytes.to_vec()).send().map_err(transport)?;
        let status = response.status();
        let etag = header_etag(response.headers());
        if status.as_u16() == 404 { self.forget_dirs(path); }
        match status.as_u16() {
            200 | 201 | 204 => Ok((status.as_u16(), etag)),
            412 => Ok((412, etag)),
            _ => Err(http_error(status, response.headers())),
        }
    }

    /// PUT of a local file without loading it into memory. No condition; 6 h bound like streams.
    pub fn put_file(&self, path: &str, source: &Path) -> Result<()> {
        let file = std::fs::File::open(source).map_err(|e| format!("Cannot read {}: {e}", source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "the file".into())))?;
        let request = self.request(Method::PUT, path)?.body(file);
        self.send(path, request, &[200, 201, 204], 1024 * 1024).map(|_| ())
    }

    pub fn delete(&self, path: &str) -> Result<()> {
        let request = self.small(Method::DELETE, path)?;
        self.send(path, request, &[200, 202, 204], 1024 * 1024).map(|_| ())
    }

    /// MKCOL every missing segment of `path`. A segment that already exists is accepted.
    pub fn ensure_dir(&self, path: &str) -> Result<()> {
        let path = normalize_path(path)?;
        if path.is_empty() { return self.test_read(""); }
        let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
        let mut current = String::new();
        if self.known_dirs.lock().map_err(|e| e.to_string())?.contains(&path) { return Ok(()); }
        let mut proven = vec![];
        for part in parts.iter() {
            current = format!("{current}/{part}");
            // Every level below a proven one is proven too; stop asking at the first unknown level.
            if self.known_dirs.lock().map_err(|e| e.to_string())?.contains(&current) { proven.push(current.clone()); continue; }
            let request = self.request(Method::from_bytes(b"MKCOL").expect("valid method"), &current)?;
            let request = request.timeout(SMALL_REQUEST_TIMEOUT);
            match self.send(&current, request, &[200, 201, 204], 1024 * 1024) {
                Ok(_) => {},
                // 405 = exists on most servers; prove it really is a readable collection.
                Err(e) if http_status(&e) == Some(405) => {
                    if !self.stat(&current)?.is_collection { return Err("WebDAV path exists but is not a folder".into()); }
                },
                Err(e) => return Err(e),
            }
            proven.push(current.clone());
        }
        self.known_dirs.lock().map_err(|e| e.to_string())?.extend(proven);
        Ok(())
    }

    /// Folder path of revision `sequence`: `base/{(seq-1)/65536}/{((seq-1)/256)%256}`.
    pub fn revision_path(base: &str, sequence: u64) -> Result<String> {
        if sequence == 0 { return Err("A revision sequence starts at 1".into()); }
        let index = sequence - 1;
        Ok(format!("{}/{}/{}/{}.json", normalize_path(base)?.trim_end_matches('/'), index / 65_536, (index / 256) % 256, sequence))
    }

    /// Writes one immutable revision file of at most 8 MiB. Call it only with bytes frozen for
    /// exactly this `sequence`; it never checks or replaces what is already stored.
    pub fn put_revision(&self, base: &str, sequence: u64, bytes: &[u8]) -> Result<()> {
        let path = Self::revision_path(base, sequence)?;
        let folder = path.rsplit_once('/').map(|(dir, _)| dir.to_owned()).ok_or("Invalid revision path")?;
        self.ensure_dir(&folder)?;
        if bytes.len() as u64 > MAX_BYTES_BODY { return Err("Revision exceeds the 8 MiB limit".into()); }
        // 404 = a folder vanished between the cached check and the PUT: prove it once more.
        match self.put_bytes(&path, bytes) {
            Err(e) if http_status(&e) == Some(404) => { self.ensure_dir(&folder)?; self.put_bytes(&path, bytes) },
            outcome => outcome,
        }
    }

    /// Newest revision under `base`: group folders in falling numeric order, then bucket
    /// folders, then `{seq}.json` files, returning the first body that parses as a JSON object.
    /// `Ok(None)` only when `base` does not exist (404). A listing that may be cut off at the
    /// server's per-request ceiling is an error, never a "latest" guessed from a partial list.
    /// Bounded: at most [`MAX_REVISION_LEVELS`] groups and buckets per group and
    /// [`MAX_REVISION_READS`] file bodies are tried, so a run of unreadable files cannot turn
    /// this into an unbounded scan.
    pub fn latest_revision(&self, base: &str) -> Result<Option<(u64, DavObject)>> {
        let base = normalize_path(base)?;
        if base.is_empty() { return Err("Revisions need a base folder".into()); }
        // Numeric name and path of the entries directly inside `folder`, newest first.
        let numeric = |entries: Vec<DavResource>, folder: &str| -> Result<Vec<(u64, String)>> {
            check_listing(entries.len(), folder)?;
            let mut items: Vec<(u64, String)> = vec![];
            for entry in entries {
                if let Some(mut name) = entry.path.strip_prefix(&format!("{folder}/")) {
                    if !entry.is_collection { name = name.strip_suffix(".json").unwrap_or(name); }
                    if !name.is_empty() && name.chars().all(|c| c.is_ascii_digit()) {
                        if let Ok(number) = name.parse::<u64>() { items.push((number, entry.path)); }
                    }
                }
            }
            items.sort_by(|a, b| b.0.cmp(&a.0));
            Ok(items)
        };
        let groups = match self.list_resources(&base) {
            Ok(entries) => numeric(entries.into_iter().filter(|e| e.is_collection).collect(), &base)?,
            // Nothing stored yet. Authentication and rate limits stay errors.
            Err(e) if http_status(&e) == Some(404) => return Ok(None),
            Err(e) => return Err(e),
        };
        let mut tried = 0usize;
        for (_, group) in groups.iter().take(MAX_REVISION_LEVELS) {
            let buckets = numeric(self.list_resources(group)?.into_iter().filter(|e| e.is_collection).collect(), group)?;
            for (_, bucket) in buckets.iter().take(MAX_REVISION_LEVELS) {
                let files = numeric(self.list_resources(bucket)?.into_iter().filter(|e| !e.is_collection).collect(), bucket)?;
                for (sequence, file) in files {
                    if tried == MAX_REVISION_READS { break; }
                    tried += 1;
                    let object = self.get_object(&file)?;
                    // Arrays, scalars and truncated bodies are not a revision; try the next one.
                    if matches!(serde_json::from_slice::<serde_json::Value>(&object.body), Ok(serde_json::Value::Object(_))) {
                        return Ok(Some((sequence, object)));
                    }
                }
            }
        }
        match tried {
            0 => Ok(None),
            MAX_REVISION_READS => Err(format!("No readable revision within the {tried} newest files under {base}").into()),
            _ => Err(format!("No readable revision: {tried} newest files under {base} are not JSON objects").into()),
        }
    }

    /// Writes a random test file into `path` and removes it again. Never touches other files.
    pub fn test_write(&self, path: &str) -> Result<()> {
        self.ensure_dir(path)?;
        let name = format!("{}/.pure-reader-test-{}", normalize_path(path)?.trim_end_matches('/'), uuid::Uuid::new_v4().simple());
        let result = self.put_bytes(&name, b"pure-reader connection test");
        let cleanup = self.request(Method::DELETE, &name).and_then(|r| self.send(&name, r, &[200, 202, 204], 1024 * 1024).map(|_| ()));
        result?;
        cleanup.map_err(|e| format!("{e} (the test file could not be removed)"))
    }

    pub fn open_stream(&self, path: &str) -> Result<DavStream> {
        let request = self.request(Method::GET, path)?;
        let response = request.send().map_err(transport)?;
        let status = response.status();
        if status.as_u16() != 200 {
            if status.as_u16() == 404 { self.forget_dirs(path); }
            return Err(http_error(status, response.headers()));
        }
        let total_bytes = response.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok());
        let etag = header_etag(response.headers());
        Ok(DavStream { total_bytes, etag, reader: Box::new(response) })
    }


    /// Proves conditional-write support on the real server with one fresh file under `root`:
    /// create with `If-None-Match: *`, read its ETag, expect 412 from a second create and from
    /// an update with the old tag, update with the right tag, expect 412 from the old tag again.
    /// Only the file this call created is ever written or removed. `root` must already exist.
    pub fn probe_conditions(&self, root: &str) -> Result<DavCapabilities> {
        let name = format!("{}/.pure-reader-probe-{}", normalize_path(root)?.trim_end_matches('/'), uuid::Uuid::new_v4().simple());
        let mut report = vec![];
        let outcome = self.probe_steps(root, &name, &mut report);
        // Cleanup always runs, also after a network error, and the removal is verified.
        let removed = match self.delete(&name) {
            Ok(()) => !matches!(self.stat(&name), Ok(_)),
            Err(e) if http_status(&e) == Some(404) => true,
            Err(_) => false,
        };
        report.push(format!("test_file_removed={removed}"));
        let mut capabilities = outcome.map_err(|e| format!("{e} [{}]", report.join(" ")))?;
        if !removed { report.push("cleanup failed: the probe file is still on the server".into()); }
        capabilities.report = report;
        Ok(capabilities)
    }

    fn probe_steps(&self, root: &str, name: &str, report: &mut Vec<String>) -> Result<DavCapabilities> {
        if !self.stat(root)?.is_collection {
            return Err("WebDAV path exists but is not a folder".into());
        }
        let first = b"pure-reader conditional write probe v1";
        let second = b"pure-reader conditional write probe v2";
        let none = Some(("If-None-Match", "*".to_owned()));
        let etag_of = |object: &DavObject| object.etag.clone().ok_or("The server returns no ETag on GET".to_owned());

        // 1. Create only when absent.
        let (created, put_etag) = self.put_conditioned(name, first, none.clone())?;
        report.push(format!("create_if_none_match={created}"));
        let object = self.get_object(name)?;
        report.push(format!("get_etag_present={}", object.etag.is_some()));
        let created_etag = etag_of(&object)?;
        report.push(format!("get_etag_not_weak={}", !created_etag.starts_with("W/")));
        report.push(format!("create_body_matches={}", object.body == first));
        report.push(format!("put_response_etag_equals_get={}", put_etag.as_ref() == Some(&created_etag)));

        // 2. The same create on the existing file must be refused.
        let (again, _) = self.put_conditioned(name, second, none)?;
        report.push(format!("second_create_status={again}"));
        let overwritten = self.get_object(name)?.body == second;
        report.push(format!("second_create_overwrote={overwritten}"));

        // 3. An update with a tag the server never issued must be refused.
        let (stale, _) = self.put_conditioned(name, second, Some(("If-Match", quote_etag("pure-reader-nonexistent-etag"))))?;
        report.push(format!("update_unknown_etag_status={stale}"));

        // 4. An update with the tag GET currently returns must be accepted and change the tag.
        let current = etag_of(&self.get_object(name)?)?;
        let (updated, stored) = self.put_conditioned(name, second, Some(("If-Match", quote_etag(&current))))?;
        report.push(format!("update_current_etag={updated}"));
        let after = self.get_object(name)?;
        let updated_etag = etag_of(&after)?;
        let changed = updated_etag != current;
        let consistent = stored.as_ref().map(|s| s == &updated_etag).unwrap_or(true);
        report.push(format!("update_body_matches={}", updated >= 200 && updated < 300 && after.body == second));
        report.push(format!("etag_changed_after_update={changed}"));
        report.push(format!("put_response_etag_consistent={consistent}"));

        // 5. The tag from before the update must no longer be accepted.
        let (old, _) = self.put_conditioned(name, first, Some(("If-Match", quote_etag(&current))))?;
        report.push(format!("update_old_etag_status={old}"));
        let final_ok = self.get_object(name)?.body == if old == 412 { second } else { first };

        let strong_etag = !updated_etag.starts_with("W/") && changed && consistent;
        let create_protected = again == 412 && !overwritten;
        let if_match_reliable = stale == 412 && updated < 300 && old == 412 && final_ok;
        report.push(format!("create_protected={create_protected} if_match_reliable={if_match_reliable}"));
        let conditional_write = create_protected && if_match_reliable && object.body == first;
        report.push(format!("conditional_write={conditional_write}"));
        report.push(format!("strong_etag={strong_etag}"));
        Ok(DavCapabilities { if_match_reliable, create_protected, conditional_write, strong_etag, report: Vec::new() })
    }
}

fn base64(input: &str, out: &mut Vec<u8>) {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for chunk in input.as_bytes().chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.extend_from_slice(&[TABLE[(n >> 18) as usize & 63], TABLE[(n >> 12) as usize & 63],
            if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] } else { b'=' }, if chunk.len() > 2 { TABLE[n as usize & 63] } else { b'=' }]);
    }
}
