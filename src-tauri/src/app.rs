//! The desktop app: the window, and the actions that need more than the database.
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent, ipc::Response,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::db::{Result, text};
use crate::drive::{self, Drive, FOLDER_KEY};
use crate::engine::Engine;
use crate::{accounts, pdf, validate};

const SCHEDULE: &str = "0 */6 * * *";

struct App {
    engine: Mutex<Engine>,
    drive: Drive,
    /// A downloaded, verified update waiting to be installed.
    update: Mutex<Option<(Update, Vec<u8>)>>,
    last_pdf: Mutex<Option<PathBuf>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The old app's data folder, so an upgrade finds everything. PLANNER_DATA_DIR overrides it for tests.
fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    match std::env::var_os("PLANNER_DATA_DIR") {
        Some(dir) => Ok(dir.into()),
        None => Ok(app.path().data_dir().map_err(text)?.join("chitradarpan-planner-desktop")),
    }
}

impl App {
    fn schedule(&self) -> Result<(bool, String)> {
        let engine = lock(&self.engine);
        let enabled = engine.setting("backup.auto.enabled")?.is_none_or(|v| v == "1");
        let default = match self.drive.setting("BACKUP_CRON") {
            "" => SCHEDULE,
            cron => cron,
        };
        let cron = engine.setting("backup.auto.cron")?.filter(|c| c.parse::<croner::Cron>().is_ok());
        Ok((enabled, cron.unwrap_or_else(|| default.into())))
    }

    async fn folder(&self) -> Result<String> {
        let saved = lock(&self.engine).setting(FOLDER_KEY)?;
        let folder = self.drive.folder(saved.as_deref()).await?;
        if saved.as_deref() != Some(&folder) {
            lock(&self.engine).set_setting(FOLDER_KEY, &folder)?;
        }
        Ok(folder)
    }

    async fn back_up(&self) -> Result<Value> {
        let done = async {
            let folder = self.folder().await?;
            let backup = lock(&self.engine).snapshot()?;
            self.drive.upload(&folder, &backup).await
        }
        .await;
        let (status, message) = match &done {
            Ok(name) => ("success", format!("Uploaded {name}")),
            Err(error) => ("failed", error.clone()),
        };
        lock(&self.engine).log_backup(status, &message)?;
        done.map(Value::from)
    }

    /// True when a scheduled time has passed since the last try, including while the app was closed.
    fn backup_due(&self) -> Result<bool> {
        let (enabled, cron) = self.schedule()?;
        if !enabled || !self.drive.connected() {
            return Ok(false);
        }
        let cron: croner::Cron = cron.parse().map_err(text)?;
        let planned = cron.find_previous_occurrence(&chrono::Local::now(), true).map_err(text)?.to_utc().naive_utc();
        let last = lock(&self.engine).last_backup()?;
        let last = last["created_at"]
            .as_str()
            .and_then(|t| chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%d %H:%M:%S").ok());
        Ok(last.is_none_or(|last| last < planned))
    }

    fn import(&self, data: &Value, overwrite: bool) -> Result<Value> {
        let Some(invoices) = data["invoices"].as_array() else {
            return Err("That file isn't a planner backup.".into());
        };
        let engine = lock(&self.engine);
        engine.keep_copy("before-import")?;
        engine.import(data, overwrite)?;
        Ok(json!({ "invoices": invoices.len() }))
    }
}

/// Every action from the screens that answers with JSON.
#[tauri::command]
async fn call(handle: AppHandle, app: State<'_, App>, channel: String, arg: Value) -> Result<Value> {
    let files = || handle.dialog().file().add_filter("Backup", &["json"]);
    match channel.as_str() {
        "app:info" => Ok(json!({ "version": handle.package_info().version.to_string() })),
        "pdf:save" => {
            let invoice = printable(&app, arg.as_str().unwrap_or_default())?;
            let name = format!("{}.pdf", invoice["invoice_number"].as_str().unwrap_or_default());
            let bytes = pdf::render(&handle, &invoice).await?;
            let Some(file) =
                handle.dialog().file().add_filter("PDF", &["pdf"]).set_file_name(name).blocking_save_file()
            else {
                return Ok(Value::Null);
            };
            let path = file.into_path().map_err(text)?;
            std::fs::write(&path, bytes)
                .map_err(|_| "Could not save. If that PDF is open somewhere, close it and try again.")?;
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
            *lock(&app.last_pdf) = Some(path);
            Ok(name.into())
        }
        "pdf:open" => {
            let path = lock(&app.last_pdf).clone().ok_or("Save a PDF first.")?;
            handle.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(text).map(|()| Value::Null)
        }
        "export:json" => {
            let backup = lock(&app.engine).snapshot()?;
            let name = format!("invoice-export-{}.json", chrono::Local::now().format("%Y-%m-%d"));
            let Some(file) = files().set_file_name(name).blocking_save_file() else { return Ok(Value::Null) };
            let path = file.into_path().map_err(text)?;
            std::fs::write(&path, serde_json::to_string_pretty(&backup).map_err(text)?).map_err(text)?;
            Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()).into())
        }
        "ledger:csv" => {
            let csv = lock(&app.engine).csv(&arg)?;
            let name = format!("transactions-{}.csv", accounts::today());
            let dialog = handle.dialog().file().add_filter("Spreadsheet", &["csv"]).set_file_name(name);
            let Some(file) = dialog.blocking_save_file() else { return Ok(Value::Null) };
            let path = file.into_path().map_err(text)?;
            std::fs::write(&path, csv)
                .map_err(|_| "Could not save. If that file is open in Excel, close it and try again.")?;
            Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()).into())
        }
        "import:json" => {
            let Some(file) = files().blocking_pick_file() else { return Ok(Value::Null) };
            let raw = std::fs::read_to_string(file.into_path().map_err(text)?).map_err(text)?;
            let data = serde_json::from_str(&raw).map_err(|_| "That file isn't a planner backup.")?;
            app.import(&data, false)
        }
        "backup:status" => {
            let (enabled, cron) = app.schedule()?;
            Ok(json!({ "configured": app.drive.configured(), "connected": app.drive.connected(), "enabled": enabled,
                       "cron": cron, "last": lock(&app.engine).last_backup()? }))
        }
        "backup:login" => {
            app.drive.login(|url| handle.opener().open_url(url, None::<&str>).map_err(text)).await?;
            app.folder().await.map(Value::from)
        }
        "backup:logout" => app.drive.logout().map(|()| Value::Null),
        "backup:now" => app.back_up().await,
        "backup:list" => app.drive.backups(&app.folder().await?).await,
        "backup:restore" => {
            let data = app.drive.download(&app.folder().await?, arg.as_str().unwrap_or_default()).await?;
            app.import(&data, true)
        }
        "backup:schedule" => {
            let cron = arg["cron"].as_str().unwrap_or(SCHEDULE);
            cron.parse::<croner::Cron>().map_err(|_| "That backup schedule isn't valid.")?;
            let engine = lock(&app.engine);
            engine.set_setting("backup.auto.enabled", if arg["enabled"] == true { "1" } else { "0" })?;
            engine.set_setting("backup.auto.cron", cron).map(|()| Value::Null)
        }
        "update:check" => fetch_update(&handle).await.map(Value::from),
        "update:install" => {
            let (update, bytes) = lock(&app.update).take().ok_or("There is no update to install.")?;
            update.install(bytes).map_err(text).map(|()| Value::Null)
        }
        _ => lock(&app.engine).call(&channel, &arg).map_err(|e| validate::explain(&e)),
    }
}

