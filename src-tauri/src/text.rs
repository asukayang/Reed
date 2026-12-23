use crate::{files::{hash_bytes, Result}, model::{TextChapter, TextIndex}};
use encoding_rs::{Encoding, BIG5, UTF_16BE, UTF_16LE};
use std::{fs, path::{Path,PathBuf}};

pub fn valid_encoding(encoding: &str) -> bool { matches!(encoding,"utf-8"|"gb18030"|"big5"|"utf-16le"|"utf-16be") }

fn strict_decode<'a>(bytes: &'a [u8], label: &str) -> Option<std::borrow::Cow<'a,str>> {
    Encoding::for_label(label.as_bytes())?.decode_without_bom_handling_and_without_replacement(bytes)
}

fn detect_encoding(bytes: &[u8]) -> &'static str {
    match Encoding::for_bom(bytes) {
        Some((e,_)) if e == UTF_16LE => return "utf-16le",
        Some((e,_)) if e == UTF_16BE => return "utf-16be",
        Some(_) => return "utf-8",
        None => {}
    }
    // Without a BOM require consistent zero bytes on one side of ASCII units.
    if bytes.len() % 2 == 0 {
        let mut zeros = [0,0];
        let mut line_breaks = [0,0];
        for pair in bytes.chunks_exact(2).take(4096) {
            for i in 0..2 {
                if pair[i] == 0 && matches!(pair[1-i],9|10|13|32..=126) { zeros[i]+=1; }
                if pair[i] == 0 && matches!(pair[1-i],10|13) { line_breaks[i]+=1; }
            }
        }
        // 一 (U+4E00) looks like a reversed ASCII unit. Aligned CR/LF is stronger evidence.
        if line_breaks[0] >= 2 && line_breaks[1] == 0 { return "utf-16be"; }
        if line_breaks[1] >= 2 && line_breaks[0] == 0 { return "utf-16le"; }
        if zeros[0] >= 2 && zeros[0] > 4*zeros[1] { return "utf-16be"; }
        if zeros[1] >= 2 && zeros[1] > 4*zeros[0] { return "utf-16le"; }
    }
    if std::str::from_utf8(bytes).is_ok() { return "utf-8"; }
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes,true);
    let (first,other) = if detector.guess(None,true) == BIG5 { ("big5","gb18030") } else { ("gb18030","big5") };
    // Only break short-sample ties when the alternative is ordinary Han text.
    if bytes.len() <= 128 {
        if let (Some(a),Some(b)) = (strict_decode(bytes,first),strict_decode(bytes,other)) {
            let unusual = a.chars().any(|c| matches!(c,'\u{3040}'..='\u{30ff}'|'\u{e000}'..='\u{f8ff}'|'\u{20000}'..='\u{323af}'));
            if unusual && b.chars().filter(|c| !c.is_ascii()).count() >= 2 &&
                b.chars().all(|c| c.is_ascii() || ('一'..='\u{9fff}').contains(&c)) { return other; }
        }
    }
    first
}

pub fn decode(bytes: &[u8], override_encoding: Option<&str>) -> Result<(String,String)> {
    if override_encoding.is_some_and(|s| !valid_encoding(s)) { return Err("Unsupported TXT encoding".into()); }
    let mut encoding = override_encoding.unwrap_or_else(|| detect_encoding(bytes));
    let mut text = strict_decode(bytes,encoding);
    if text.is_none() && override_encoding.is_none() && matches!(encoding,"big5"|"gb18030") {
        encoding = if encoding == "big5" { "gb18030" } else { "big5" };
        text = strict_decode(bytes,encoding);
    }
    let text = text.ok_or_else(||format!("TXT cannot be decoded as {encoding}"))?;
    Ok((encoding.to_owned(),text.strip_prefix('\u{feff}').unwrap_or(&text).replace("\r\n","\n").replace('\r',"\n")))
}

pub struct IndexedText { pub index: TextIndex, pub chapters: Vec<String> }

/// Translate by source byte boundary. Unlike re-encoding a Unicode prefix,
/// this also handles aliases in Big5 and a CRLF split across decoder calls.
pub fn remap_position(raw: &[u8], old: &str, offset: u64, new: &str) -> Result<u64> {
    use encoding_rs::{DecoderResult, Encoding};
    if !valid_encoding(old) || !valid_encoding(new) { return Err("Unsupported TXT encoding".into()); }
    if offset == 0 { return Ok(0); }
    let mut decoder = Encoding::for_label(old.as_bytes()).unwrap().new_decoder_without_bom_handling();
    let (mut units,mut pos,mut cr,mut start) = (0u64,0usize,false,true);
    let mut buf = [0u16; 4096];
    while pos < raw.len() && units < offset {
        let remaining = (offset-units).min(4096) as usize;
        let end = (pos + remaining.saturating_sub(4).max(1)).min(raw.len());
        let (status,read,written) = decoder.decode_to_utf16_without_replacement(&raw[pos..end],&mut buf,false);
        if matches!(status, DecoderResult::Malformed(..)) || read == 0 {
            return Err("Invalid original TXT encoding".into());
        }
        for &u in &buf[..written] {
            if !(start && u == 0xfeff || cr && u == 10) { units+=1; }
            cr = u == 13;
            start = false;
        }
        pos+=read;
    }
    if units < offset { return Err("TXT position is out of range".into()); }
    let lf: &[u8] = match old { "utf-16le" => &[10,0], "utf-16be" => &[0,10], _ => &[10] };
    if cr && raw[pos..].starts_with(lf) { pos+=lf.len(); }
    // A new multi-byte scalar can straddle the old byte boundary. Anchor
    // immediately before it. The manifest will validate the complete file.
    for end in (pos.saturating_sub(3)..=pos).rev() {
        if let Ok((_,text)) = decode(&raw[..end],Some(new)) {
            return Ok(text.encode_utf16().count() as u64);
        }
    }
    Err("无法保留该编码下的阅读位置".into())
}



