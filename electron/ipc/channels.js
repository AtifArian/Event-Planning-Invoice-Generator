const CHANNELS = {
  NAVIGATE: "app:navigate",
  GET_ACTIVE_VIEW: "app:get-active-view",

  INVOICE_CREATE: "invoice:create",
  INVOICE_UPDATE: "invoice:update",
  INVOICE_GET: "invoice:get",
  INVOICE_LIST: "invoice:list",
  INVOICE_MARK_COMPLETE: "invoice:mark-complete",
  INVOICE_MOVE_TO_TRASH: "invoice:move-to-trash",
  INVOICE_RESTORE: "invoice:restore",
  INVOICE_DELETE_PERMANENT: "invoice:delete-permanent",

  PAYMENT_ADD: "payment:add",
  PAYMENT_LIST: "payment:list",

  TEMPLATE_CREATE: "template:create",
  TEMPLATE_UPDATE: "template:update",
  TEMPLATE_LIST: "template:list",
  TEMPLATE_DELETE: "template:delete",

  TEAM_MEMBER_LIST: "team-member:list",
  TEAM_MEMBER_UPSERT: "team-member:upsert",
  TEAM_MEMBER_DELETE: "team-member:delete",
  TEAM_MEMBER_EVENTS: "team-member:events",

  EXPORT_PDF: "export:pdf",
  EXPORT_JSON: "export:json",
  IMPORT_JSON: "import:json",

  BACKUP_AUTH_START: "backup:auth-start",
  BACKUP_AUTH_LOGOUT: "backup:auth-logout",
  BACKUP_NOW: "backup:now",
  BACKUP_STATUS: "backup:status",
  BACKUP_LIST: "backup:list",
  BACKUP_RESTORE: "backup:restore",
  BACKUP_SCHEDULE_GET: "backup:schedule-get",
  BACKUP_SCHEDULE_SET: "backup:schedule-set"
};

module.exports = { CHANNELS };