/// An invoice with the payment details to print on it.
fn printable(app: &App, id: &str) -> Result<Value> {
    let engine = lock(&app.engine);
    let mut invoice = engine.get(id)?;
    if invoice.is_null() {
        return Err("Invoice not found".into());
    }
    if invoice["terms_text"].as_str().unwrap_or_default().trim().is_empty() {
        invoice["terms_text"] = engine.call("terms:get", &Value::Null)?;
    }
    invoice["pay_to"] = engine.pay_to()?;
    Ok(invoice)
}

/// The finished PDF, for the preview.
#[tauri::command]
async fn pdf_preview(handle: AppHandle, app: State<'_, App>, id: String) -> Result<Response> {
    let invoice = printable(&app, &id)?;
    pdf::render(&handle, &invoice).await.map(Response::new)
}

/// Downloads a newer version if there is one, and returns its number. Installing waits for the user.
async fn fetch_update(handle: &AppHandle) -> Result<Option<String>> {
    let app = handle.state::<App>();
    if let Some((update, _)) = &*lock(&app.update) {
        return Ok(Some(update.version.clone()));
    }
    let offline = |_| "Could not check for updates. Try again when you're online.".to_string();
    let Some(update) = handle.updater().map_err(text)?.check().await.map_err(offline)? else { return Ok(None) };
    let bytes = update.download(|_, _| {}, || {}).await.map_err(offline)?;
    let version = update.version.clone();
    *lock(&app.update) = Some((update, bytes));
    let _ = handle.emit("update-ready", &version);
    Ok(Some(version))
}

/// Checks for updates every few hours and runs backups that are due, without holding up the window.
fn background(handle: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        for minute in (0..240).cycle() {
            tauri::async_runtime::block_on(async {
                if minute == 0 && !cfg!(debug_assertions) {
                    let _ = fetch_update(&handle).await;
                }
                let app = handle.state::<App>();
                if app.backup_due().unwrap_or(false) {
                    let _ = app.back_up().await;
                    let _ = handle.emit("backup-done", ());
                }
            });
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn setup(app: &mut tauri::App) -> Result<()> {
    let handle = app.handle().clone();
    let dir = data_dir(&handle)?;
    let engine = Engine::open(&dir.join("data"), &app.package_info().version.to_string())?;
    let here = std::env::current_dir().map_err(text)?.join(".env");
    let drive = Drive::new(&dir, drive::read_settings(|key| std::env::var(key).ok(), &[here, dir.join(".env")]));
    app.manage(App { engine: Mutex::new(engine), drive, update: Mutex::default(), last_pdf: Mutex::default() });
    app.manage(pdf::Printer::default());
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Chitradarpan Planner")
        .inner_size(1480.0, 900.0)
        .min_inner_size(960.0, 640.0)
        // Shown once the page is drawn, so there is no blank flash.
        .visible(false)
        .on_page_load(|window, page| {
            if page.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = window.show();
            }
        })
        .build()
        .map_err(text)?;
    background(handle);
    Ok(())
}

pub fn run() {
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![call, pdf_preview])
        .setup(|app| {
            let handle = app.handle().clone();
            setup(app).map_err(|error| {
                let message =
                    format!("The planner could not open its data.\n\n{error}\n\nYour data has not been changed.");
                handle.dialog().message(message).title("Chitradarpan Planner").blocking_show();
                error.into()
            })
        })
        .on_window_event(|window, event| {
            // The hidden PDF window must not keep the app running.
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!());
    match built {
        Ok(app) => app.run(|handle, event| {
            // "Later" means: install when the app closes, without opening it again.
            if let RunEvent::Exit = event
                && let Some(app) = handle.try_state::<App>()
                && let Some((update, bytes)) = lock(&app.update).take()
            {
                let _ = update.restart_after_install(false).install(bytes);
            }
        }),
        Err(error) => eprintln!("{error}"),
    }
}
