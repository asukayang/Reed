//! Disposable local index. Only completed books are visible; interrupted batches are discarded.
use crate::{files::Result, store::Store};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

fn db(s: &Store) -> rusqlite::Result<Connection> {
    let db = Connection::open(s.root.join("fulltext-v1.sqlite"))?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS indexed(book TEXT PRIMARY KEY, stamp TEXT NOT NULL, done INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS parts(id INTEGER PRIMARY KEY,book TEXT NOT NULL,section INTEGER,label TEXT,raw TEXT,body TEXT,UNIQUE(book,section));
        CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(body,content='parts',content_rowid='id',tokenize='trigram case_sensitive 1');
        CREATE TRIGGER IF NOT EXISTS parts_ai AFTER INSERT ON parts BEGIN INSERT INTO terms(rowid,body) VALUES(new.id,new.body); END;
        CREATE TRIGGER IF NOT EXISTS parts_ad AFTER DELETE ON parts BEGIN INSERT INTO terms(terms,rowid,body) VALUES('delete',old.id,old.body); END;")?;
    Ok(db)
}
fn err(e: rusqlite::Error) -> String {
    e.to_string()
}

pub fn plan(s: &Store, ids: Vec<String>) -> Result<BTreeMap<String, String>> {
    let library = s.connection()?;
    let mut pending = BTreeMap::new();
    let mut stmt=library.prepare("SELECT content_hash || ':' || coalesce(text_encoding,'') FROM books WHERE id=? AND media_type='ebook' AND format IN ('txt','epub','pdf')").map_err(err)?;
    use rusqlite::OptionalExtension;
    for id in ids {
        if let Some(stamp) = stmt
            .query_row([&id], |r| r.get::<_, String>(0))
            .optional()
            .map_err(err)?
        {
            pending.insert(id, stamp);
        }
    }
    let mut conn = db(s).map_err(err)?;
    let tx = conn.transaction().map_err(err)?;
    let old = tx
        .prepare("SELECT book,stamp,done FROM indexed")
        .map_err(err)?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    for (book, stamp, done) in old {
        if done && pending.get(&book) == Some(&stamp) {
            pending.remove(&book);
            continue;
        }
        tx.execute("DELETE FROM parts WHERE book=?", [&book])
            .map_err(err)?;
        tx.execute("DELETE FROM indexed WHERE book=?", [&book])
            .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(pending)
}

#[derive(Deserialize)]
pub struct Part {
    section: u32,
    label: String,
    raw: String,
}
fn skip(c: char) -> bool {
    c.is_whitespace() || matches!(c, '\u{feff}' | '\u{ad}' | '\u{200b}')
}
fn fold(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !skip(c))
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub fn append(s: &Store, book: String, stamp: String, parts: Vec<Part>, done: bool) -> Result<()> {
    let mut conn = db(s).map_err(err)?;
    let tx = conn.transaction().map_err(err)?;
    tx.execute(
        "INSERT OR IGNORE INTO indexed VALUES(?,?,0)",
        params![book, stamp],
    )
    .map_err(err)?;
    {
        let mut stmt = tx
            .prepare("INSERT INTO parts(book,section,label,raw,body) VALUES(?,?,?,?,?)")
            .map_err(err)?;
        for p in parts {
            let body = fold(&p.raw);
            if !body.is_empty() {
                stmt.execute(params![book, p.section, p.label, p.raw, body])
                    .map_err(err)?;
            }
        }
    }
    if done {
        tx.execute(
            "UPDATE indexed SET done=1 WHERE book=? AND stamp=?",
            params![book, stamp],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)
}

#[derive(Serialize)]
pub struct Sample {
    section: u32,
    label: String,
    start: usize,
    before: String,
    matched: String,
    after: String,
}
#[derive(Serialize, Default)]
pub struct Matches {
    count: usize,
    samples: Vec<Sample>,
}
fn search(conn: &Connection, term: &str) -> rusqlite::Result<HashMap<String, Matches>> {
    let mut result = HashMap::<String, Matches>::new();
    if term.is_empty() {
        return Ok(result);
    }
    let (filter, value) = if term.chars().count() >= 3 {
        (
            "p.id IN (SELECT rowid FROM terms WHERE terms MATCH ?)",
            format!("\"{}\"", term.replace('"', "\"\"")),
        )
    } else {
        ("instr(p.body,?)>0", term.to_owned())
    };
    let mut stmt=conn.prepare(&format!("SELECT p.book,p.section,p.label,p.raw,p.body FROM parts p JOIN indexed i ON i.book=p.book WHERE i.done=1 AND {filter} ORDER BY p.book,p.section"))?;
    let mut rows = stmt.query([value])?;
    while let Some(row) = rows.next()? {
        let body: String = row.get(4)?;
        let hits = body.matches(term).count();
        if hits == 0 {
            continue;
        }
        let group = result.entry(row.get(0)?).or_default();
        group.count += hits;
        if group.samples.len() >= 3 {
            continue;
        }
        let raw: String = row.get(3)?;
        for (at, _) in body.match_indices(term).take(3 - group.samples.len()) {
            let mut iter = raw.char_indices().filter(|&(_, c)| !skip(c));
            let Some((from, first)) = iter.nth(body[..at].chars().count()) else {
                continue;
            };
            let (end, last) = iter
                .take(term.chars().count() - 1)
                .last()
                .unwrap_or((from, first));
            let to = end + last.len_utf8();
            group.samples.push(Sample {
                section: row.get(1)?,
                label: row.get(2)?,
                start: body[..at].encode_utf16().count(),
                before: raw[..from]
                    .chars()
                    .rev()
                    .take(32)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect(),
                matched: raw[from..to].to_owned(),
                after: raw[to..].chars().take(42).collect(),
            });
        }
    }
    Ok(result)
}
pub fn library(s: &Store, query: String) -> Result<HashMap<String, Matches>> {
    search(&db(s).map_err(err)?, &fold(&query)).map_err(err)
}
