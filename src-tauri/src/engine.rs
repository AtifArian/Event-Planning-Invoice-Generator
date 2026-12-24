//! Invoices, payments, team members and backups. Every screen action comes through `call`.
use crate::db::{self, Result, bind, row, rows, run, text};
use crate::validate::{self, Field};
use rusqlite::{Connection, params, params_from_iter};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};

const TERMS: &str = "pdf.defaultTerms";
const DEFAULT_TERMS: &str = "Final media delivery may take up to 45 business days from the final event date.
For every extra hour of coverage beyond the agreed schedule, a fee of ৳ 2,000 will be charged.
Booking advance is non-refundable and required to secure your event dates.";

pub struct Engine {
    pub(crate) db: Connection,
    dir: PathBuf,
}

/// A text field, or "" when it is missing or not text.
pub(crate) fn s<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

pub(crate) fn n(value: &Value) -> f64 {
    value.as_f64().unwrap_or_default()
}

/// Rounds to whole paisa, so adding up part payments never leaves a stray fraction.
pub(crate) fn money(amount: f64) -> f64 {
    (amount * 100.0).round() / 100.0
}

/// Empty text is stored as NULL.
pub(crate) fn filled(text: &str) -> Option<&str> {
    (!text.is_empty()).then_some(text)
}

const MATCHES: &str = "(invoice_number LIKE ?1 OR client_name LIKE ?1 OR created_at LIKE ?1)";

fn pattern(query: &str) -> String {
    if trim(query).is_empty() { "%".into() } else { format!("%{query}%") }
}

/// JavaScript's `trim`, which also removes a byte order mark.
pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn parse_list(json: &str) -> Value {
    serde_json::from_str(json).ok().filter(Value::is_array).unwrap_or_else(|| json!([]))
}

/// One entry per name, ignoring case; the last spelling and role win.
fn squad_members(squad: &Value) -> Vec<(&str, Option<&str>)> {
    let mut members: Vec<(String, &str, Option<&str>)> = Vec::new();
    for member in list(squad) {
        let name = trim(s(member, "name"));
        if name.is_empty() {
            continue;
        }
        let key = name.to_lowercase();
        let role = filled(trim(s(member, "role")));
        match members.iter_mut().find(|m| m.0 == key) {
            Some(found) => (found.1, found.2) = (name, role),
            None => members.push((key, name, role)),
        }
    }
    members.into_iter().map(|(_, name, role)| (name, role)).collect()
}

fn itinerary_for(kind: &str, itinerary: &Value, date: &str, venue: &str) -> Value {
    if kind != "wedding" {
        return json!([]);
    }
    let field = |entry: &Value, key| trim(s(entry, key)).to_string();
    let entries: Vec<Value> = list(itinerary)
        .iter()
        .map(|e| json!({ "title": field(e, "title"), "venue": field(e, "venue"), "date": field(e, "date"), "time": field(e, "time") }))
        .filter(|e| ["title", "venue", "date", "time"].iter().any(|k| !s(e, k).is_empty()))
        .collect();
    if entries.is_empty() && !(date.is_empty() && venue.is_empty()) {
        return json!([{ "title": "", "venue": venue, "date": date, "time": "" }]);
    }
    entries.into()
}

fn checked(fields: &[Field], input: &Value) -> Result<Value> {
    validate::check(fields, input).map(Value::Object).map_err(|paths| format!("invalid: {}", paths.join(", ")))
}

fn member_id(value: &Value) -> Result<i64> {
    value.as_i64().filter(|id| *id > 0).ok_or_else(|| "Valid team member id is required.".into())
}

/// Runs `work` completely or not at all.
pub(crate) fn atomic<T>(db: &Connection, work: impl FnOnce() -> Result<T>) -> Result<T> {
    let tx = db.unchecked_transaction().map_err(text)?;
    let done = work()?;
    tx.commit().map_err(text)?;
    Ok(done)
}

