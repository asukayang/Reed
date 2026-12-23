use crate::model::{Entry, Page};
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use sha2::{Digest, Sha256};
use std::{cmp::Ordering, fs::{self, File}, io::{BufReader, Cursor, Read}, path::{Component, Path, PathBuf}};

pub type Result<T> = std::result::Result<T, String>;

pub fn hash_file(path: &Path) -> Result<String> {
    let mut file = BufReader::new(File::open(path).map_err(|e| e.to_string())?);
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        let len = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if len == 0 { break; }
        hash.update(&buffer[..len]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub fn hash_bytes(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }

// Rust strings compare UTF-8 bytes, whose ordering is Unicode scalar/code-point ordering.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let aa = a.as_bytes();
    let bb = b.as_bytes();
    let (mut i, mut j) = (0, 0);
    while i < aa.len() && j < bb.len() {
        if aa[i].is_ascii_digit() && bb[j].is_ascii_digit() {
            let (start_i, start_j) = (i, j);
            while i < aa.len() && aa[i].is_ascii_digit() { i += 1; }
            while j < bb.len() && bb[j].is_ascii_digit() { j += 1; }
            let left = a[start_i..i].trim_start_matches('0');
            let right = b[start_j..j].trim_start_matches('0');
            let cmp = left.len().cmp(&right.len()).then_with(|| left.cmp(right));
            if cmp != Ordering::Equal { return cmp; }
        } else {
            // Comparing one UTF-8 byte at a time preserves scalar ordering, including > U+FFFF.
            let cmp = aa[i].cmp(&bb[j]);
            if cmp != Ordering::Equal { return cmp; }
            i += 1; j += 1;
        }
    }
    (aa.len() - i).cmp(&(bb.len() - j)).then_with(|| a.cmp(b))
}

pub fn is_image(name: &str) -> bool {
    matches!(Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg" | "webp")
}

pub fn visible_name(name: &str) -> bool {
    !name.split(['/', '\\']).any(|part| part.starts_with('.') || part == "__MACOSX" || part.eq_ignore_ascii_case("thumbs.db"))
}

pub fn safe_entry(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('/') && !name.contains('\\') && !name.contains(':') && !name.contains('\0')
        && name.split('/').all(|p| !p.is_empty() && p != "." && p != "..")
}

pub fn resource_base(id: &str) -> String { format!("http://reader.localhost/{id}/") }
pub fn encoded_entry(name: &str) -> String {
    name.split('/').map(|s| utf8_percent_encode(s, NON_ALPHANUMERIC).to_string()).collect::<Vec<_>>().join("/")
}
pub fn resource_url(id: &str, name: &str) -> String { format!("{}{}", resource_base(id), encoded_entry(name)) }
pub fn decode_entry(encoded: &str) -> Result<String> {
    let decoded = encoded.split('/').map(|s| percent_decode_str(s).decode_utf8().map(|v| v.into_owned()).map_err(|e| e.to_string())).collect::<Result<Vec<_>>>()?;
    if decoded.iter().any(|s| s.contains('/') || s.contains('\\')) { return Err("Invalid encoded path segment".into()); }
    let name = decoded.join("/");
    if !safe_entry(&name) { return Err("Invalid resource entry".into()); }
    Ok(name)
}

pub fn image_dimensions(bytes: &[u8]) -> Option<(u32,u32)> {
    image::ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?.into_dimensions().ok()
}

pub fn folder_images(root: &Path) -> Result<Vec<(String, PathBuf)>> {
    fn visit(root: &Path, dir: &Path, out: &mut Vec<(String,PathBuf)>) -> Result<()> {
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let ty = entry.file_type().map_err(|e| e.to_string())?;
            if ty.is_symlink() { continue; }
            let path = entry.path();
            let name = path.strip_prefix(root).map_err(|e| e.to_string())?.components().map(|p| p.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            if !visible_name(&name) { continue; }
            if ty.is_dir() { visit(root, &path, out)?; }
            else if ty.is_file() && is_image(&name) { out.push((name,path)); }
        }
        Ok(())
    }
    let mut images = vec![];
    visit(root, root, &mut images)?;
    images.sort_by(|a,b| natural_cmp(&a.0,&b.0));
    Ok(images)
}

pub fn folder_hash(root: &Path) -> Result<(String,u64,Vec<Page>)> {
    let images = folder_images(root)?;
    if images.is_empty() { return Err("Folder contains no supported PNG/JPEG/WebP pages".into()); }
    let mut manifest = Vec::new();
    let mut pages = Vec::new();
    let mut total = 0;
    for (index,(name,path)) in images.iter().enumerate() {
        let len = fs::metadata(path).map_err(|e| e.to_string())?.len();
        total += len;
        manifest.push((name.clone(),len,hash_file(path)?));
        let dims = image::ImageReader::open(path).ok().and_then(|i| i.with_guessed_format().ok()).and_then(|i| i.into_dimensions().ok());
        pages.push(Page { page_index:index, entry_name:name.clone(), compressed_bytes:None, uncompressed_bytes:len, width:dims.map(|d|d.0), height:dims.map(|d|d.1), epub_spine_index:None });
    }
    let json = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    Ok((hash_bytes(&json),total,pages))
}

pub fn archive_index(path: &Path, comic: bool) -> Result<(Vec<Entry>,Vec<Page>)> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut entries = vec![];
    let mut pages = vec![];
    let mut seen = std::collections::HashSet::new();
    for i in 0..zip.len() {
        let mut item = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = item.name().to_owned();
        if item.is_dir() { continue; }
        if !safe_entry(&name) { continue; }
        if !seen.insert(name.clone()) { return Err(format!("Duplicate archive entry: {name}")); }
        entries.push(Entry {name:name.clone(),size:item.size()});
        if comic && is_image(&name) && visible_name(&name) {
            let compressed = item.compressed_size();
            let size = item.size();
            // Read only a bounded image-header prefix; do not inflate every full page to index it.
            let mut prefix = vec![];
            item.by_ref().take(256 * 1024).read_to_end(&mut prefix).map_err(|e| e.to_string())?;
            let dims = image_dimensions(&prefix);
            if dims.is_none() { return Err(format!("Unreadable/unsupported image page: {name}")); }
            pages.push(Page { page_index:0, entry_name:name, compressed_bytes:Some(compressed), uncompressed_bytes:size, width:dims.map(|d|d.0), height:dims.map(|d|d.1), epub_spine_index:None });
        }
    }
    pages.sort_by(|a,b| natural_cmp(&a.entry_name,&b.entry_name));
    for (i,page) in pages.iter_mut().enumerate() { page.page_index = i; }
    if comic && pages.is_empty() { return Err("Archive contains no supported PNG/JPEG/WebP pages".into()); }
    Ok((entries,pages))
}

pub fn read_archive_entry(path: &Path, name: &str) -> Result<Vec<u8>> {
    if !safe_entry(name) { return Err("Invalid archive entry".into()); }
    let mut archive = zip::ZipArchive::new(File::open(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let mut item = archive.by_name(name).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    item.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

pub fn folder_entry(root: &Path, name: &str) -> Result<PathBuf> {
    if !safe_entry(name) { return Err("Invalid folder entry".into()); }
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let path = fs::canonicalize(root.join(name)).map_err(|e| e.to_string())?;
    if !path.starts_with(&root) || !path.is_file() { return Err("Resource is not inside the imported folder".into()); }
    Ok(path)
}

pub(crate) fn epub_xml(bytes: &[u8]) -> Result<std::borrow::Cow<'_,str>> {
    use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
    let (encoding, skip) = Encoding::for_bom(bytes).unwrap_or_else(|| {
        let enc = match bytes {
            [0, b'<', ..] => UTF_16BE,
            [b'<', 0, ..] => UTF_16LE,
            _ => {
                let header = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]);
                let label = header.trim_start().strip_prefix("<?xml")
                    .and_then(|s| s.split('>').next()?.split_once("encoding"))
                    .and_then(|(_,value)| value.trim_start().strip_prefix('='))
                    .and_then(|s| s.trim_start().split(['\'', '"']).nth(1));
                label.and_then(|s| Encoding::for_label(s.as_bytes()))
                    .filter(|e| *e != UTF_16BE && *e != UTF_16LE).unwrap_or(UTF_8)
            }
        };
        (enc,0)
    });
    encoding.decode_without_bom_handling_and_without_replacement(&bytes[skip..])
        .or_else(|| UTF_8.decode_without_bom_handling_and_without_replacement(&bytes[skip..]))
        .ok_or_else(|| "Invalid EPUB XML encoding".into())
}

pub fn epub_metadata(path: &Path) -> Result<(Option<String>,Option<String>,Option<String>)> {
    let container = read_archive_entry(path,"META-INF/container.xml")?;
    let container = epub_xml(&container)?;
    let doc = roxmltree::Document::parse(&container).map_err(|e| e.to_string())?;
    let opf = doc.descendants().find(|n| n.has_tag_name("rootfile")).and_then(|n| n.attribute("full-path")).ok_or("EPUB container has no rootfile")?;
    let opf_bytes = read_archive_entry(path,opf)?;
    let text = epub_xml(&opf_bytes)?;
    let package = roxmltree::Document::parse_with_options(&text,roxmltree::ParsingOptions {allow_dtd:true,..Default::default()}).map_err(|e| e.to_string())?;
    let title = package.descendants().find(|n| n.is_element() && n.tag_name().name() == "title").and_then(|n| n.text()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    let authors = package.descendants().filter(|n| n.is_element() && n.tag_name().name() == "creator").filter_map(|n| n.text()).map(str::trim).filter(|s| !s.is_empty()).collect::<Vec<_>>();
    let author = (!authors.is_empty()).then(|| authors.join(", "));
    let cover_id = package.descendants().find(|n| n.has_tag_name("meta") && n.attribute("name") == Some("cover")).and_then(|n| n.attribute("content"));
    let cover_item = package.descendants().find(|n| n.has_tag_name("item") && (n.attribute("properties").unwrap_or("").split_whitespace().any(|p| p == "cover-image") || (cover_id.is_some() && n.attribute("id") == cover_id)));
    let cover = cover_item.and_then(|n| n.attribute("href")).and_then(|href| resolve_href(opf,href).ok());
    Ok((title,author,cover))
}

pub(crate) fn resolve_href(opf: &str, href: &str) -> Result<String> {
    let href = percent_decode_str(href.split('#').next().unwrap_or(href)).decode_utf8().map_err(|e|e.to_string())?;
    let mut parts: Vec<String> = opf.split('/').map(str::to_owned).collect();
    parts.pop();
    for part in href.split('/') {
        match part { "." | "" => {}, ".." => { parts.pop().ok_or("EPUB cover outside archive")?; }, _ => parts.push(part.to_owned()) }
    }
    let name = parts.join("/");
    if safe_entry(&name) { Ok(name) } else { Err("Invalid EPUB cover path".into()) }
}

pub fn format_for(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() { "epub"=>Some("epub"), "txt"=>Some("txt"), "pdf"=>Some("pdf"), "cbz"|"zip"=>Some("cbz"), _=>None }
}

pub fn normalized_source(path: &Path) -> Result<PathBuf> {
    let path = fs::canonicalize(path).map_err(|e|e.to_string())?;
    if path.components().any(|c| matches!(c, Component::ParentDir)) { return Err("Invalid source path".into()); }
    Ok(path)
}

pub fn mime(name: &str) -> &'static str {
    match Path::new(name).extension().and_then(|e|e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "png"=>"image/png", "jpg"|"jpeg"=>"image/jpeg", "webp"=>"image/webp", "svg"=>"image/svg+xml", "xhtml"|"html"|"htm"=>"application/xhtml+xml", "css"=>"text/css", "xml"|"opf"|"ncx"=>"application/xml", "woff"=>"font/woff", "woff2"=>"font/woff2", "ttf"=>"font/ttf", "otf"=>"font/otf", "txt"=>"text/plain; charset=utf-8", _=>"application/octet-stream"
    }
}
