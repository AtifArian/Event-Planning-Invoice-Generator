//! Opens the invoice database and turns rows into JSON.
use rusqlite::{Connection, Params, types::ValueRef};
use serde_json::{Map, Value};
use std::path::Path;

pub type Result<T> = std::result::Result<T, String>;

pub fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

pub fn open(dir: &Path) -> Result<Connection> {
    std::fs::create_dir_all(dir).map_err(text)?;
    let db = Connection::open(dir.join("invoice_database")).map_err(text)?;
    db.pragma_update(None, "journal_mode", "WAL").map_err(text)?;
    db.pragma_update(None, "foreign_keys", true).map_err(text)?;
    db.execute_batch(include_str!("../migrations/001_init.sql")).map_err(text)?;
    db.execute("INSERT OR IGNORE INTO migrations (name) VALUES ('001_init.sql')", []).map_err(text)?;
    Ok(db)
}

/// Runs a one-time upgrade step, in a transaction, and remembers that it ran.
pub fn once(db: &Connection, name: &str, step: impl FnOnce() -> Result<()>) -> Result<()> {
    let done = db.prepare("SELECT 1 FROM migrations WHERE name = ?").and_then(|mut s| s.exists([name]));
    if done.map_err(text)? {
        return Ok(());
    }
    let tx = db.unchecked_transaction().map_err(text)?;
    step()?;
    tx.execute("INSERT INTO migrations (name) VALUES (?)", [name]).map_err(text)?;
    tx.commit().map_err(text)
}

pub fn rows(db: &Connection, sql: &str, params: impl Params) -> Result<Vec<Value>> {
    let mut statement = db.prepare_cached(sql).map_err(text)?;
    let names: Vec<String> = statement.column_names().iter().map(|n| (*n).to_string()).collect();
    let mut found = statement.query(params).map_err(text)?;
    let mut list = Vec::new();
    while let Some(row) = found.next().map_err(text)? {
        let mut object = Map::new();
        for (i, name) in names.iter().enumerate() {
            let value = match row.get_ref(i).map_err(text)? {
                ValueRef::Null | ValueRef::Blob(_) => Value::Null,
                ValueRef::Integer(n) => n.into(),
                ValueRef::Real(n) => n.into(),
                ValueRef::Text(t) => String::from_utf8_lossy(t).into(),
            };
            object.insert(name.clone(), value);
        }
        list.push(object.into());
    }
    Ok(list)
}

pub fn row(db: &Connection, sql: &str, params: impl Params) -> Result<Option<Value>> {
    Ok(rows(db, sql, params)?.into_iter().next())
}

pub fn run(db: &Connection, sql: &str, params: impl Params) -> Result<usize> {
    db.prepare_cached(sql).and_then(|mut s| s.execute(params)).map_err(text)
}

/// JSON to a database value. JavaScript numbers are doubles, so numbers bind as REAL
/// and SQLite's column types turn whole ones back into integers.
pub fn bind(value: &Value) -> Result<rusqlite::types::Value> {
    use rusqlite::types::Value as Sql;
    match value {
        Value::Null => Ok(Sql::Null),
        Value::Number(n) => Ok(Sql::Real(n.as_f64().unwrap_or_default())),
        Value::String(s) => Ok(Sql::Text(s.clone())),
        _ => Err("SQLite3 can only bind numbers, strings, bigints, buffers, and null".into()),
    }
}
