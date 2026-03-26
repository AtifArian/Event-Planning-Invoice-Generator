const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");
const { app, BrowserWindow, ipcMain } = require("electron");

const { initializeDatabase } = require("./db");
const { InvoiceService } = require("./services/invoiceService");
const { PaymentService } = require("./services/paymentService");
const { TemplateService } = require("./services/templateService");
const { TeamMemberService } = require("./services/teamMemberService");
const { ExportService } = require("./services/exportService");
const { DriveBackupService } = require("./services/driveBackupService");
const { registerNavigationHandlers } = require("./ipc/handlers/navigationHandlers");
const { registerDataHandlers } = require("./ipc/handlers/dataHandlers");
const { registerIntegrationHandlers } = require("./ipc/handlers/integrationHandlers");

const envCandidates = [
  path.resolve(process.cwd(), ".env"),
  path.resolve(__dirname, "..", ".env")
];

for (const envPath of envCandidates) {
  dotenv.config({ path: envPath, override: true });
}

const APP_ENTRY = path.join(__dirname, "..", "app.html");
const VALID_VIEWS = new Set([
  "history",
  "birthday",
  "wedding",
  "settings",
  "teamMembers",
  "pdfPreview"
]);

let mainWindow;
let activeView = "history";

function createWindow() {
  const windowOptions = {
    width: 1480,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    autoHideMenuBar: true,
    backgroundColor: "#0f172a",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  };

  const appIconIcoPath = path.join(__dirname, "..", "assets", "icons", "app.ico");
  const appIconPngPath = path.join(__dirname, "..", "assets", "icons", "app.png");
  if (fs.existsSync(appIconIcoPath)) {
    windowOptions.icon = appIconIcoPath;
  } else if (fs.existsSync(appIconPngPath)) {
    windowOptions.icon = appIconPngPath;
  }

  mainWindow = new BrowserWindow(windowOptions);

  mainWindow.loadFile(APP_ENTRY);
}

function registerHandlers(services) {
  registerNavigationHandlers({
    ipcMain,
    getActiveView: () => activeView,
    navigateToView: (viewKey) => {
      if (VALID_VIEWS.has(viewKey)) {
        activeView = viewKey;
      }
      return { ok: true, activeView };
    }
  });

  registerDataHandlers({
    ipcMain,
    invoiceService: services.invoiceService,
    paymentService: services.paymentService,
    templateService: services.templateService,
    teamMemberService: services.teamMemberService
  });

  registerIntegrationHandlers({
    ipcMain,
    invoiceService: services.invoiceService,
    exportService: services.exportService,
    driveBackupService: services.driveBackupService
  });
}

app.whenReady().then(() => {
  const userDataPath = app.getPath("userData");
  const dataDir = path.join(userDataPath, "data");
  const db = initializeDatabase(dataDir);

  const invoiceService = new InvoiceService(db);
  const paymentService = new PaymentService(db);
  const templateService = new TemplateService(db);
  const teamMemberService = new TeamMemberService(db);
  const exportService = new ExportService(db);
  const driveBackupService = new DriveBackupService({
    userDataPath,
    dbPath: path.join(dataDir, "invoice_database"),
    db,
    env: process.env
  });

  driveBackupService.setSnapshotProvider(() => exportService.snapshotData());

  const backupCron = process.env.BACKUP_CRON || "0 */6 * * *";
  try {
    driveBackupService.initializeSchedule(backupCron);
  } catch (_error) {
  }

  registerHandlers({
    invoiceService,
    paymentService,
    templateService,
    teamMemberService,
    exportService,
    driveBackupService
  });

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