impl Engine {
    /// Opens the data folder. The first time a new app version sees it, a copy of the database is kept.
    pub fn open(dir: &Path, version: &str) -> Result<Self> {
        let existing = dir.join("invoice_database").exists();
        let engine = Self { db: db::open(dir)?, dir: dir.to_path_buf() };
        if existing && engine.setting("app.version")?.as_deref() != Some(version) {
            engine.keep_copy(&format!("before-{version}"))?;
        }
        engine.set_setting("app.version", version)?;
        db::once(&engine.db, "002_link_squads", || {
            for invoice in rows(&engine.db, "SELECT id, squad_json FROM invoices", [])? {
                engine.link_squad(s(&invoice, "id"), &parse_list(s(&invoice, "squad_json")))?;
            }
            Ok(())
        })?;
        // The old app kept its default terms outside the database, but every invoice stores the terms
        // it was made with, so the newest one carries them over.
        db::once(&engine.db, "003_default_terms", || {
            let sql = "SELECT terms_text AS t FROM invoices WHERE terms_text <> '' ORDER BY datetime(created_at) DESC LIMIT 1";
            match row(&engine.db, sql, [])? {
                Some(newest) => engine.set_setting(TERMS, s(&newest, "t")),
                None => Ok(()),
            }
        })?;
        db::once(&engine.db, "004_accounts", || {
            engine.db.execute_batch(include_str!("../migrations/004_accounts.sql")).map_err(text)
        })?;
        Ok(engine)
    }

    /// Saves a complete copy of the database in the "backups" folder next to it.
    pub fn keep_copy(&self, label: &str) -> Result<()> {
        let folder = self.dir.join("backups");
        std::fs::create_dir_all(&folder).map_err(text)?;
        let file = folder.join(format!("{label}-{}.db", chrono::Local::now().format("%Y%m%d-%H%M%S-%3f")));
        run(&self.db, "VACUUM INTO ?", [file.to_string_lossy()]).map(drop)
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        let found = row(&self.db, "SELECT value FROM app_settings WHERE key = ?", [key])?;
        Ok(found.map(|r| s(&r, "value").to_string()).filter(|v| !v.is_empty()))
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        run(
            &self.db,
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            [key, value],
        )
        .map(drop)
    }

    pub fn log_backup(&self, status: &str, message: &str) -> Result<()> {
        let sql = "INSERT INTO backup_logs (provider, status, message) VALUES ('google-drive', ?, ?)";
        run(&self.db, sql, [status, message]).map(drop)
    }

    pub fn last_backup(&self) -> Result<Value> {
        Ok(row(&self.db, "SELECT * FROM backup_logs ORDER BY id DESC LIMIT 1", [])?.unwrap_or_default())
    }

    pub fn call(&self, channel: &str, arg: &Value) -> Result<Value> {
        let id = arg.as_str().unwrap_or_default();
        match channel {
            "invoice:create" => self.create(&checked(validate::INVOICE_CREATE, arg)?),
            "invoice:update" => self.update(&checked(validate::INVOICE_UPDATE, arg)?),
            "invoice:get" => self.get(id),
            "invoice:list" => self.list(
                arg["segment"].as_str().unwrap_or("pending"),
                s(arg, "query"),
                arg["limit"].as_i64().unwrap_or(-1),
            ),
            "invoice:counts" => self.counts(s(arg, "query")),
            "invoice:mark-complete" => self.mark_complete(id),
            "invoice:move-to-trash" => self.trash(s(arg, "invoiceId"), arg["deletedBy"].as_str().unwrap_or("system")),
            "invoice:restore" => self.restore(id),
            "invoice:delete-permanent" => self.delete(id),
            "payment:add" => {
                self.pay(&checked(validate::PAYMENT_ADD, arg)?, arg["allowOverpayment"] == Value::Bool(true))
            }
            "payment:remove" => self.unpay(arg.as_i64().unwrap_or_default()),
            "payment:list" => Ok(self.payments(id)?.into()),
            "team-member:list" => self.members(),
            "team-member:upsert" => self.save_member(arg),
            "team-member:delete" => {
                let id = member_id(arg)?;
                let deleted = run(&self.db, "DELETE FROM team_members WHERE id = ?", [id])? > 0;
                Ok(json!({ "deleted": deleted, "memberId": id }))
            }
            "team-member:events" => self.member_events(member_id(arg)?),
            "terms:get" => Ok(self.setting(TERMS)?.unwrap_or_else(|| DEFAULT_TERMS.into()).into()),
            "terms:set" => {
                self.set_setting(TERMS, trim(id))?;
                self.call("terms:get", &Value::Null)
            }
            _ => self.call_accounts(channel, arg),
        }
    }

