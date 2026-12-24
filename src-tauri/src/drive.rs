//! Google Drive backups. Keeps the same login file, folder and backup format as the old app.
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as BASE64URL};
use chrono::Utc;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::Url;

use crate::db::{Result, text};

const FOLDER_NAME: &str = "Invoice Backups";
const FOLDER_TYPE: &str = "application/vnd.google-apps.folder";
const SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
pub const FOLDER_KEY: &str = "backup.drive.folderId";

pub struct Drive {
    http: reqwest::Client,
    settings: HashMap<String, String>,
    token_file: PathBuf,
    /// Google's addresses; the tests point these at a local stand-in.
    pub api: String,
    pub token_url: String,
}

const SETTINGS: [&str; 5] =
    ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "GOOGLE_DRIVE_FOLDER_ID", "BACKUP_CRON"];

/// Windows environment variables first, then KEY=value files; later ones win, as in the old app.
pub fn read_settings(windows: impl Fn(&str) -> Option<String>, files: &[PathBuf]) -> HashMap<String, String> {
    let windows = SETTINGS.iter().filter_map(|key| Some((key.to_string(), windows(key)?)));
    let entries = files.iter().filter_map(|f| dotenvy::from_path_iter(f).ok()).flatten().flatten();
    windows.chain(entries).filter(|(_, v)| !v.trim().is_empty()).collect()
}

/// Accepts a folder id or a pasted folder link.
fn folder_id(value: &str) -> &str {
    let value = value.trim();
    let after = value.split_once("/folders/").or_else(|| value.split_once("id=")).map_or(value, |(_, rest)| rest);
    after.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).next().unwrap_or_default()
}

fn random() -> String {
    BASE64URL.encode([uuid::Uuid::new_v4().into_bytes(), uuid::Uuid::new_v4().into_bytes()].concat())
}

async fn answer(request: reqwest::RequestBuilder) -> Result<Value> {
    let response = request.send().await.map_err(|_| "Could not reach Google. Check the internet connection.")?;
    let ok = response.status().is_success();
    let status = response.status();
    let body: Value = response.json().await.unwrap_or_default();
    if ok {
        return Ok(body);
    }
    let reason = body["error"]["message"].as_str().or(body["error_description"].as_str()).or(body["error"].as_str());
    Err(match (body["error"].as_str(), reason) {
        (Some("invalid_grant"), _) => "invalid_grant".into(),
        (_, Some(reason)) => reason.to_string(),
        _ => format!("Google answered {status}."),
    })
}

impl Drive {
    pub fn new(data_dir: &Path, settings: HashMap<String, String>) -> Self {
        Self {
            http: reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap_or_default(),
            settings,
            token_file: data_dir.join("google-drive-token.json"),
            api: "https://www.googleapis.com".into(),
            token_url: "https://oauth2.googleapis.com/token".into(),
        }
    }

    pub fn setting(&self, key: &str) -> &str {
        self.settings.get(key).map(String::as_str).unwrap_or_default()
    }

    pub fn configured(&self) -> bool {
        !self.setting("GOOGLE_CLIENT_ID").is_empty() && !self.setting("GOOGLE_CLIENT_SECRET").is_empty()
    }

