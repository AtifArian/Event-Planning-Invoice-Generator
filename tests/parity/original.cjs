// Drives the ORIGINAL Electron services through their real IPC handlers, one JSON command per line.
// Run by run.mjs under Electron-as-Node, because better-sqlite3 is built for Electron.
const path = require("path");
const readline = require("readline");
const repo = process.env.ORIGINAL_REPO;
const load = (file) => require(path.join(repo, "electron", file));
const { initializeDatabase } = load("db");
const { InvoiceService } = load("services/invoiceService");
const { PaymentService } = load("services/paymentService");
const { TemplateService } = load("services/templateService");
const { TeamMemberService } = load("services/teamMemberService");
const { ExportService } = load("services/exportService");
const { registerDataHandlers } = load("ipc/handlers/dataHandlers");

const db = initializeDatabase(process.argv[2]);
const handlers = {};
registerDataHandlers({
  ipcMain: { handle: (channel, fn) => (handlers[channel] = fn) },
  invoiceService: new InvoiceService(db),
  paymentService: new PaymentService(db),
  templateService: new TemplateService(db),
  teamMemberService: new TeamMemberService(db)
});
const exporter = new ExportService(db);
const attempt = (fn) => {
  try {
    return { ok: true, data: fn() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
};
handlers["export:json"] = () => attempt(() => exporter.snapshotData());
handlers["import:json"] = (_e, p) => attempt(() => exporter.importData(p.data, p.mode));

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { ch, arg } = JSON.parse(line);
  const result = handlers[ch](null, arg);
  // Zod reports a JSON blob; compare which fields were rejected, not its wording.
  if (!result.ok && result.error.startsWith("[")) {
    const fields = JSON.parse(result.error).map((issue) => issue.path.join("."));
    result.error = `invalid: ${[...new Set(fields)].join(", ")}`;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
});
