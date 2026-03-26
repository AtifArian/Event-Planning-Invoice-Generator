const { CHANNELS } = require("../channels");
const { shell } = require("electron");

function ok(data) {
  return { ok: true, data };
}

function fail(error) {
  return { ok: false, error: error.message || String(error) };
}

function registerIntegrationHandlers({
  ipcMain,
  invoiceService,
  exportService,
  driveBackupService
}) {
  ipcMain.handle(CHANNELS.EXPORT_PDF, async (_event, payload) => {
    try {
      const invoice = invoiceService.getInvoiceById(payload.invoiceId);
      if (!invoice) {
        throw new Error("Invoice not found");
      }

      const fileName = payload.fileName || `${invoice.invoice_number}.pdf`;
      return ok(await exportService.exportInvoicePdf(invoice, fileName));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.EXPORT_JSON, async () => {
    try {
      return ok(await exportService.exportJsonBundle(exportService.snapshotData()));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.IMPORT_JSON, async (_event, payload) => {
    try {
      const picked = await exportService.importJsonBundle();
      if (picked.canceled) {
        return ok(picked);
      }

      return ok(exportService.importData(picked.data, payload?.mode || "skip"));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_AUTH_START, async () => {
    try {
      return ok(await driveBackupService.startInteractiveAuth((url) => shell.openExternal(url)));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_AUTH_LOGOUT, () => {
    try {
      return ok(driveBackupService.logout());
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_NOW, async () => {
    try {
      return ok(await driveBackupService.uploadBackupPayload(exportService.snapshotData()));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_LIST, async () => {
    try {
      return ok(await driveBackupService.listBackups());
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_RESTORE, async (_event, payload) => {
    try {
      const fileId = String(payload?.fileId || "").trim();
      if (!fileId) {
        throw new Error("Backup selection is required.");
      }

      const data = await driveBackupService.restoreFromFileId(fileId);
      const mode = String(payload?.mode || "overwrite").toLowerCase() === "skip" ? "skip" : "overwrite";
      return ok(exportService.importData(data, mode));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_STATUS, () => {
    try {
      return ok(driveBackupService.getStatus());
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_SCHEDULE_GET, () => {
    try {
      return ok(driveBackupService.getScheduleConfig());
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(CHANNELS.BACKUP_SCHEDULE_SET, (_event, payload) => {
    try {
      const enabled = payload?.enabled !== false;
      const cronExpr = String(payload?.cronExpr || "").trim();
      return ok(driveBackupService.updateSchedule({ enabled, cronExpr }));
    } catch (error) {
      return fail(error);
    }
  });
}

module.exports = { registerIntegrationHandlers };
