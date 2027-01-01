mod connector_oauth;
mod session;
mod vault;

use tauri_plugin_opener::OpenerExt;

#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url = url::Url::parse(&url).map_err(|_| "invalid URL")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("invalid URL".into());
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| "could not open the browser".into())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            use tauri::Manager;
            app.manage(session::Auth::new(app.handle().clone())?);
            app.manage(connector_oauth::ConnectorReturn::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            session::remembered_account,
            session::resume_session,
            session::sign_in,
            session::sign_in_method,
            session::session_access,
            session::sign_out,
            session::vault_warning,
            session::forget_account,
            connector_oauth::prepare_connector_return,
            connector_oauth::wait_connector_return,
            connector_oauth::cancel_connector_return,
            open_external,
        ])
        .run(tauri::generate_context!())
        .expect("could not start kAI Desktop");
}