    fn atomic<T>(&self, work: impl FnOnce() -> Result<T>) -> Result<T> {
        atomic(&self.db, work)
    }

    fn link_squad(&self, invoice_id: &str, squad: &Value) -> Result<()> {
        for (name, role) in squad_members(squad) {
            run(
                &self.db,
                "INSERT INTO team_member_events (member_name, invoice_id, assigned_role, updated_at)
                 VALUES (?, ?, ?, datetime('now'))
                 ON CONFLICT(member_name, invoice_id) DO UPDATE SET
                   assigned_role = excluded.assigned_role, updated_at = excluded.updated_at",
                params![name, invoice_id, role],
            )?;
        }
        Ok(())
    }

    fn relink_squad(&self, invoice_id: &str, squad: &Value) -> Result<()> {
        run(&self.db, "DELETE FROM team_member_events WHERE invoice_id = ?", [invoice_id])?;
        self.link_squad(invoice_id, squad)
    }

    fn add_items(&self, invoice_id: &str, items: &Value) -> Result<()> {
        for item in list(items) {
            let (quantity, price) = (n(&item["quantity"]), n(&item["unitPrice"]));
            run(
                &self.db,
                "INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)",
                params![invoice_id, s(item, "description"), quantity, price, quantity * price],
            )?;
        }
        Ok(())
    }

    fn new_number(&self, kind: &str) -> Result<String> {
        let prefix = if kind == "wedding" { "WED" } else { "BDAY" };
        let today = row(&self.db, "SELECT strftime('%Y%m%d', 'now', 'localtime') AS d", [])?.unwrap_or_default();
        for _ in 0..20 {
            let random = uuid::Uuid::new_v4().into_bytes();
            let code: String = random[..4]
                .iter()
                .map(|b| char::from(b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"[usize::from(*b) % 36]))
                .collect();
            let number = format!("{prefix}-{}-{code}", s(&today, "d"));
            if row(&self.db, "SELECT 1 FROM invoices WHERE invoice_number = ?", [&number])?.is_none() {
                return Ok(number);
            }
        }
        Err("Unable to generate unique invoice number. Please retry.".into())
    }

    fn create(&self, input: &Value) -> Result<Value> {
        let id = uuid::Uuid::new_v4().to_string();
        let kind = s(input, "type");
        let total = n(&input["totalAmount"]);
        let advance = n(&input["advanceAmount"]);
        let due = money(total - advance).max(0.0);
        let number = self.new_number(kind)?;
        let (date, venue) = (s(input, "eventDate"), s(input, "eventVenue"));
        self.atomic(|| {
            run(
                &self.db,
                "INSERT INTO invoices (id, type, invoice_number, client_name, client_phone, client_email, total_amount,
                   paid_total, due_amount, status, advance_amount, event_date, event_venue, notes, terms_text, squad_json,
                   itinerary_json, advance_account_id, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))",
                params![
                    id,
                    kind,
                    number,
                    s(input, "clientName"),
                    filled(s(input, "clientPhone")),
                    filled(s(input, "clientEmail")),
                    total,
                    advance,
                    due,
                    if due > 0.0 { "pending" } else { "completed" },
                    advance,
                    filled(date),
                    filled(venue),
                    filled(s(input, "notes")),
                    filled(s(input, "termsText")),
                    input["squad"].to_string(),
                    itinerary_for(kind, &input["itinerary"], date, venue).to_string(),
                    filled(s(input, "advanceAccountId")),
                ],
            )?;
            self.add_items(&id, &input["items"])?;
            self.relink_squad(&id, &input["squad"])
        })?;
        self.get(&id)
    }

    pub fn get(&self, id: &str) -> Result<Value> {
        let Some(mut invoice) = row(&self.db, "SELECT * FROM invoices WHERE id = ?", [id])? else {
            return Ok(Value::Null);
        };
        let saved = parse_list(s(&invoice, "itinerary_json"));
        let itinerary =
            itinerary_for(s(&invoice, "type"), &saved, s(&invoice, "event_date"), s(&invoice, "event_venue"));
        invoice["squad"] = parse_list(s(&invoice, "squad_json"));
        invoice["itinerary"] = itinerary;
        invoice["items"] =
            rows(&self.db, "SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC", [id])?.into();
        invoice["payments"] = self.payments(id)?.into();
        Ok(invoice)
    }