pub fn index_text(text: &str, encoding: &str) -> IndexedText {
    let heading = regex::Regex::new(r"(?i)^(?:第[零〇一二三四五六七八九十百千万两0-9]+[章节卷回部篇]|chapter\s+[0-9ivxlcdm]+\b|(?:序章|序言|前言|楔子|尾声|后记)$)").unwrap();
    // Even a heading-free/very long single chapter is split into bounded chunks, at char boundaries.
    const MAX_UNITS: u64 = 64 * 1024;
    let mut bounds: Vec<(usize,u64,String)> = vec![(0,0,"正文".into())];
    let (mut byte,mut units) = (0,0);
    for line in text.split_inclusive('\n') {
        let title = line.trim();
        let is_heading = line.len() < 512 && heading.find(title).is_some_and(|m| {
            let tail = &title[m.end()..];
            tail.is_empty() || tail.starts_with(char::is_whitespace) || tail.starts_with(['：',':','、','—','-']) ||
                (tail.chars().count() <= 32 && !tail.contains(['。','，','；',',',';']) &&
                    !["里提到","中提到","的时候","的内容"].iter().any(|prefix| tail.starts_with(prefix)))
        });
        if is_heading {
            if byte == 0 { bounds[0].2 = line.trim().to_owned(); }
            else if bounds.last().map(|b|b.0) != Some(byte) { bounds.push((byte,units,line.trim().to_owned())); }
        }
        for c in line.chars() {
            if units - bounds.last().unwrap().1 >= MAX_UNITS {
                bounds.push((byte,units,"正文（续）".into()));
            }
            byte += c.len_utf8(); units += c.len_utf16() as u64;
        }
    }
    let mut chapters = vec![];
    let mut metadata = vec![];
    for (i,(start,offset,title)) in bounds.iter().enumerate() {
        let end_byte = bounds.get(i+1).map(|b|b.0).unwrap_or(text.len());
        let end = bounds.get(i+1).map(|b|b.1).unwrap_or(units);
        chapters.push(text[*start..end_byte].to_owned());
        metadata.push(TextChapter {title:title.clone(),utf16_start:*offset,utf16_end:end});
    }
    IndexedText { index:TextIndex { encoding:encoding.into(),text_version:1,total_utf16_units:units,chapters:metadata }, chapters }
}

pub fn cache_dir(root: &Path, hash: &str, encoding: &str) -> Result<PathBuf> {
    if !valid_encoding(encoding) { return Err("Unsupported TXT encoding".into()); }
    // Rebuild old chapter boundaries without changing normalized text or locator versions.
    Ok(root.join("text").join(hash.trim_start_matches("sha256:")).join("chapters-v2").join(encoding))
}

pub fn ensure_index(root: &Path, source: &Path, hash: &str, encoding: Option<&str>) -> Result<TextIndex> {
    if let Some(enc) = encoding {
        let path = cache_dir(root,hash,enc)?.join("index.json");
        if path.is_file() {
            return serde_json::from_slice(&fs::read(path).map_err(|e|e.to_string())?).map_err(|e|e.to_string());
        }
    }
    let raw = fs::read(source).map_err(|e|e.to_string())?;
    if format!("sha256:{}",hash_bytes(&raw)) != hash { return Err("TXT source changed; import the changed file as a new book".into()); }
    let (enc,text) = decode(&raw,encoding)?;
    let indexed = index_text(&text,&enc);
    let dir = cache_dir(root,hash,&enc)?;
    fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
    for (i,chapter) in indexed.chapters.iter().enumerate() {
        fs::write(dir.join(format!("{i}.txt")),chapter.as_bytes()).map_err(|e|e.to_string())?;
    }
    // Index is written last: interrupted writes are never treated as a completed cache.
    fs::write(dir.join("index.json"),serde_json::to_vec(&indexed.index).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    Ok(indexed.index)
}

pub fn validate_utf16_offset(chapter: &str, offset: u64) -> bool {
    let mut units = 0;
    for c in chapter.chars() { if units == offset { return true; } units += c.len_utf16() as u64; if units > offset { return false; } }
    units == offset
}