    fn token(&self) -> Value {
        std::fs::read_to_string(&self.token_file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    pub fn connected(&self) -> bool {
        let token = self.token();
        token["refresh_token"].is_string() || token["access_token"].is_string()
    }

    pub fn logout(&self) -> Result<()> {
        if self.token_file.exists() { std::fs::remove_file(&self.token_file).map_err(text) } else { Ok(()) }
    }

    /// Asks Google for tokens and merges them into the saved login.
    async fn fetch_token(&self, form: &[(&str, &str)]) -> Result<String> {
        let mut form = form.to_vec();
        form.push(("client_id", self.setting("GOOGLE_CLIENT_ID")));
        form.push(("client_secret", self.setting("GOOGLE_CLIENT_SECRET")));
        let fresh = answer(self.http.post(&self.token_url).form(&form)).await?;
        let mut token = self.token();
        if !token.is_object() {
            token = json!({});
        }
        for key in ["access_token", "refresh_token", "scope", "token_type"] {
            if fresh[key].is_string() {
                token[key] = fresh[key].clone();
            }
        }
        token["expiry_date"] =
            (Utc::now().timestamp_millis() + fresh["expires_in"].as_i64().unwrap_or(3600) * 1000).into();
        std::fs::write(&self.token_file, token.to_string()).map_err(text)?;
        token["access_token"].as_str().map(Into::into).ok_or_else(|| "Google did not return a login.".into())
    }

    async fn access(&self) -> Result<String> {
        let token = self.token();
        if let Some(access) = token["access_token"].as_str() {
            let expiry = token["expiry_date"].as_i64().unwrap_or(i64::MAX);
            if expiry > Utc::now().timestamp_millis() + 60_000 {
                return Ok(access.into());
            }
        }
        let expired = "Your Google login has expired. Please log in again.";
        let Some(refresh) = token["refresh_token"].as_str() else {
            let had_login = token["access_token"].is_string();
            self.logout()?;
            return Err(if had_login { expired } else { "Log in with Google first." }.into());
        };
        match self.fetch_token(&[("grant_type", "refresh_token"), ("refresh_token", refresh)]).await {
            Err(e) if e == "invalid_grant" => {
                self.logout()?;
                Err(expired.into())
            }
            other => other,
        }
    }

    /// Opens Google's login page in the browser and waits for it to come back.
    pub async fn login(&self, open: impl FnOnce(&str) -> Result<()>) -> Result<()> {
        if !self.configured() {
            return Err("Google Drive isn't set up on this PC: the .env file with GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET is missing.".into());
        }
        let redirect = match self.setting("GOOGLE_REDIRECT_URI") {
            "" => "http://localhost:53682/oauth2callback",
            uri => uri,
        };
        let url = Url::parse(redirect).map_err(|_| "GOOGLE_REDIRECT_URI is not a valid address.")?;
        if !matches!(url.host_str(), Some("localhost" | "127.0.0.1")) {
            return Err("GOOGLE_REDIRECT_URI must use localhost.".into());
        }
        let listener = TcpListener::bind(("127.0.0.1", url.port().unwrap_or(80)))
            .map_err(|_| "A Google login is already waiting in your browser. Finish it, or try again in 3 minutes.")?;
        let (state, verifier) = (random(), random());
        let challenge = BASE64URL.encode(Sha256::digest(verifier.as_bytes()));
        let page = Url::parse_with_params(
            "https://accounts.google.com/o/oauth2/v2/auth",
            [
                ("client_id", self.setting("GOOGLE_CLIENT_ID")),
                ("redirect_uri", redirect),
                ("response_type", "code"),
                ("scope", SCOPE),
                ("access_type", "offline"),
                // Without this Google leaves out the refresh token on a second login, and backups stop after an hour.
                ("prompt", "consent"),
                ("state", &state),
                ("code_challenge", &challenge),
                ("code_challenge_method", "S256"),
            ],
        )
        .map_err(text)?;
        open(page.as_str())?;
        let path = url.path().to_string();
        let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(&listener, &path, &state))
            .await
            .map_err(text)??;
        let form = [
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("code_verifier", &verifier),
            ("redirect_uri", redirect),
        ];
        self.fetch_token(&form).await.map(drop)
    }

    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Result<Value> {
        let request = self.http.get(format!("{}/drive/v3/{path}", self.api)).bearer_auth(self.access().await?);
        answer(request.query(&[("supportsAllDrives", "true")]).query(query)).await
    }

    /// The backup folder: the one configured, the one used last time, one with our name, or a new one.
    pub async fn folder(&self, saved: Option<&str>) -> Result<String> {
        let fixed = folder_id(self.setting("GOOGLE_DRIVE_FOLDER_ID"));
        let wanted = if fixed.is_empty() { folder_id(saved.unwrap_or_default()) } else { fixed };
        if !wanted.is_empty() {
            let found = self.get(&format!("files/{wanted}"), &[("fields", "id,mimeType,trashed")]).await;
            match found {
                Ok(f) if f["mimeType"] == FOLDER_TYPE && f["trashed"] != true => return Ok(wanted.into()),
                Ok(_) if !fixed.is_empty() => return Err("GOOGLE_DRIVE_FOLDER_ID is not a usable folder.".into()),
                Err(e) if !fixed.is_empty() || !self.connected() || e.starts_with("Could not reach") => return Err(e),
                _ => {}
            }
        }
        let query = format!("trashed = false and mimeType = '{FOLDER_TYPE}' and name = '{FOLDER_NAME}'");
        let list =
            [("q", query.as_str()), ("orderBy", "modifiedTime desc"), ("pageSize", "1"), ("fields", "files(id)")];
        if let Some(id) = self.get("files", &list).await?["files"][0]["id"].as_str() {
            return Ok(id.into());
        }
        let request = self.http.post(format!("{}/drive/v3/files", self.api)).bearer_auth(self.access().await?);
        let made = answer(request.json(&json!({ "name": FOLDER_NAME, "mimeType": FOLDER_TYPE }))).await?;
        made["id"].as_str().map(Into::into).ok_or_else(|| "Could not create the backup folder.".into())
    }

    /// Uploads a backup and returns its file name.
    pub async fn upload(&self, folder: &str, backup: &Value) -> Result<String> {
        let name = format!("planner-backup-{}.json", Utc::now().format("%Y-%m-%dT%H-%M-%S-%3fZ"));
        let boundary = random();
        let about = json!({ "name": name, "parents": [folder], "mimeType": "application/json" });
        let body = format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{about}\r\n--{boundary}\r\nContent-Type: application/json\r\n\r\n{backup}\r\n--{boundary}--"
        );
        let request = self
            .http
            .post(format!("{}/upload/drive/v3/files", self.api))
            .query(&[("uploadType", "multipart"), ("supportsAllDrives", "true"), ("fields", "id,name")])
            .bearer_auth(self.access().await?)
            .header("Content-Type", format!("multipart/related; boundary={boundary}"))
            .body(body);
        answer(request).await?["id"].as_str().map(|_| name).ok_or_else(|| "The backup was not saved.".into())
    }