    fn list(&self, segment: &str, query: &str, limit: i64) -> Result<Value> {
        let filter = match segment {
            "trash" => "is_deleted = 1",
            "all" => "is_deleted = 0",
            "unpaid" => "is_deleted = 0 AND due_amount > 0",
            "paid" => "is_deleted = 0 AND due_amount = 0",
            "completed" => "is_deleted = 0 AND status = 'completed'",
            _ => "is_deleted = 0 AND status = 'pending'",
        };
        let sql =
            format!("SELECT * FROM invoices WHERE {filter} AND {MATCHES} ORDER BY datetime(created_at) DESC LIMIT ?2");
        Ok(rows(&self.db, &sql, params![pattern(query), limit])?.into())
    }

    /// How many invoices each tab holds for this search, and what is still owed.
    fn counts(&self, query: &str) -> Result<Value> {
        let sql = format!(
            "SELECT COUNT(*) FILTER (WHERE is_deleted = 0) AS \"all\",
                    COUNT(*) FILTER (WHERE is_deleted = 0 AND due_amount > 0) AS unpaid,
                    COUNT(*) FILTER (WHERE is_deleted = 0 AND due_amount = 0) AS paid,
                    COUNT(*) FILTER (WHERE is_deleted = 1) AS trash,
                    COALESCE(SUM(due_amount) FILTER (WHERE is_deleted = 0), 0) AS due
             FROM invoices WHERE {MATCHES}"
        );
        Ok(row(&self.db, &sql, [pattern(query)])?.unwrap_or_default())
    }

    fn update(&self, input: &Value) -> Result<Value> {
        let id = s(input, "invoiceId");
        let old = self.get(id)?;
        if old.is_null() {
            return Err("Invoice not found".into());
        }
        let pick = |key: &str, column: &str| input.get(key).unwrap_or(&old[column]).clone();
        let words = |key: &str, column: &str| pick(key, column).as_str().unwrap_or_default().to_string();

        let total = n(&pick("totalAmount", "total_amount"));
        let advance = n(&pick("advanceAmount", "advance_amount"));
        let paid = list(&old["payments"]).iter().map(|p| n(&p["amount"])).sum::<f64>() + advance;
        let paid = money(paid);
        let due = money(total - paid).max(0.0);
        let status = input["status"].as_str().unwrap_or(if due > 0.0 { "pending" } else { "completed" });
        let (date, venue) = (words("eventDate", "event_date"), words("eventVenue", "event_venue"));
        let squad = pick("squad", "squad");
        let itinerary = itinerary_for(s(&old, "type"), &pick("itinerary", "itinerary"), &date, &venue);
        self.atomic(|| {
            run(
                &self.db,
                "UPDATE invoices SET client_name = ?, client_phone = ?, client_email = ?, total_amount = ?, paid_total = ?,
                   due_amount = ?, status = ?, advance_amount = ?, event_date = ?, event_venue = ?, notes = ?, terms_text = ?,
                   squad_json = ?, itinerary_json = ?, advance_account_id = ?, updated_at = datetime('now') WHERE id = ?",
                params![
                    words("clientName", "client_name"),
                    filled(&words("clientPhone", "client_phone")),
                    filled(&words("clientEmail", "client_email")),
                    total,
                    paid,
                    due,
                    status,
                    advance,
                    filled(&date),
                    filled(&venue),
                    filled(&words("notes", "notes")),
                    filled(&words("termsText", "terms_text")),
                    squad.to_string(),
                    itinerary.to_string(),
                    filled(&words("advanceAccountId", "advance_account_id")),
                    id,
                ],
            )?;
            if input["items"].is_array() {
                run(&self.db, "DELETE FROM invoice_items WHERE invoice_id = ?", [id])?;
                self.add_items(id, &input["items"])?;
            }
            self.relink_squad(id, &squad)
        })?;
        self.get(id)
    }

