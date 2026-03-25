const fs = require("fs");
const path = require("path");
const http = require("http");
const { Readable } = require("stream");
const cron = require("node-cron");
const { google } = require("googleapis");

const BACKUP_ENABLED_KEY = "backup.auto.enabled";
const BACKUP_CRON_KEY = "backup.auto.cron";
const DEFAULT_BACKUP_CRON = "0 */6 * * *";

class DriveBackupService {
  constructor({ userDataPath, dbPath, db, env }) {
    this.userDataPath = userDataPath;
    this.dbPath = dbPath;
    this.db = db;
    this.env = env;
    this.job = null;
    this.snapshotProvider = null;

    this.tokenFilePath = path.join(this.userDataPath, "google-drive-token.json");
    this.oauth2Client = new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI
    );

    if (fs.existsSync(this.tokenFilePath)) {
      const token = JSON.parse(fs.readFileSync(this.tokenFilePath, "utf8"));
      this.oauth2Client.setCredentials(token);
    }
  }

  getAuthUrl() {
    return this.oauth2Client.generateAuthUrl({
      access_type: "offline",
      scope: ["https://www.googleapis.com/auth/drive.file"]
    });
  }

  async setAuthCode(code) {
    const { tokens } = await this.oauth2Client.getToken(code);
    this.oauth2Client.setCredentials(tokens);
    fs.writeFileSync(this.tokenFilePath, JSON.stringify(tokens, null, 2), "utf8");
    return { connected: true };
  }

  async startInteractiveAuth(openExternal) {
    if (typeof openExternal !== "function") {
      throw new Error("Cannot open browser for Google login.");
    }

    let redirect;
    try {
      redirect = new URL(this.env.GOOGLE_REDIRECT_URI);
    } catch (_error) {
      throw new Error("Invalid GOOGLE_REDIRECT_URI configuration.");
    }

    if (!["localhost", "127.0.0.1"].includes(redirect.hostname)) {
      throw new Error("GOOGLE_REDIRECT_URI must use localhost or 127.0.0.1 for one-click login.");
    }

    const timeoutMs = 3 * 60 * 1000;
    const authUrl = this.getAuthUrl();

    return new Promise((resolve, reject) => {
      let settled = false;
      const finalize = (handler, payload) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        server.close(() => handler(payload));
      };

      const server = http.createServer(async (request, response) => {
        try {
          const requestUrl = new URL(request.url || "/", this.env.GOOGLE_REDIRECT_URI);
          if (requestUrl.pathname !== redirect.pathname) {
            response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            response.end("Not found");
            return;
          }

          const errorMessage = requestUrl.searchParams.get("error");
          if (errorMessage) {
            response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
            response.end("<h2>Google sign in failed.</h2><p>You can close this tab and try again.</p>");
            finalize(reject, new Error(`Google login failed: ${errorMessage}`));
            return;
          }

          const code = requestUrl.searchParams.get("code");
          if (!code) {
            response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
            response.end("<h2>Missing code.</h2><p>You can close this tab and try again.</p>");
            finalize(reject, new Error("Authorization code is missing."));
            return;
          }

          await this.setAuthCode(code);
          response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          response.end("<h2>Google Drive connected.</h2><p>You can now return to Chitradarpan Planner.</p>");
          finalize(resolve, { connected: true });
        } catch (error) {
          response.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          response.end("<h2>Connection failed.</h2><p>You can close this tab and try again.</p>");
          finalize(reject, error);
        }
      });

      const timeout = setTimeout(() => {
        finalize(reject, new Error("Google login timed out. Please try again."));
      }, timeoutMs);

      server.on("error", (error) => {
        finalize(reject, error);
      });

      server.listen(Number(redirect.port) || 80, redirect.hostname, async () => {
        try {
          await openExternal(authUrl);
        } catch (error) {
          finalize(reject, error);
        }
      });
    });
  }

  async uploadBackupPayload(payload) {
    if (!this.oauth2Client.credentials || !this.oauth2Client.credentials.access_token) {
      throw new Error("Google Drive is not authenticated. Sign in first.");
    }

    const drive = google.drive({ version: "v3", auth: this.oauth2Client });
    const fileName = `planner-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    const serialized = JSON.stringify(payload, null, 2);

    const response = await drive.files.create({
      requestBody: {
        name: fileName,
        parents: this.env.GOOGLE_DRIVE_FOLDER_ID ? [this.env.GOOGLE_DRIVE_FOLDER_ID] : undefined
      },
      media: {
        mimeType: "application/json",
        body: Readable.from([serialized])
      },
      fields: "id,name,createdTime"
    });

    this.db
      .prepare("INSERT INTO backup_logs (provider, status, message) VALUES (?, ?, ?)")
      .run("google-drive", "success", `Uploaded ${response.data.name}`);

    return { ok: true, file: response.data };
  }

  async listBackups() {
    if (!this.oauth2Client.credentials || !this.oauth2Client.credentials.access_token) {
      throw new Error("Google Drive is not authenticated. Sign in first.");
    }

    const drive = google.drive({ version: "v3", auth: this.oauth2Client });
    const filters = [
      "trashed = false",
      "mimeType = 'application/json'",
      "name contains 'planner-backup-'"
    ];

    if (this.env.GOOGLE_DRIVE_FOLDER_ID) {
      filters.push(`'${this.env.GOOGLE_DRIVE_FOLDER_ID}' in parents`);
    }

    const response = await drive.files.list({
      q: filters.join(" and "),
      orderBy: "createdTime desc",
      pageSize: 30,
      fields: "files(id,name,size,createdTime,modifiedTime)"
    });

    return (response.data.files || []).map((file) => ({
      id: file.id,
      name: file.name,
      size: Number(file.size || 0),
      createdTime: file.createdTime,
      modifiedTime: file.modifiedTime
    }));
  }

  async restoreFromFileId(fileId) {
    if (!this.oauth2Client.credentials || !this.oauth2Client.credentials.access_token) {
      throw new Error("Google Drive is not authenticated. Sign in first.");
    }

    const selectedFileId = String(fileId || "").trim();
    if (!selectedFileId) {
      throw new Error("Backup file is required.");
    }

    const drive = google.drive({ version: "v3", auth: this.oauth2Client });
    const response = await drive.files.get(
      { fileId: selectedFileId, alt: "media" },
      { responseType: "arraybuffer" }
    );

    const raw = Buffer.from(response.data).toString("utf8");
    try {
      return JSON.parse(raw);
    } catch (_error) {
      throw new Error("Selected backup file is not a valid JSON backup.");
    }
  }

  setSnapshotProvider(provider) {
    this.snapshotProvider = typeof provider === "function" ? provider : null;
  }

  getSetting(key) {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key);
    return row?.value;
  }

  setSetting(key, value) {
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = datetime('now')`
      )
      .run(key, String(value));
  }

  getScheduleConfig(defaultCronExpr = DEFAULT_BACKUP_CRON) {
    const enabledRaw = this.getSetting(BACKUP_ENABLED_KEY);
    const cronRaw = this.getSetting(BACKUP_CRON_KEY);
    const cronExpr = cron.validate(String(cronRaw || ""))
      ? String(cronRaw)
      : String(defaultCronExpr || DEFAULT_BACKUP_CRON);

    return {
      enabled: enabledRaw == null ? true : String(enabledRaw) === "1",
      cronExpr,
      running: Boolean(this.job)
    };
  }

  async initializeSchedule(defaultCronExpr = DEFAULT_BACKUP_CRON) {
    const config = this.getScheduleConfig(defaultCronExpr);
    if (!this.getSetting(BACKUP_CRON_KEY)) {
      this.setSetting(BACKUP_CRON_KEY, config.cronExpr);
    }
    if (!this.getSetting(BACKUP_ENABLED_KEY)) {
      this.setSetting(BACKUP_ENABLED_KEY, config.enabled ? "1" : "0");
    }

    if (config.enabled) {
      this.startScheduleJob(config.cronExpr);
    } else if (this.job) {
      this.job.stop();
      this.job = null;
    }

    return this.getScheduleConfig(defaultCronExpr);
  }

  updateSchedule({ enabled, cronExpr }) {
    const normalizedEnabled = Boolean(enabled);
    const normalizedCron = String(cronExpr || "").trim() || DEFAULT_BACKUP_CRON;

    if (!cron.validate(normalizedCron)) {
      throw new Error("Invalid auto-backup schedule.");
    }

    this.setSetting(BACKUP_ENABLED_KEY, normalizedEnabled ? "1" : "0");
    this.setSetting(BACKUP_CRON_KEY, normalizedCron);

    if (normalizedEnabled) {
      this.startScheduleJob(normalizedCron);
    } else if (this.job) {
      this.job.stop();
      this.job = null;
    }

    return this.getScheduleConfig();
  }

  buildSnapshotPayload() {
    if (typeof this.snapshotProvider !== "function") {
      throw new Error("Backup snapshot provider is not configured.");
    }

    const payload = this.snapshotProvider();
    if (!payload || typeof payload !== "object") {
      throw new Error("Backup snapshot payload is invalid.");
    }

    return payload;
  }

  async backupNow() {
    return this.uploadBackupPayload(this.buildSnapshotPayload());
  }

  startScheduleJob(cronExpr) {
    if (!cron.validate(cronExpr)) {
      throw new Error("Invalid cron expression");
    }

    if (this.job) {
      this.job.stop();
    }

    this.job = cron.schedule(cronExpr, async () => {
      try {
        await this.backupNow();
      } catch (error) {
        this.db
          .prepare("INSERT INTO backup_logs (provider, status, message) VALUES (?, ?, ?)")
          .run("google-drive", "failed", error.message);
      }
    });

    return { scheduled: true, cron: cronExpr };
  }

  getStatus() {
    const latest = this.db
      .prepare("SELECT * FROM backup_logs ORDER BY datetime(created_at) DESC LIMIT 1")
      .get();

    return {
      scheduled: Boolean(this.job),
      authenticated: Boolean(this.oauth2Client.credentials && this.oauth2Client.credentials.access_token),
      schedule: this.getScheduleConfig(),
      latest
    };
  }
}

module.exports = { DriveBackupService };
