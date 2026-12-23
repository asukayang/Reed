use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Book {
    pub id: String,
    pub content_hash: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub media_type: String,
    pub format: String,
    pub cover_path: Option<String>,
    pub series_id: Option<String>,
    pub volume_index: Option<f64>,
    pub added_at: String,
    pub last_read_at: Option<String>,
    pub progress: Option<LocalProgress>,
    pub byte_size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Locator {
    Epub { cfi: String },
    Pdf { #[serde(rename = "pageIndex")] page_index: u32 },
    Txt {
        #[serde(rename = "utf16Offset")]
        utf16_offset: u64,
        encoding: String,
        #[serde(rename = "textVersion")]
        text_version: u8,
    },
    Comic {
        #[serde(rename = "pageIndex")]
        page_index: usize,
        #[serde(rename = "pageName")]
        page_name: String,
        #[serde(rename = "withinPage")]
        within_page: f64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProgress {
    pub book_id: String,
    pub locator: Locator,
    pub percentage: f64,
    pub updated_at: String,
    pub sequence: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub book_id: String,
    pub locator: Locator,
    pub excerpt: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub page_index: usize,
    pub entry_name: String,
    pub compressed_bytes: Option<u64>,
    pub uncompressed_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epub_spine_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextChapter {
    pub title: String,
    pub utf16_start: u64,
    pub utf16_end: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextIndex {
    pub encoding: String,
    pub text_version: u8,
    pub total_utf16_units: u64,
    pub chapters: Vec<TextChapter>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderManifest {
    pub book: Book,
    pub resource_base_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entries: Option<Vec<Entry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<Vec<Page>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_index: Option<TextIndex>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comic_direction: Option<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct ImportReport {
    pub imported: Vec<Book>,
    pub errors: Vec<ImportError>,
}

#[derive(Debug, Serialize)]
pub struct ImportError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct StoredBook {
    pub book: Book,
    pub paths: Vec<String>,
    pub cover_entry: Option<String>,
    pub entries: Vec<Entry>,
    pub pages: Vec<Page>,
    pub text_encoding: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReaderSettings {
    pub theme: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_appearance: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follow_system_theme: Option<bool>,
    pub font_family: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_bold: Option<bool>,
    pub font_size: f64,
    pub line_height: f64,
    pub layout: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_mode: Option<String>,
    pub comic_mode: String,
    pub comic_direction: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comic_direction_overrides: Option<std::collections::HashMap<String,String>>,
}