    pub async fn backups(&self, folder: &str) -> Result<Value> {
        let query = format!("trashed = false and name contains 'planner-backup-' and '{folder}' in parents");
        let fields = "files(id,name,size,createdTime)";
        let list = [("q", query.as_str()), ("orderBy", "createdTime desc"), ("pageSize", "30"), ("fields", fields)];
        Ok(self.get("files", &list).await?["files"].take())
    }

    pub async fn download(&self, folder: &str, id: &str) -> Result<Value> {
        // `id` comes from the list above; refuse anything that could change the address.
        if id.is_empty() || folder_id(id) != id {
            return Err("Choose a backup first.".into());
        }
        let about = self.get(&format!("files/{id}"), &[("fields", "parents")]).await?;
        if !about["parents"].as_array().is_some_and(|p| p.iter().any(|x| x == folder)) {
            return Err("That backup is not in the backup folder.".into());
        }
        self.get(&format!("files/{id}"), &[("alt", "media")]).await
    }
}

fn wait_for_code(listener: &TcpListener, path: &str, state: &str) -> Result<String> {
    listener.set_nonblocking(true).map_err(text)?;
    let deadline = Instant::now() + Duration::from_secs(180);
    while Instant::now() < deadline {
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut line = String::new();
        if BufReader::new(&stream).read_line(&mut line).is_err() {
            continue;
        }
        let target = line.split(' ').nth(1).unwrap_or("/");
        let Ok(url) = Url::parse(&format!("http://localhost{target}")) else { continue };
        let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
        // Anything that isn't Google's answer to this login (a favicon, another page) is ignored.
        let ours = url.path() == path && query.get("state").is_some_and(|s| s == state);
        let result = ours.then(|| query.get("code").cloned().ok_or("Google login was cancelled."));
        let (status, message) = match &result {
            Some(Ok(_)) => ("200 OK", "Google Drive is connected. You can close this tab and go back to the planner."),
            Some(Err(_)) => ("200 OK", "Login was cancelled. You can close this tab."),
            None => ("404 Not Found", "Not found"),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{message}",
            message.len()
        );
        if let Some(result) = result {
            return result.map_err(Into::into);
        }
    }
    Err("Google login timed out. Please try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::sync::{Arc, Mutex};
    use tauri::async_runtime::block_on;

    type Log = Arc<Mutex<Vec<String>>>;

    /// A stand-in for Google: answers what the real service would, and logs every request.
    fn google(refresh_works: bool) -> (String, Log) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let log = Log::default();
        let seen = log.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut first, mut length) = (String::new(), 0);
                reader.read_line(&mut first).unwrap();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                        length = n.trim().parse().unwrap();
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                seen.lock().unwrap().push(format!("{} {}", first.trim(), String::from_utf8_lossy(&body)));
                let (status, answer) = match first.split(' ').take(2).collect::<Vec<_>>()[..] {
                    ["POST", "/token"] if refresh_works => {
                        (200, json!({ "access_token": "fresh", "expires_in": 3600 }))
                    }
                    ["POST", "/token"] => (400, json!({ "error": "invalid_grant" })),
                    ["POST", path] if path.starts_with("/upload/") => (200, json!({ "id": "file1", "name": "x" })),
                    ["POST", _] => (200, json!({ "id": "folder1" })),
                    ["GET", path] if path.contains("alt=media") => (200, json!({ "invoices": [] })),
                    ["GET", path] if path.contains("/files/file1") => (200, json!({ "parents": ["folder1"] })),
                    ["GET", path] if path.contains("/files/other") => (200, json!({ "parents": ["elsewhere"] })),
                    ["GET", path] if path.contains("/files/folder1") => {
                        (200, json!({ "id": "folder1", "mimeType": FOLDER_TYPE }))
                    }
                    ["GET", path] if path.contains("/files/") => {
                        (404, json!({ "error": { "message": "File not found" } }))
                    }
                    _ => (200, json!({ "files": [] })),
                };
                let answer = answer.to_string();
                write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                    answer.len()
                )
                .unwrap();
            }
        });
        (address, log)
    }

    fn drive(token: &Value, refresh_works: bool) -> (Drive, Log) {
        let dir = std::env::temp_dir().join(format!("planner-drive-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("google-drive-token.json"), token.to_string()).unwrap();
        let settings = [("GOOGLE_CLIENT_ID", "id"), ("GOOGLE_CLIENT_SECRET", "secret")];
        let mut drive = Drive::new(&dir, settings.map(|(k, v)| (k.to_string(), v.to_string())).into());
        let (address, log) = google(refresh_works);
        drive.token_url = format!("{address}/token");
        drive.api = address;
        (drive, log)
    }

    /// The old app's login file, with its short-lived part expired.
    fn old_login() -> Value {
        json!({ "access_token": "old", "refresh_token": "keep-me", "expiry_date": 1000 })
    }

    #[test]
    fn an_old_login_is_renewed_and_backs_up() {
        let (drive, log) = drive(&old_login(), true);
        let folder = block_on(drive.folder(Some("deleted-folder"))).unwrap();
        assert_eq!(folder, "folder1");
        assert!(block_on(drive.upload(&folder, &json!({ "invoices": [1] }))).unwrap().starts_with("planner-backup-"));
        assert_eq!(drive.token()["refresh_token"], "keep-me");
        assert_eq!(drive.token()["access_token"], "fresh");
        let log = log.lock().unwrap();
        assert_eq!(log.iter().filter(|r| r.starts_with("POST /token")).count(), 1);
        let upload = log.last().unwrap();
        assert!(upload.contains("\"parents\":[\"folder1\"]") && upload.contains("{\"invoices\":[1]}"), "{upload}");
    }

    #[test]
    fn restores_only_from_the_backup_folder() {
        let (drive, _) = drive(&old_login(), true);
        assert_eq!(block_on(drive.download("folder1", "file1")).unwrap(), json!({ "invoices": [] }));
        assert!(block_on(drive.download("folder1", "other")).is_err());
        assert!(block_on(drive.download("folder1", "../files/file1")).is_err());
    }

    #[test]
    fn a_revoked_login_asks_to_log_in_again() {
        let (drive, _) = drive(&old_login(), false);
        assert!(drive.connected());
        assert_eq!(block_on(drive.folder(None)).unwrap_err(), "Your Google login has expired. Please log in again.");
        assert!(!drive.connected());
    }

    #[test]
    fn login_accepts_only_its_own_answer() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let waiting = std::thread::spawn(move || wait_for_code(&listener, "/oauth2callback", "right"));
        for (path, status) in [
            ("/favicon.ico", "404"),
            ("/oauth2callback?state=wrong&code=evil", "404"),
            ("/oauth2callback?state=right&code=good", "200"),
        ] {
            let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(stream, "GET {path} HTTP/1.1\r\n\r\n").unwrap();
            let mut answer = String::new();
            stream.read_to_string(&mut answer).unwrap();
            assert!(answer.starts_with(&format!("HTTP/1.1 {status}")), "{path}: {answer}");
        }
        assert_eq!(waiting.join().unwrap().unwrap(), "good");
    }

    #[test]
    fn folder_links_and_ids_are_understood() {
        for text in [
            "abc_1-2",
            " https://drive.google.com/drive/folders/abc_1-2?usp=sharing ",
            "https://drive.google.com/open?id=abc_1-2",
        ] {
            assert_eq!(folder_id(text), "abc_1-2");
        }
    }

    #[test]
    fn settings_come_from_windows_and_files() {
        let file = std::env::temp_dir().join(format!("planner-{}.env", uuid::Uuid::new_v4()));
        std::fs::write(&file, "GOOGLE_CLIENT_ID=file\nGOOGLE_DRIVE_FOLDER_ID=\n").unwrap();
        let settings = read_settings(|_| Some("windows".into()), &[file.with_extension("missing"), file]);
        assert_eq!(settings["GOOGLE_CLIENT_ID"], "file");
        assert_eq!(settings["GOOGLE_DRIVE_FOLDER_ID"], "windows");
    }
}
