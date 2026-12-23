//! Conservative single-image fixed-layout EPUB indexing. No extraction or external DTD access.
use crate::{files::{self, Result}, model::{Locator, Page}};
use std::{collections::HashMap, fs::File, io::Read, path::Path};
use zip::ZipArchive;

pub struct ComicIndex {
    pub pages: Vec<Page>,
    pub direction: Option<String>,
    spine_step: usize,
    spine_ids: Vec<Vec<String>>,
}

fn xml(text: &str) -> Result<roxmltree::Document<'_>> {
    // roxmltree parses declarations/internal entities only; it never fetches SYSTEM DTDs.
    roxmltree::Document::parse_with_options(text, roxmltree::ParsingOptions { allow_dtd:true, ..Default::default() }).map_err(|e|e.to_string())
}

fn read_text(zip: &mut ZipArchive<File>, name: &str) -> Result<String> {
    if !files::safe_entry(name) {return Err("Invalid EPUB entry".into());}
    let item=zip.by_name(name).map_err(|e|e.to_string())?;
    if item.size()>2*1024*1024 {return Err("EPUB XML exceeds indexing limit".into());}
    let mut bytes=Vec::new();item.take(2*1024*1024+1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
    Ok(files::epub_xml(&bytes)?.into_owned())
}

fn package_text(zip: &mut ZipArchive<File>) -> Result<(String,String)> {
    let text=read_text(zip,"META-INF/container.xml")?;
    let doc=xml(&text)?;
    let opf=doc.descendants().find(|n|n.has_tag_name("rootfile")).and_then(|n|n.attribute("full-path")).ok_or("EPUB container has no rootfile")?.to_owned();
    let text=read_text(zip,&opf)?;
    Ok((opf,text))
}

fn direction(doc: &roxmltree::Document<'_>) -> Option<String> {
    doc.descendants().find(|n|n.has_tag_name("spine")).and_then(|n|n.attribute("page-progression-direction")).filter(|v|matches!(*v,"rtl"|"ltr")).map(str::to_owned)
}

pub fn reading_direction(path:&Path)->Option<String> {
    let mut zip=ZipArchive::new(File::open(path).ok()?).ok()?;
    let (_,text)=package_text(&mut zip).ok()?;
    direction(&xml(&text).ok()?)
}

// Any unsupported/mixed layout stays in the normal EPUB reader, including declared comics.
pub fn inspect(path:&Path)->Option<ComicIndex> { inspect_inner(path).ok().flatten() }

fn inspect_inner(path:&Path)->Result<Option<ComicIndex>> {
    let mut zip=ZipArchive::new(File::open(path).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    let (opf,text)=package_text(&mut zip)?;
    let doc=xml(&text)?;
    let declared=doc.descendants().filter(|n|n.has_tag_name("meta")).any(|n| {
        let key=n.attribute("property").or_else(||n.attribute("name")).unwrap_or("");
        let value=n.attribute("content").or_else(||n.text()).unwrap_or("").trim();
        matches!((key,value),("book-type","comic")|("rendition:layout","pre-paginated")|("fixed-layout","true"))
    });
    if !declared {return Ok(None);}
    let manifest=doc.descendants().find(|n|n.has_tag_name("manifest")).ok_or("No manifest")?;
    let items:HashMap<_,_>=manifest.children().filter(|n|n.has_tag_name("item")).filter_map(|n|Some((n.attribute("id")?,n))).collect();
    let spine=doc.descendants().find(|n|n.has_tag_name("spine")).ok_or("No spine")?;
    let spine_step=(spine.parent().ok_or("No package")?.children().filter(|n|n.is_element()).position(|n|n==spine).ok_or("No spine position")?+1)*2;
    let mut pages=vec![];
    let mut spine_ids=vec![];
    for (ordinal,itemref) in spine.children().filter(|n|n.has_tag_name("itemref")).enumerate() {
        let idref=itemref.attribute("idref").ok_or("No spine idref")?;
        spine_ids.push([Some(idref),itemref.attribute("id")].into_iter().flatten().map(str::to_owned).collect());
        if itemref.attribute("linear")==Some("no") {continue;}
        let item=items.get(idref).ok_or("Spine item missing")?;
        let entry=files::resolve_href(&opf,item.attribute("href").ok_or("No spine href")?)?;
        let media=item.attribute("media-type").unwrap_or("");
        let image_name=if media.starts_with("image/") && files::is_image(&entry) {entry} else {
            if !matches!(media,"application/xhtml+xml"|"image/svg+xml") {return Ok(None);}
            let page_text=read_text(&mut zip,&entry)?;
            let page=xml(&page_text)?;
            let body=page.descendants().find(|n|n.has_tag_name("body")).or_else(||page.root_element().has_tag_name(("http://www.w3.org/2000/svg","svg")).then(||page.root_element())).ok_or("No image page body")?;
            let mut image=None;
            for node in body.descendants() {
                if node.is_text() && node.text().is_some_and(|t|!t.trim().is_empty()) {return Ok(None);}
                if !node.is_element() {continue;}
                match node.tag_name().name() {
                    "img" | "image" => {
                        if image.is_some() {return Ok(None);}
                        let href=if node.tag_name().name()=="img" {node.attribute("src")} else {node.attribute("href").or_else(||node.attribute(("http://www.w3.org/1999/xlink","href")))};
                        image=Some(files::resolve_href(&entry,href.ok_or("No image source")?)?);
                    },
                    "body"|"div"|"span"|"p"|"section"|"figure"|"a"|"center"|"svg"|"g"=>{},
                    _=>return Ok(None),
                }
            }
            image.ok_or("Image page has no image")?
        };
        if !files::is_image(&image_name) {return Ok(None);}
        let mut image=zip.by_name(&image_name).map_err(|e|e.to_string())?;
        let (compressed,size)=(image.compressed_size(),image.size());
        let mut prefix=vec![];image.by_ref().take(256*1024).read_to_end(&mut prefix).map_err(|e|e.to_string())?;
        let (width,height)=files::image_dimensions(&prefix).ok_or("Unreadable EPUB page")?;
        pages.push(Page {page_index:pages.len(),entry_name:image_name,compressed_bytes:Some(compressed),uncompressed_bytes:size,width:Some(width),height:Some(height),epub_spine_index:Some(ordinal)});
    }
    Ok((!pages.is_empty()).then(||ComicIndex {pages,direction:direction(&doc),spine_step,spine_ids}))
}

impl ComicIndex {
    pub fn convert_locator(&self,locator:&Locator)->Option<Locator> {
        let Locator::Epub {cfi}=locator else {return Some(locator.clone());};
        // Accept only an unambiguous package path. Keep unresolved/range CFIs in the EPUB reader.
        if cfi.contains(',') || cfi.matches('!').count()>1 {return None;}
        // Foliate's fixed-layout view saves the package CFI alone (no range/!).
        let inner=cfi.strip_prefix("epubcfi(")?.strip_suffix(')')?;
        let package=inner.split('!').next()?;
        let mut steps=package.strip_prefix('/')?.split('/');
        if steps.next()?.parse::<usize>().ok()?!=self.spine_step {return None;}
        let step=steps.next()?;
        if steps.next().is_some() {return None;}
        let (number,assertion)=if let Some((number,assertion))=step.split_once('[') {(number,Some(assertion.strip_suffix(']')?))} else {(step,None)};
        let number=number.parse::<usize>().ok()?;
        if number<2 || number%2!=0 {return None;}
        let ordinal=number/2-1;
        let ids=self.spine_ids.get(ordinal)?;
        if assertion.is_some_and(|id|!ids.iter().any(|v|v==id)) {return None;}
        let page=self.pages.iter().find(|p|p.epub_spine_index==Some(ordinal))?;
        Some(Locator::Comic {page_index:page.page_index,page_name:page.entry_name.clone(),within_page:0.0})
    }
}
