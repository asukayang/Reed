use crate::{files::{self, Result}, store::Store, text};
use std::{fs, io::Cursor};

/// Pure binary resource response shared by the Tauri `respond` path and the mobile `pr_resource`.
/// Headers are a flat list; the Tauri wrapper re-encodes them, the C ABI serialises them to JSON.
pub struct HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Parsed and bounded PDF byte range. Shared by the Tauri handler and `pr_resource`; never
/// allocates the whole document.
fn pdf_range(store: &Store, path: &str, method: &str, range: Option<&str>) -> Result<HttpResponse> {
    use std::io::{Read, Seek, SeekFrom};
    let (id, entry) = path.trim_start_matches('/').split_once('/').ok_or("Missing PDF path")?;
    let stored = store.get(id)?;
    if stored.book.format != "pdf" || entry != "_document.pdf" { return Err("Not an imported PDF document".into()); }
    let source = store.source(&stored)?;
    let mut file = fs::File::open(source).map_err(|e| e.to_string())?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut headers: Vec<(String, String)> = vec![
        ("Content-Type".into(), "application/pdf".into()),
        ("Accept-Ranges".into(), "bytes".into()),
        ("Access-Control-Expose-Headers".into(), "Accept-Ranges, Content-Range, Content-Length".into()),
        ("Cache-Control".into(), "no-cache".into()),
    ];
    if let Some(range) = range {
        let parsed = (|| {
            let (start, end) = range.strip_prefix("bytes=")?.split_once('-')?;
            let start = start.parse::<u64>().ok()?;
            let end = if end.is_empty() { len.checked_sub(1)? } else { end.parse::<u64>().ok()?.min(len.checked_sub(1)?) };
            (start <= end && start < len).then_some((start, end))
        })();
        let Some((start, end)) = parsed else {
            headers.push(("Content-Range".into(), format!("bytes */{len}")));
            return Ok(HttpResponse { status: 416, headers, body: vec![] });
        };
        let size = end - start + 1;
        // The PDF transport requests bounded chunks. Reject oversized requests
        // instead of allocating the full document in the native resource server.
        if size > 4 * 1024 * 1024 {
            return Ok(HttpResponse { status: 413, headers, body: b"PDF range exceeds 4 MiB".to_vec() });
        }
        let bytes = if method == "HEAD" { vec![] } else {
            file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
            let mut bytes = vec![0; size as usize];
            file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
            bytes
        };
        headers.push(("Content-Range".into(), format!("bytes {start}-{end}/{len}")));
        headers.push(("Content-Length".into(), size.to_string()));
        return Ok(HttpResponse { status: 206, headers, body: bytes });
    }
    if method == "HEAD" {
        headers.push(("Content-Length".into(), len.to_string()));
        return Ok(HttpResponse { status: 200, headers, body: vec![] });
    }
    Err("PDF resources require a bounded byte Range".into())
}

pub struct Resource { pub bytes: Vec<u8>, pub content_type: String }

