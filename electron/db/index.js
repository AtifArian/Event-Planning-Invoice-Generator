const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

let db;

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function runMigrations(database) {
  const migrationsDir = path.join(__dirname, "migrations");

  const baselineFile = path.join(migrationsDir, "001_init.sql");
  if (fs.existsSync(baselineFile)) {
    const baselineSql = fs.readFileSync(baselineFile, "utf8");
    database.exec(baselineSql);
  }

  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  database.exec(
    "CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL DEFAULT (datetime('now')));"
  );

  const hasMigration = database.prepare("SELECT 1 FROM migrations WHERE name = ?");
  const insertMigration = database.prepare("INSERT INTO migrations (name) VALUES (?)");

  const transaction = database.transaction(() => {
    for (const migration of migrationFiles) {
      const alreadyApplied = hasMigration.get(migration);
      if (alreadyApplied) {
        continue;
      }

      const migrationSql = fs.readFileSync(path.join(migrationsDir, migration), "utf8");
      database.exec(migrationSql);
      insertMigration.run(migration);
    }
  });

  transaction();

  const invoiceRows = database
    .prepare("SELECT id, squad_json FROM invoices")
    .all();

  const upsertMemberEvent = database.prepare(
    `INSERT INTO team_member_events (member_name, invoice_id, assigned_role, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(member_name, invoice_id) DO UPDATE SET
       assigned_role = excluded.assigned_role,
       updated_at = datetime('now')`
  );

  const backfillTransaction = database.transaction(() => {
    for (const invoice of invoiceRows) {
      let squad = [];
      try {
        const parsed = JSON.parse(invoice.squad_json || "[]");
        squad = Array.isArray(parsed) ? parsed : [];
      } catch (_error) {
        squad = [];
      }

      const uniqueByName = new Map();
      for (const member of squad) {
        const memberName = String(member?.name || "").trim();
        if (!memberName) {
          continue;
        }

        const assignedRole = String(member?.role || "").trim() || null;
        uniqueByName.set(memberName.toLowerCase(), { memberName, assignedRole });
      }

      for (const value of uniqueByName.values()) {
        upsertMemberEvent.run(value.memberName, invoice.id, value.assignedRole);
      }
    }
  });

  backfillTransaction();
}

function initializeDatabase(dataDirectory) {
  if (db) {
    return db;
  }

  ensureDir(dataDirectory);
  const dbPath = path.join(dataDirectory, "invoice_database");
  db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  runMigrations(db);

  return db;
}

function getDb() {
  if (!db) {
    throw new Error("Database not initialized. Call initializeDatabase first.");
  }

  return db;
}

module.exports = { initializeDatabase, getDb };
