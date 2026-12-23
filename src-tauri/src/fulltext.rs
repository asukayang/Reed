use crate::{
    blocking,
    files::Result,
    fulltext_index::{self, Matches, Part},
    Backend,
};
use std::collections::{BTreeMap, HashMap};
use tauri::State;

#[tauri::command]
pub async fn search_plan(
    state: State<'_, Backend>,
    ids: Vec<String>,
) -> Result<BTreeMap<String, String>> {
    blocking(state.inner().clone(), move |s| fulltext_index::plan(s, ids)).await
}

#[tauri::command]
pub async fn search_append(
    state: State<'_, Backend>,
    book: String,
    stamp: String,
    parts: Vec<Part>,
    done: bool,
) -> Result<()> {
    blocking(state.inner().clone(), move |s| {
        fulltext_index::append(s, book, stamp, parts, done)
    })
    .await
}

#[tauri::command]
pub async fn search_library(
    state: State<'_, Backend>,
    query: String,
) -> Result<HashMap<String, Matches>> {
    blocking(state.inner().clone(), move |s| {
        fulltext_index::library(s, query)
    })
    .await
}