pub fn load(store:&Store, encoded_path:&str, query:Option<&str>)->Result<Resource> {
    let path=encoded_path.trim_start_matches('/');
    if let Some(name)=path.strip_prefix("_cloud-cover/") {
        let hash=name.strip_suffix(".jpg").ok_or("Invalid cloud cover")?;
        if hash.len()!=64 || !hash.bytes().all(|c|c.is_ascii_digit() || (b'a'..=b'f').contains(&c)){return Err("Invalid cloud cover identity".into());}
        let file=store.root.join("cloud-covers").join(name);
        if fs::metadata(&file).map_err(|e|e.to_string())?.len()>4*1024*1024{return Err("Cloud cover exceeds thumbnail limit".into());}
        let bytes=fs::read(file).map_err(|e|e.to_string())?;
        let content_type=match image::guess_format(&bytes).map_err(|e|e.to_string())? {
            image::ImageFormat::Jpeg=>"image/jpeg",image::ImageFormat::Png=>"image/png",_=>return Err("Unsupported cloud thumbnail".into()),
        };
        return Ok(Resource{bytes,content_type:content_type.into()});
    }
    let (book_id,encoded_entry)=path.split_once('/').ok_or("Missing book resource path")?;
    let stored=store.get(book_id)?;
    let source=store.source(&stored)?;
    let name=files::decode_entry(encoded_entry)?;
    if name.starts_with("_text/") {
        if stored.book.format!="txt" {return Err("Text resource requested from a non-TXT book".into());}
        let segments=name.split('/').collect::<Vec<_>>();
        if segments.len()!=3 || !text::valid_encoding(segments[1]) {return Err("Invalid TXT resource".into());}
        let index:usize=segments[2].parse().map_err(|_|"Invalid TXT chapter index")?;
        let hash=stored.book.content_hash.as_deref().ok_or("Book has no content hash")?;
        let metadata=text::ensure_index(&store.root,&source,hash,Some(segments[1]))?;
        if index>=metadata.chapters.len() {return Err("TXT chapter not found".into());}
        let bytes=fs::read(text::cache_dir(&store.root,hash,segments[1])?.join(format!("{index}.txt"))).map_err(|e|e.to_string())?;
        return Ok(Resource {bytes,content_type:"text/plain; charset=utf-8".into()});
    }
    if !stored.entries.iter().any(|e|e.name==name) {return Err("Entry not in the imported book".into());}
    let width=query.and_then(|q|q.split('&').find_map(|v|v.strip_prefix("width="))).map(|w|w.parse::<u32>().map_err(|_|"Invalid image width".to_owned())).transpose()?;
    if width.is_some_and(|w|w==0 || w>4096) {return Err("Image width must be in 1..4096".into());}
    let cache=width.filter(|_|files::is_image(&name)).map(|w| {
        let key=format!("{}:{name}:{w}",stored.book.content_hash.as_deref().unwrap_or(""));
        store.root.join("images").join(format!("{}.png",files::hash_bytes(key.as_bytes())))
    });
    if let Some(cache)=&cache {if cache.is_file() {return Ok(Resource {bytes:fs::read(cache).map_err(|e|e.to_string())?,content_type:"image/png".into()});}}
    // Bound simultaneous native thumbnail decodes, not only each decoder's
    // allocation. Keep the gate before reading/inflating the full source image.
    let _decode_gate=if cache.is_some() {Some(store.image_decode_gate.lock().map_err(|e|e.to_string())?)} else {None};
    if let Some(cache)=&cache {if cache.is_file() {return Ok(Resource {bytes:fs::read(cache).map_err(|e|e.to_string())?,content_type:"image/png".into()});}}
    let bytes=if stored.book.format=="folder" {fs::read(files::folder_entry(&source,&name)?).map_err(|e|e.to_string())?} else {files::read_archive_entry(&source,&name)?};
    if let (Some(width),Some(cache))=(width,cache) {
        let mut reader=image::ImageReader::new(Cursor::new(&bytes)).with_guessed_format().map_err(|e|e.to_string())?;
        // Bound a single decoded image as well as output width. Archive bytes are never decoded together.
        let mut limits=image::Limits::default();
        limits.max_alloc=Some(512 * 1024 * 1024);
        reader.limits(limits);
        let image=reader.decode().map_err(|e|e.to_string())?;
        let image=if image.width()>width {image.resize(width,u32::MAX,image::imageops::FilterType::Triangle)} else {image};
        let mut output=Cursor::new(Vec::new());
        image.write_to(&mut output,image::ImageFormat::Png).map_err(|e|e.to_string())?;
        let bytes=output.into_inner();
        fs::create_dir_all(cache.parent().unwrap()).map_err(|e|e.to_string())?;
        let temp=cache.with_extension(format!("{}.tmp",uuid::Uuid::new_v4()));
        fs::write(&temp,&bytes).map_err(|e|e.to_string())?;
        // Concurrent requests can race for the same immutable cache. Keep the winner.
        if let Err(e)=fs::rename(&temp,&cache) {let _=fs::remove_file(&temp);if !cache.is_file() {return Err(e.to_string());}}
        Ok(Resource {bytes,content_type:"image/png".into()})
    } else {Ok(Resource {content_type:files::mime(&name).into(),bytes})}
}

