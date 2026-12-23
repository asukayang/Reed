use crate::{files::Result, Backend};
use serde::Serialize;
#[cfg(windows)]
use std::{sync::{Arc, Mutex}, time::Duration};
use tauri::{AppHandle, State};

#[derive(Default)]
pub(crate) struct UpdateState {
    #[cfg(windows)]
    pending: Mutex<Option<(Arc<tauri_plugin_updater::Update>, Option<Vec<u8>>)>>,
}

#[derive(Serialize)]
pub(crate) struct UpdateInfo { version: String, notes: Option<String> }

#[cfg(windows)]
fn loopback_origin(identifier: &str) -> Option<&'static str> {
    match identifier {
        "com.purereader.update-test" => Some("http://127.0.0.1:8746"),
        "com.purereader.desktop" => Some("http://127.0.0.1:8747"),
        _ => None,
    }
}

#[cfg(windows)]
fn source_matches(url: &url::Url, loopback: Option<&str>) -> bool {
    match loopback {
        Some(origin) => url.origin().ascii_serialization() == origin,
        None => url.scheme() == "https",
    }
}

#[cfg(windows)]
fn configured_source(app: &AppHandle) -> Result<Option<&'static str>> {
    let config = app.config().plugins.0.get("updater").ok_or("尚未配置更新源")?;
    let endpoints = config.get("endpoints").and_then(|v| v.as_array()).filter(|v| !v.is_empty()).ok_or("尚未配置更新源")?;
    let loopback = if config.get("dangerousInsecureTransportProtocol").and_then(|v| v.as_bool()) == Some(true) {
        let origin = loopback_origin(&app.config().identifier).ok_or("本机更新仅用于已知的 Pure Reader 安装")?;
        if config.get("requireSignedVersion").and_then(|v| v.as_bool()) != Some(true) {
            return Err("本机更新必须校验安装包的签名版本".into());
        }
        Some(origin)
    } else { None };
    for endpoint in endpoints {
        let url = url::Url::parse(endpoint.as_str().ok_or("更新源地址无效")?).map_err(|_| "更新源地址无效")?;
        if !source_matches(&url, loopback) {
            return Err("更新源必须使用 HTTPS，或对应版本的本机更新地址".into());
        }
    }
    Ok(loopback)
}

#[cfg(windows)]
pub(crate) fn setup(app: &tauri::App) -> Result<()> {
    if app.config().plugins.0.contains_key("updater") {
        configured_source(app.handle())?;
        app.handle().plugin(tauri_plugin_updater::Builder::new().build()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn app_update_available(app: AppHandle) -> bool {
    #[cfg(windows)] { configured_source(&app).is_ok() }
    #[cfg(not(windows))] { let _ = app; false }
}

#[tauri::command]
pub(crate) async fn check_app_update(app: AppHandle, state: State<'_, UpdateState>) -> Result<Option<UpdateInfo>> {
    #[cfg(windows)] {
        use tauri_plugin_updater::UpdaterExt;
        let loopback = configured_source(&app)?;
        *state.pending.lock().map_err(|e| e.to_string())? = None;
        let mut builder = app.updater_builder().timeout(Duration::from_secs(30));
        if loopback.is_some() {
            builder = builder.no_proxy().configure_client(|client| client.redirect(updater_http::redirect::Policy::none()));
        }
        let update = builder.build().map_err(|e| e.to_string())?.check().await.map_err(|e| match loopback {
            Some(origin) => format!("无法读取本机更新，请先启动 {origin} 的更新服务。\n{e}"),
            None => format!("检查更新失败：{e}"),
        })?;
        let Some(update) = update else { return Ok(None); };
        let url = &update.download_url;
        if !source_matches(url, loopback) { return Err("更新包地址与当前更新源不匹配".into()); }
        let info = UpdateInfo { version: update.version.clone(), notes: update.body.clone() };
        *state.pending.lock().map_err(|e| e.to_string())? = Some((Arc::new(update), None));
        Ok(Some(info))
    }
    #[cfg(not(windows))] { let _ = (app, state); Err("此更新功能仅用于 Windows".into()) }
}

#[tauri::command]
pub(crate) async fn download_app_update(state: State<'_, UpdateState>, version: String) -> Result<()> {
    #[cfg(windows)] {
        let update = state.pending.lock().map_err(|e| e.to_string())?.as_ref().filter(|(u,_)| u.version == version).map(|(u,_)| u.clone()).ok_or("请重新检查更新")?;
        let bytes = update.download(|_,_| {}, || {}).await.map_err(|e| format!("下载或校验更新失败：{e}"))?;
        let mut pending = state.pending.lock().map_err(|e| e.to_string())?;
        let entry = pending.as_mut().filter(|(u,_)| Arc::ptr_eq(u, &update)).ok_or("更新已变化，请重新检查")?;
        entry.1 = Some(bytes);
        Ok(())
    }
    #[cfg(not(windows))] { let _ = (state, version); Err("此更新功能仅用于 Windows".into()) }
}

#[tauri::command]
pub(crate) async fn install_app_update(state: State<'_, UpdateState>, store: State<'_, Backend>, version: String) -> Result<()> {
    #[cfg(windows)] {
        let mut pending = state.pending.lock().map_err(|e| e.to_string())?;
        let (update, bytes) = pending.as_mut().filter(|(u,_)| u.version == version).ok_or("请重新检查更新")?;
        let bytes = bytes.as_ref().ok_or("请先下载并校验更新")?;
        // The Windows updater exits the process itself. No new book transfer can
        // begin between this check and exit; retry is possible if launch fails.
        let _gate = store.book_transfer_gate.try_write().map_err(|_| "正在传输书籍，请完成后再安装更新")?;
        update.install(bytes).map_err(|e| format!("安装更新失败：{e}"))
    }
    #[cfg(not(windows))] { let _ = (state, store, version); Err("此更新功能仅用于 Windows".into()) }
}