    fn mark_complete(&self, id: &str) -> Result<Value> {
        let invoice = self.get(id)?;
        if invoice.is_null() {
            return Err("Invoice not found".into());
        }
        if n(&invoice["due_amount"]) > 0.0 {
            return Err("Cannot mark complete until due amount is zero".into());
        }
        run(&self.db, "UPDATE invoices SET status = 'completed', updated_at = datetime('now') WHERE id = ?", [id])?;
        self.get(id)
    }

    fn trash(&self, id: &str, by: &str) -> Result<Value> {
        run(
            &self.db,
            "UPDATE invoices SET is_deleted = 1, deleted_at = datetime('now'), deleted_by = ?, updated_at = datetime('now') WHERE id = ?",
            [by, id],
        )?;
        self.get(id)
    }

    fn restore(&self, id: &str) -> Result<Value> {
        run(
            &self.db,
            "UPDATE invoices SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL, updated_at = datetime('now') WHERE id = ?",
            [id],
        )?;
        self.get(id)
    }

    /// Items, payments and squad links go with it (ON DELETE CASCADE).
    fn delete(&self, id: &str) -> Result<Value> {
        run(&self.db, "DELETE FROM invoices WHERE id = ?", [id])?;
        Ok(json!({ "invoiceId": id, "deleted": true }))
    }

    fn payments(&self, id: &str) -> Result<Vec<Value>> {
        rows(&self.db, "SELECT * FROM invoice_payments WHERE invoice_id = ? ORDER BY id ASC", [id])
    }

    fn pay(&self, input: &Value, allow_overpayment: bool) -> Result<Value> {
        let id = s(input, "invoiceId");
        let sql = "SELECT * FROM invoices WHERE id = ?";
        let invoice = row(&self.db, sql, [id])?.ok_or("Invoice not found")?;
        if invoice["is_deleted"] != 0 {
            return Err("Cannot add payment to a trashed invoice".into());
        }
        let amount = n(&input["amount"]);
        let left = money(n(&invoice["due_amount"]) - amount);
        if left < 0.0 && !allow_overpayment {
            return Err("Payment exceeds due amount".into());
        }
        let due = left.max(0.0);
        self.atomic(|| {
            run(
                &self.db,
                "INSERT INTO invoice_payments (invoice_id, payment_label, amount, paid_on, note, account_id)
                 VALUES (?1, 'payment-' || (SELECT COUNT(*) + 1 FROM invoice_payments WHERE invoice_id = ?1), ?2,
                         COALESCE(?3, date('now', 'localtime')), ?4, ?5)",
                params![id, amount, filled(s(input, "paidOn")), filled(s(input, "note")), filled(s(input, "accountId"))],
            )?;
            run(
                &self.db,
                "UPDATE invoices SET paid_total = ?1, due_amount = ?2,
                   status = CASE WHEN ?2 = 0 THEN status ELSE 'pending' END, updated_at = datetime('now') WHERE id = ?3",
                params![money(n(&invoice["paid_total"]) + amount), due, id],
            )
        })?;
        Ok(json!({ "invoice": row(&self.db, sql, [id])?, "payments": self.payments(id)? }))
    }

    /// Takes a payment back off its invoice (the Undo after adding one).
    fn unpay(&self, payment_id: i64) -> Result<Value> {
        let payment = row(&self.db, "SELECT invoice_id FROM invoice_payments WHERE id = ?", [payment_id])?;
        let payment = payment.ok_or("Payment not found")?;
        let id = s(&payment, "invoice_id");
        self.atomic(|| {
            run(&self.db, "DELETE FROM invoice_payments WHERE id = ?", [payment_id])?;
            let invoice = self.get(id)?;
            let paid = list(&invoice["payments"]).iter().map(|p| n(&p["amount"])).sum::<f64>();
            let paid = money(paid + n(&invoice["advance_amount"]));
            run(
                &self.db,
                "UPDATE invoices SET paid_total = ?1, due_amount = ?2,
                   status = CASE WHEN ?2 = 0 THEN status ELSE 'pending' END, updated_at = datetime('now') WHERE id = ?3",
                params![paid, money(n(&invoice["total_amount"]) - paid).max(0.0), id],
            )
        })?;
        self.get(id)
    }

