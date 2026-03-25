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
}

function initializeDatabase(dataDirectory) {
  if (db) {
    return db;
  }

  ensureDir(dataDirectory);
  const dbPath = path.join(dataDirectory, "planner.db");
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
