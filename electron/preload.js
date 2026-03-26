const { contextBridge, ipcRenderer } = require("electron");
const { CHANNELS } = require("./ipc/channels");

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

contextBridge.exposeInMainWorld("appApi", {
  navigate: (viewKey) => invoke(CHANNELS.NAVIGATE, viewKey),
  getActiveView: () => invoke(CHANNELS.GET_ACTIVE_VIEW),

  invoices: {
    create: (payload) => invoke(CHANNELS.INVOICE_CREATE, payload),
    update: (payload) => invoke(CHANNELS.INVOICE_UPDATE, payload),
    get: (invoiceId) => invoke(CHANNELS.INVOICE_GET, invoiceId),
    list: (payload) => invoke(CHANNELS.INVOICE_LIST, payload),
    markComplete: (invoiceId) => invoke(CHANNELS.INVOICE_MARK_COMPLETE, invoiceId),
    moveToTrash: (payload) => invoke(CHANNELS.INVOICE_MOVE_TO_TRASH, payload),
    restore: (invoiceId) => invoke(CHANNELS.INVOICE_RESTORE, invoiceId),
    deletePermanent: (invoiceId) => invoke(CHANNELS.INVOICE_DELETE_PERMANENT, invoiceId)
  },

  payments: {
    add: (payload) => invoke(CHANNELS.PAYMENT_ADD, payload),
    list: (invoiceId) => invoke(CHANNELS.PAYMENT_LIST, invoiceId)
  },

  templates: {
    create: (payload) => invoke(CHANNELS.TEMPLATE_CREATE, payload),
    update: (payload) => invoke(CHANNELS.TEMPLATE_UPDATE, payload),
    list: (payload) => invoke(CHANNELS.TEMPLATE_LIST, payload),
    delete: (templateId) => invoke(CHANNELS.TEMPLATE_DELETE, templateId)
  },

  teamMembers: {
    list: () => invoke(CHANNELS.TEAM_MEMBER_LIST),
    upsert: (payload) => invoke(CHANNELS.TEAM_MEMBER_UPSERT, payload),
    delete: (memberId) => invoke(CHANNELS.TEAM_MEMBER_DELETE, memberId),
    events: (memberId) => invoke(CHANNELS.TEAM_MEMBER_EVENTS, memberId)
  },

  integration: {
    exportPdf: (payload) => invoke(CHANNELS.EXPORT_PDF, payload),
    exportJson: () => invoke(CHANNELS.EXPORT_JSON),
    importJson: (payload) => invoke(CHANNELS.IMPORT_JSON, payload),
    backupAuthStart: () => invoke(CHANNELS.BACKUP_AUTH_START),
    backupAuthLogout: () => invoke(CHANNELS.BACKUP_AUTH_LOGOUT),
    backupNow: () => invoke(CHANNELS.BACKUP_NOW),
    backupStatus: () => invoke(CHANNELS.BACKUP_STATUS),
    backupList: () => invoke(CHANNELS.BACKUP_LIST),
    backupRestore: (payload) => invoke(CHANNELS.BACKUP_RESTORE, payload),
    backupScheduleGet: () => invoke(CHANNELS.BACKUP_SCHEDULE_GET),
    backupScheduleSet: (payload) => invoke(CHANNELS.BACKUP_SCHEDULE_SET, payload)
  }
});