    fn members(&self) -> Result<Value> {
        let sql =
            "SELECT id, name, role, phone, created_at, updated_at FROM team_members ORDER BY lower(name) ASC, id ASC";
        Ok(rows(&self.db, sql, [])?.into())
    }

    fn save_member(&self, input: &Value) -> Result<Value> {
        let (name, phone) = (trim(s(input, "name")), trim(s(input, "phone")));
        if name.is_empty() {
            return Err("Team member name is required.".into());
        }
        if phone.is_empty() {
            return Err("Phone number is required.".into());
        }
        run(
            &self.db,
            "INSERT INTO team_members (name, role, phone, updated_at) VALUES (?, ?, ?, datetime('now'))
             ON CONFLICT(name) DO UPDATE SET role = excluded.role, phone = excluded.phone, updated_at = excluded.updated_at",
            [name, filled(trim(s(input, "role"))).unwrap_or("Unassigned"), phone],
        )?;
        let sql = "SELECT id, name, role, phone, created_at, updated_at FROM team_members WHERE name = ?";
        Ok(row(&self.db, sql, [name])?.unwrap_or_default())
    }

    fn member_events(&self, id: i64) -> Result<Value> {
        let sql =
            "SELECT i.id AS invoice_id, i.invoice_number, i.type, i.client_name, i.event_date, i.event_venue, i.status,
                          i.created_at, e.assigned_role
                   FROM team_members m
                   JOIN team_member_events e ON e.member_name = m.name
                   JOIN invoices i ON i.id = e.invoice_id
                   WHERE m.id = ? AND i.is_deleted = 0
                   ORDER BY COALESCE(i.event_date, '') = '', i.event_date DESC, datetime(i.created_at) DESC";
        Ok(rows(&self.db, sql, [id])?.into())
    }

    /// Everything a backup file holds.
    pub fn snapshot(&self) -> Result<Value> {
        let all = |table: &str| rows(&self.db, &format!("SELECT * FROM {table}"), []);
        let now = row(&self.db, "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS t", [])?.unwrap_or_default();
        Ok(json!({
            "exportedAt": now["t"],
            "invoices": all("invoices")?,
            "invoiceItems": all("invoice_items")?,
            "invoicePayments": all("invoice_payments")?,
            "templates": all("templates")?,
            "teamMembers": all("team_members")?,
            "teamMemberEvents": all("team_member_events")?,
            "accounts": all("accounts")?,
            "transactions": all("transactions")?,
        }))
    }

    /// Adds a backup's data. Invoices already here are replaced when `overwrite`, else left alone.
    pub fn import(&self, data: &Value, overwrite: bool) -> Result<Value> {
        self.atomic(|| self.import_all(data, overwrite))?;
        Ok(json!({ "imported": true }))
    }

    fn insert(&self, table: &str, tail: &str, record: &Map<String, Value>) -> Result<()> {
        let columns: Vec<&str> = record.keys().map(String::as_str).collect();
        let marks = vec!["?"; columns.len()].join(", ");
        let sql = format!("INSERT INTO {table} ({}) VALUES ({marks}) {tail}", columns.join(", "));
        let values = record.values().map(bind).collect::<Result<Vec<_>>>()?;
        run(&self.db, &sql, params_from_iter(values)).map(drop)
    }