/// Mobile / native resource entry point. The host is already trusted, so there is no browser-origin
/// gate or CSP: the caller has already routed a scoped request (an imported book's own entry) here.
/// `path` is the encoded resource path without a leading slash; `range` is the raw `Range` header.
pub fn serve_mobile(store: &Store, method: &str, path: &str, query: Option<&str>, range: Option<&str>) -> HttpResponse {
    let method = method.to_ascii_uppercase();
    if method != "GET" && method != "HEAD" {
        return HttpResponse { status: 405, headers: vec![], body: b"Read-only book resource".to_vec() };
    }
    if path.trim_start_matches('/').ends_with("/_document.pdf") {
        return pdf_range(store, path, &method, range).unwrap_or_else(|message| HttpResponse { status: 404, headers: vec![], body: message.into_bytes() });
    }
    match load(store, path, query) {
        Ok(resource) => {
            let len = resource.bytes.len();
            let headers = vec![
                ("Content-Type".into(), resource.content_type),
                ("Content-Length".into(), len.to_string()),
                ("Cache-Control".into(), "no-cache".into()),
            ];
            let body = if method == "HEAD" { vec![] } else { resource.bytes };
            HttpResponse { status: 200, headers, body }
        },
        Err(message) => HttpResponse { status: 404, headers: vec![("Content-Type".into(), "text/plain; charset=utf-8".into())], body: message.into_bytes() },
    }
}

pub fn origin_allowed(origin:&str,dev:bool)->bool {
    matches!(origin,"http://tauri.localhost"|"https://tauri.localhost"|"tauri://localhost"|"http://reader.localhost")
        || (dev && matches!(origin,"http://localhost:8081"|"http://127.0.0.1:8081"))
}

// ------------------------------------------------------------------ Tauri-specific glue

#[cfg(not(feature = "mobile-core"))]
use tauri::http::{Request, Response};

#[cfg(not(feature = "mobile-core"))]
fn pdf_response(store:&Store,request:&Request<Vec<u8>>,response:tauri::http::response::Builder)->Result<Response<Vec<u8>>> {
    let path = request.uri().path().to_owned();
    let range = request.headers().get("Range").and_then(|v| v.to_str().ok()).map(str::to_owned);
    let method = request.method().to_string();
    let out = pdf_range(store, &path, &method, range.as_deref())?;
    let mut response = response;
    for (name, value) in &out.headers {
        let name = tauri::http::header::HeaderName::from_bytes(name.as_bytes()).map_err(|e| e.to_string())?;
        response = response.header(name, value.as_str());
    }
    Ok(response.status(out.status).body(out.body).unwrap())
}

#[cfg(not(feature = "mobile-core"))]
pub fn respond(store:&Store,request:Request<Vec<u8>>)->Response<Vec<u8>> {
    let origin=request.headers().get("Origin").and_then(|v|v.to_str().ok()).unwrap_or("http://tauri.localhost");
    let allowed=origin_allowed(origin,cfg!(debug_assertions));
    let cors=if allowed {origin} else {"http://tauri.localhost"};
    let mut response=Response::builder()
        .header("Access-Control-Allow-Origin",cors)
        .header("Access-Control-Allow-Methods","GET, HEAD, OPTIONS")
        .header("Access-Control-Allow-Headers","Content-Type, Range")
        .header("Vary","Origin")
        .header("X-Content-Type-Options","nosniff")
        .header("Content-Security-Policy","default-src 'none'; script-src 'none'; style-src 'unsafe-inline' http://reader.localhost; img-src data: blob: http://reader.localhost; font-src data: blob: http://reader.localhost; object-src 'none'; base-uri 'none'; sandbox allow-same-origin");
    if !allowed {return response.status(403).body(b"Origin not allowed".to_vec()).unwrap();}
    if request.method()=="OPTIONS" {return response.status(204).body(vec![]).unwrap();}
    if request.method()!="GET" && request.method()!="HEAD" {return response.status(405).body(b"Read-only book resource".to_vec()).unwrap();}
    if request.uri().path().ends_with("/_document.pdf") {
        return pdf_response(store,&request,response).unwrap_or_else(|message|Response::builder().status(404).body(message.into_bytes()).unwrap());
    }
    match load(store,request.uri().path(),request.uri().query()) {
        Ok(resource)=> {
            response=response.header("Content-Type",resource.content_type).header("Content-Length",resource.bytes.len().to_string()).header("Cache-Control","no-cache");
            response.status(200).body(if request.method()=="HEAD" {vec![]} else {resource.bytes}).unwrap()
        },
        Err(message)=>response.status(404).header("Content-Type","text/plain; charset=utf-8").body(message.into_bytes()).unwrap(),
    }
}