    fn import_all(&self, data: &Value, overwrite: bool) -> Result<()> {
        let now =
            row(&self.db, "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS t", [])?.unwrap_or_default()["t"].clone();
        let or = |value: &Value, fallback: Value| if value.is_null() { fallback } else { value.clone() };
        self.import_accounts(data, overwrite)?;
        let mut added: Vec<(&str, Value)> = Vec::new();

        for invoice in list(&data["invoices"]) {
            let id = s(invoice, "id");
            if row(&self.db, "SELECT 1 FROM invoices WHERE id = ?", [id])?.is_some() {
                if !overwrite {
                    continue;
                }
                self.delete(id)?;
            }
            let squad = match serde_json::from_str::<Value>(
                invoice["squad_json"].as_str().filter(|t| !t.is_empty()).unwrap_or("[]"),
            ) {
                Ok(parsed) if parsed.is_array() => parsed,
                Ok(_) => json!([]),
                Err(_) => Some(&invoice["squad"]).filter(|v| v.is_array()).cloned().unwrap_or_else(|| json!([])),
            };
            let mut record = Map::new();
            for column in [
                "id",
                "type",
                "invoice_number",
                "client_name",
                "client_phone",
                "client_email",
                "total_amount",
                "paid_total",
                "due_amount",
                "status",
                "is_deleted",
                "deleted_at",
                "deleted_by",
                "advance_amount",
                "event_date",
                "event_venue",
                "notes",
                "terms_text",
                "squad_json",
                "itinerary_json",
                "advance_account_id",
                "created_at",
                "updated_at",
            ] {
                let value = match column {
                    "client_phone" | "client_email" | "advance_account_id" | "event_date" | "event_venue" | "notes" => {
                        invoice[column].clone()
                    }
                    "advance_amount" => or(&invoice[column], json!(0)),
                    "terms_text" => or(&invoice[column], invoice["termsText"].clone()),
                    "squad_json" => or(&invoice[column], squad.to_string().into()),
                    "itinerary_json" => {
                        let entries = Some(&invoice["itinerary"]).filter(|v| v.is_array()).cloned();
                        or(&invoice[column], entries.unwrap_or_else(|| json!([])).to_string().into())
                    }
                    _ => invoice.get(column).cloned().ok_or_else(|| format!("Missing named parameter \"{column}\""))?,
                };
                record.insert(column.into(), value);
            }
            self.insert("invoices", "", &record)?;
            added.push((id, squad));
        }
        let is_added = |record: &Value| added.iter().any(|(id, _)| *id == s(record, "invoice_id"));

        for item in list(&data["invoiceItems"]).iter().filter(|r| is_added(r)) {
            let copy = ["invoice_id", "description", "quantity", "unit_price", "line_total"];
            let record = copy.iter().map(|c| ((*c).to_string(), item[*c].clone())).collect();
            self.insert("invoice_items", "", &record)?;
        }
        for payment in list(&data["invoicePayments"]).iter().filter(|r| is_added(r)) {
            let copy = ["invoice_id", "payment_label", "amount", "paid_on", "note", "account_id"];
            let mut record: Map<_, _> = copy.iter().map(|c| ((*c).to_string(), payment[*c].clone())).collect();
            record.insert("created_at".into(), or(&payment["created_at"], now.clone()));
            self.insert("invoice_payments", "", &record)?;
        }
        for template in list(&data["templates"]) {
            let id = trim(s(template, "id"));
            if id.is_empty() {
                continue;
            }
            let mut record = Map::new();
            record.insert("id".into(), id.into());
            for column in ["template_type", "name", "content_json"] {
                record.insert(column.into(), template[column].clone());
            }
            for column in ["created_at", "updated_at"] {
                record.insert(column.into(), or(&template[column], now.clone()));
            }
            let replace = "ON CONFLICT(id) DO UPDATE SET template_type = excluded.template_type, name = excluded.name,
                             content_json = excluded.content_json, updated_at = excluded.updated_at";
            self.insert("templates", replace, &record)?;
        }
        for member in list(&data["teamMembers"]) {
            let (name, phone) = (trim(s(member, "name")), trim(s(member, "phone")));
            if name.is_empty() || phone.is_empty() {
                continue;
            }
            let mut record = Map::new();
            record.insert("name".into(), name.into());
            record.insert("role".into(), or(&member["role"], "Unassigned".into()));
            record.insert("phone".into(), phone.into());
            for column in ["created_at", "updated_at"] {
                record.insert(column.into(), or(&member[column], now.clone()));
            }
            let replace = "ON CONFLICT(name) DO UPDATE SET role = excluded.role, phone = excluded.phone, updated_at = excluded.updated_at";
            self.insert("team_members", replace, &record)?;
        }

        let link = |name: &str, id: &str, role: Option<&str>, at: &Value| {
            run(
                &self.db,
                "INSERT INTO team_member_events (member_name, invoice_id, assigned_role, updated_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT(member_name, invoice_id) DO UPDATE SET
                   assigned_role = excluded.assigned_role, updated_at = excluded.updated_at",
                params![name, id, role, bind(at)?],
            )
        };
        let links = list(&data["teamMemberEvents"]);
        for event in links.iter().filter(|r| is_added(r)) {
            let name = trim(filled(s(event, "member_name")).unwrap_or(s(event, "memberName")));
            if !name.is_empty() {
                link(
                    name,
                    s(event, "invoice_id"),
                    filled(trim(s(event, "assigned_role"))),
                    &or(&event["updated_at"], now.clone()),
                )?;
            }
        }
        if links.is_empty() {
            for (id, squad) in &added {
                for (name, role) in squad_members(squad) {
                    link(name, id, role, &now)?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine() -> (Engine, PathBuf) {
        let dir = std::env::temp_dir().join(format!("planner-test-{}", uuid::Uuid::new_v4()));
        (Engine::open(&dir, "1").unwrap(), dir)
    }

    fn invoice(engine: &Engine, total: f64) -> String {
        let input = json!({ "clientName": "A", "totalAmount": total, "termsText": "Mine",
                            "items": [{ "description": "x", "quantity": 1, "unitPrice": total }] });
        s(&engine.call("invoice:create", &input).unwrap(), "id").to_string()
    }

    #[test]
    fn part_payments_add_up_exactly() {
        let (e, _) = engine();
        for parts in [[33.4, 33.4, 33.3], [10.1, 20.2, 69.8], [0.1, 0.2, 99.8]] {
            let id = invoice(&e, 100.1);
            for amount in parts {
                e.call("payment:add", &json!({ "invoiceId": id, "amount": amount })).unwrap();
            }
            let paid = e.get(&id).unwrap();
            assert_eq!((n(&paid["due_amount"]), n(&paid["paid_total"])), (0.0, 100.1));
            let extra = json!({ "invoiceId": id, "amount": 0.01 });
            assert_eq!(e.call("payment:add", &extra).unwrap_err(), "Payment exceeds due amount");
        }
    }

    #[test]
    fn undoing_a_payment_restores_the_balance() {
        let (e, _) = engine();
        let id = invoice(&e, 500.0);
        let paid = e.call("payment:add", &json!({ "invoiceId": id, "amount": 500 })).unwrap();
        e.call("invoice:mark-complete", &json!(id)).unwrap();
        let back = e.call("payment:remove", &paid["payments"][0]["id"]).unwrap();
        assert_eq!((n(&back["due_amount"]), n(&back["paid_total"]), s(&back, "status")), (500.0, 0.0, "pending"));
    }

    #[test]
    fn tabs_counts_and_limit_agree() {
        let (e, _) = engine();
        let ids: Vec<String> = (0..5).map(|_| invoice(&e, 10.0)).collect();
        e.call("payment:add", &json!({ "invoiceId": ids[0], "amount": 10 })).unwrap();
        e.call("invoice:move-to-trash", &json!({ "invoiceId": ids[1] })).unwrap();
        let counts = e.call("invoice:counts", &json!({})).unwrap();
        assert_eq!(counts, json!({ "all": 4, "unpaid": 3, "paid": 1, "trash": 1, "due": 30.0 }));
        for tab in ["all", "unpaid", "paid", "trash"] {
            let found = e.call("invoice:list", &json!({ "segment": tab })).unwrap();
            assert_eq!(list(&found).len() as i64, counts[tab].as_i64().unwrap(), "{tab}");
        }
        assert_eq!(list(&e.call("invoice:list", &json!({ "segment": "all", "limit": 2 })).unwrap()).len(), 2);
    }

    #[test]
    fn a_new_version_keeps_a_copy_and_carries_the_terms_over() {
        let (e, dir) = engine();
        invoice(&e, 10.0);
        e.db.execute("DELETE FROM migrations WHERE name = '003_default_terms'", []).unwrap();
        drop(e);
        let copies = || std::fs::read_dir(dir.join("backups")).map_or(0, Iterator::count);
        assert_eq!(copies(), 0);
        let e = Engine::open(&dir, "2").unwrap();
        assert_eq!(copies(), 1);
        assert_eq!(e.call("terms:get", &Value::Null).unwrap(), "Mine");
        drop(e);
        Engine::open(&dir, "2").unwrap();
        assert_eq!(copies(), 1);
    }
}
