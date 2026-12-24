//! Accounts: where money is kept, what came in, what was spent, and what is left.
use crate::db::{Result, bind, row, rows, run, text};
use crate::engine::{Engine, atomic, filled, money, n, s, trim};
use chrono::{Local, NaiveDate};
use rusqlite::{named_params, params};
use serde_json::{Value, json};

const TYPES: [&str; 4] = ["cash", "mobile", "bank", "card"];

/// Rows of the ledger that match the filters. Every filter is optional.
const FILTER: &str = "(:from = '' OR l.date >= :from) AND (:to = '' OR l.date <= :to)
  AND (:kind = '' OR l.kind = :kind OR (:kind = 'client' AND l.kind IN ('payment', 'advance')))
  AND (:account = '' OR l.account_id = :account OR l.to_account_id = :account
       OR (:account = 'none' AND l.account_id IS NULL))
  AND (:invoice = '' OR l.invoice_id = :invoice)
  AND (:query = '' OR l.payee LIKE '%' || :query || '%' OR l.category LIKE '%' || :query || '%'
       OR l.note LIKE '%' || :query || '%')";

/// Runs a ledger query with the filters the screen sent.
macro_rules! filtered {
    ($engine:expr, $sql:expr, $arg:expr) => {
        rows(
            &$engine.db,
            &$sql.replace("{FILTER}", FILTER),
            named_params! {
                ":from": s($arg, "from"), ":to": s($arg, "to"), ":kind": s($arg, "kind"),
                ":account": s($arg, "account"), ":invoice": s($arg, "invoiceId"), ":query": trim(s($arg, "query")),
            },
        )
    };
}

fn is_date(value: &str) -> bool {
    value.len() == 10 && NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
}

impl Engine {
    pub(crate) fn call_accounts(&self, channel: &str, arg: &Value) -> Result<Value> {
        match channel {
            "accounts:list" => self.accounts(),
            "accounts:save" => self.save_account(arg),
            "accounts:delete" => self.delete_account(arg.as_str().unwrap_or_default()),
            "ledger:list" => self.ledger(arg),
            "ledger:summary" => self.summary(arg),
            "ledger:save" => self.save_transaction(arg),
            "ledger:delete" => self.delete_transaction(arg.as_str().unwrap_or_default()),
            "ledger:assign" => self.assign(arg),
            "accounts:owed" => self.owed(),
            _ => Err(format!("Unknown action: {channel}")),
        }
    }

    /// Accounts with their current balance, plus how many entries have no account yet.
    fn accounts(&self) -> Result<Value> {
        let sql = "SELECT a.*, ROUND(a.opening_balance
                     + COALESCE((SELECT SUM(CASE WHEN kind IN ('expense', 'transfer') THEN -amount ELSE amount END)
                                 FROM ledger WHERE account_id = a.id), 0)
                     + COALESCE((SELECT SUM(amount) FROM ledger WHERE to_account_id = a.id), 0), 2) AS balance,
                   EXISTS (SELECT 1 FROM ledger WHERE account_id = a.id OR to_account_id = a.id) AS used
                   FROM accounts a ORDER BY a.archived, a.created_at, a.rowid";
        let loose = "SELECT COUNT(*) AS count, COALESCE(ROUND(SUM(CASE WHEN kind = 'expense' THEN -amount ELSE amount END), 2), 0) AS amount
                     FROM ledger WHERE account_id IS NULL";
        Ok(json!({ "accounts": rows(&self.db, sql, [])?, "unassigned": row(&self.db, loose, [])? }))
    }

    fn save_account(&self, arg: &Value) -> Result<Value> {
        let name = trim(s(arg, "name"));
        if name.is_empty() {
            return Err("Give the account a name.".into());
        }
        let kind = s(arg, "type");
        if !TYPES.contains(&kind) {
            return Err("Choose what kind of account this is.".into());
        }
        let new_id = uuid::Uuid::new_v4().to_string();
        let id = filled(s(arg, "id")).unwrap_or(&new_id);
        let taken = row(&self.db, "SELECT 1 FROM accounts WHERE name = ? AND id <> ?", [name, id])?;
        if taken.is_some() {
            return Err(format!("There is already an account called {name}."));
        }
        run(
            &self.db,
            "INSERT INTO accounts (id, name, type, details, opening_balance, show_on_invoice, archived)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, details = excluded.details,
               opening_balance = excluded.opening_balance, show_on_invoice = excluded.show_on_invoice,
               archived = excluded.archived, updated_at = datetime('now')",
            params![
                id,
                name,
                kind,
                trim(s(arg, "details")),
                money(n(&arg["opening"])),
                arg["showOnInvoice"] == true,
                arg["archived"] == true
            ],
        )?;
        Ok(id.into())
    }

    /// Accounts with history can only be archived, so old balances stay explainable.
    fn delete_account(&self, id: &str) -> Result<Value> {
        // Includes money on trashed invoices, which could still be restored.
        let sql = "SELECT 1 FROM transactions WHERE account_id = ?1 OR to_account_id = ?1
                   UNION ALL SELECT 1 FROM invoice_payments WHERE account_id = ?1
                   UNION ALL SELECT 1 FROM invoices WHERE advance_account_id = ?1";
        if row(&self.db, sql, [id])?.is_some() {
            return Err("This account has transactions. Archive it instead.".into());
        }
        run(&self.db, "DELETE FROM accounts WHERE id = ?", [id])?;
        Ok(Value::Null)
    }

    pub(crate) fn ledger(&self, arg: &Value) -> Result<Value> {
        let limit = arg["limit"].as_i64().unwrap_or(-1);
        let sql = format!(
            "SELECT l.*, i.invoice_number, i.client_name, a.name AS account, t.name AS to_account
             FROM ledger l LEFT JOIN invoices i ON i.id = l.invoice_id
             LEFT JOIN accounts a ON a.id = l.account_id LEFT JOIN accounts t ON t.id = l.to_account_id
             WHERE {{FILTER}} ORDER BY l.date DESC, datetime(l.created_at) DESC, l.id DESC LIMIT {limit}"
        );
        Ok(filtered!(self, sql, arg)?.into())
    }

    /// Totals for the chosen period. Transfers only move money, so they are neither income nor spending.
    fn summary(&self, arg: &Value) -> Result<Value> {
        let sums = "COALESCE(ROUND(SUM(l.amount) FILTER (WHERE l.kind IN ('payment', 'advance', 'income')), 2), 0) AS received,
                    COALESCE(ROUND(SUM(l.amount) FILTER (WHERE l.kind = 'expense'), 2), 0) AS spent";
        let totals = filtered!(self, format!("SELECT COUNT(*) AS count, {sums} FROM ledger l WHERE {{FILTER}}"), arg)?;
        let mut result = totals.into_iter().next().unwrap_or_default();
        result["profit"] = money(n(&result["received"]) - n(&result["spent"])).into();
        let months = format!(
            "SELECT substr(l.date, 1, 7) AS month, {sums} FROM ledger l
             WHERE {{FILTER}} AND l.kind <> 'transfer' GROUP BY 1 ORDER BY 1"
        );
        result["months"] = filtered!(self, months, arg)?.into();
        let categories = "SELECT l.category, ROUND(SUM(l.amount), 2) AS amount FROM ledger l
                          WHERE {FILTER} AND l.kind = 'expense' GROUP BY 1 ORDER BY 2 DESC, 1";
        result["categories"] = filtered!(self, categories, arg)?.into();
        let owed = "SELECT COALESCE(ROUND(SUM(due_amount), 2), 0) AS owed, COUNT(*) AS invoices
                    FROM invoices WHERE is_deleted = 0 AND due_amount > 0";
        result["outstanding"] = row(&self.db, owed, [])?.unwrap_or_default();
        Ok(result)
    }

    /// Unpaid invoices, the most urgent event first.
    fn owed(&self) -> Result<Value> {
        let sql =
            "SELECT id, invoice_number, client_name, client_phone, event_date, total_amount, paid_total, due_amount,
                     CAST(julianday(event_date) - julianday(date('now', 'localtime')) AS INTEGER) AS days
                   FROM invoices WHERE is_deleted = 0 AND due_amount > 0
                   ORDER BY COALESCE(event_date, '') = '', event_date, datetime(created_at)";
        Ok(rows(&self.db, sql, [])?.into())
    }

    fn known_account(&self, id: &str) -> Result<()> {
        let found = row(&self.db, "SELECT 1 FROM accounts WHERE id = ?", [id])?;
        found.map(drop).ok_or_else(|| "Choose an account.".into())
    }

    fn save_transaction(&self, arg: &Value) -> Result<Value> {
        let kind = s(arg, "kind");
        if !["expense", "income", "transfer"].contains(&kind) {
            return Err("Choose expense, income or transfer.".into());
        }
        let amount = money(n(&arg["amount"]));
        if amount <= 0.0 {
            return Err("Enter an amount above 0.".into());
        }
        let date = s(arg, "date");
        if !is_date(date) {
            return Err("Enter a valid date.".into());
        }
        let account = s(arg, "accountId");
        self.known_account(account)?;
        let to = (kind == "transfer").then(|| s(arg, "toAccountId"));
        if let Some(to) = to {
            self.known_account(to)?;
            if to == account {
                return Err("Choose two different accounts.".into());
            }
        }
        let category = trim(s(arg, "category"));
        if category.is_empty() && kind != "transfer" {
            return Err("Choose a category.".into());
        }
        let new_id = uuid::Uuid::new_v4().to_string();
        let id = filled(s(arg, "id")).unwrap_or(&new_id);
        run(
            &self.db,
            "INSERT INTO transactions (id, kind, date, amount, account_id, to_account_id, category, payee, invoice_id, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, date = excluded.date, amount = excluded.amount,
               account_id = excluded.account_id, to_account_id = excluded.to_account_id, category = excluded.category,
               payee = excluded.payee, invoice_id = excluded.invoice_id, note = excluded.note, updated_at = datetime('now')",
            params![
                id,
                kind,
                date,
                amount,
                account,
                to,
                if kind == "transfer" { "Transfer" } else { category },
                trim(s(arg, "payee")),
                filled(s(arg, "invoiceId")),
                trim(s(arg, "note")),
            ],
        )?;
        Ok(id.into())
    }

    fn delete_transaction(&self, id: &str) -> Result<Value> {
        match run(&self.db, "DELETE FROM transactions WHERE id = ?", [id])? {
            0 => Err("That transaction no longer exists.".into()),
            _ => Ok(Value::Null),
        }
    }

    /// Says which account client money went into: one entry, or every entry without an account.
    fn assign(&self, arg: &Value) -> Result<Value> {
        let (id, account) = (s(arg, "id"), s(arg, "accountId"));
        self.known_account(account)?;
        let changed = if id == "unassigned" {
            atomic(&self.db, || {
                Ok(run(&self.db, "UPDATE invoice_payments SET account_id = ? WHERE account_id IS NULL", [account])?
                    + run(
                        &self.db,
                        "UPDATE invoices SET advance_account_id = ? WHERE advance_account_id IS NULL AND advance_amount > 0",
                        [account],
                    )?
                    + run(&self.db, "UPDATE transactions SET account_id = ? WHERE account_id IS NULL", [account])?)
            })?
        } else if let Some(payment) = id.strip_prefix("payment-") {
            run(&self.db, "UPDATE invoice_payments SET account_id = ? WHERE id = ?", [account, payment])?
        } else if let Some(invoice) = id.strip_prefix("advance-") {
            run(&self.db, "UPDATE invoices SET advance_account_id = ? WHERE id = ?", [account, invoice])?
        } else {
            0
        };
        Ok(changed.into())
    }

    /// Payment details to print on an invoice, one line per account.
    pub(crate) fn pay_to(&self) -> Result<Value> {
        let sql = "SELECT name, details FROM accounts WHERE show_on_invoice = 1 AND archived = 0 AND details <> '' ORDER BY rowid";
        Ok(rows(&self.db, sql, [])?.into())
    }

    /// The filtered ledger as a spreadsheet file.
    pub(crate) fn csv(&self, arg: &Value) -> Result<String> {
        let mut all = arg.clone();
        all["limit"] = json!(-1);
        // The mark at the start tells Excel the file is UTF-8, so Bangla names survive.
        let mut out = String::from(
            "\u{feff}Date,Type,Category,Name,Invoice,Account,To account,Money in,Money out,Transferred,Note\r\n",
        );
        for entry in self.ledger(&all)?.as_array().into_iter().flatten() {
            let amount = format!("{:.2}", n(&entry["amount"]));
            let kind = s(entry, "kind");
            let only = |wanted: bool| if wanted { amount.clone() } else { String::new() };
            let cells = [
                s(entry, "date").to_string(),
                kind.to_string(),
                cell(s(entry, "category")),
                cell(s(entry, "payee")),
                cell(s(entry, "invoice_number")),
                cell(s(entry, "account")),
                cell(s(entry, "to_account")),
                only(!["expense", "transfer"].contains(&kind)),
                only(kind == "expense"),
                only(kind == "transfer"),
                cell(s(entry, "note")),
            ];
            out += &cells.join(",");
            out += "\r\n";
        }
        Ok(out)
    }

    pub(crate) fn import_accounts(&self, data: &Value, overwrite: bool) -> Result<()> {
        let tables: [(&str, &str, &[&str]); 2] = [
            (
                "accounts",
                "accounts",
                &[
                    "id",
                    "name",
                    "type",
                    "details",
                    "opening_balance",
                    "show_on_invoice",
                    "archived",
                    "created_at",
                    "updated_at",
                ],
            ),
            (
                "transactions",
                "transactions",
                &[
                    "id",
                    "kind",
                    "date",
                    "amount",
                    "account_id",
                    "to_account_id",
                    "category",
                    "payee",
                    "invoice_id",
                    "note",
                    "created_at",
                    "updated_at",
                ],
            ),
        ];
        for (key, table, columns) in tables {
            let updates: Vec<String> = columns[1..].iter().map(|c| format!("{c} = excluded.{c}")).collect();
            let conflict =
                if overwrite { format!("DO UPDATE SET {}", updates.join(", ")) } else { "DO NOTHING".into() };
            let marks = vec!["?"; columns.len()].join(", ");
            let sql =
                format!("INSERT INTO {table} ({}) VALUES ({marks}) ON CONFLICT(id) {conflict}", columns.join(", "));
            for entry in data[key].as_array().into_iter().flatten() {
                let mut values = columns.iter().map(|c| bind(&entry[*c])).collect::<Result<Vec<_>>>()?;
                if table == "accounts" {
                    // Two PCs can each have made an account with the same name; keep both.
                    let taken = row(
                        &self.db,
                        "SELECT 1 FROM accounts WHERE name = ? AND id <> ?",
                        [s(entry, "name"), s(entry, "id")],
                    )?;
                    if taken.is_some() {
                        let suffix: String = s(entry, "id").chars().take(4).collect();
                        values[1] = format!("{} ({suffix})", s(entry, "name")).into();
                    }
                }
                run(&self.db, &sql, rusqlite::params_from_iter(values)).map_err(text)?;
            }
        }
        Ok(())
    }
}

/// Quotes a cell, and stops spreadsheets from running text that looks like a formula.
fn cell(value: &str) -> String {
    let risky = value.starts_with(['=', '+', '-', '@', '\t', '\r']);
    let value = if risky { format!("'{value}") } else { value.to_string() };
    if value.contains([',', '"', '\n', '\r']) { format!("\"{}\"", value.replace('"', "\"\"")) } else { value }
}

/// Today in the user's time zone, as stored in the database.
pub fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine() -> Engine {
        Engine::open(&std::env::temp_dir().join(format!("planner-test-{}", uuid::Uuid::new_v4())), "1").unwrap()
    }

    fn balance(e: &Engine, id: &str) -> f64 {
        let all = e.call("accounts:list", &Value::Null).unwrap();
        n(&all["accounts"].as_array().unwrap().iter().find(|a| a["id"] == id).unwrap()["balance"])
    }

    /// One wedding: 1000 total, 200 advance, 300.50 paid, 120.25 spent on it, 50 moved to the bank.
    fn busy() -> (Engine, String, String) {
        let e = engine();
        let bank = json!({ "name": "City Bank", "type": "bank", "opening": 1000, "details": "A/C 123", "showOnInvoice": true });
        let bank = s(&json!({ "id": e.call("accounts:save", &bank).unwrap() }), "id").to_string();
        let input = json!({ "type": "wedding", "clientName": "=Nadia, \"N\"", "totalAmount": 1000, "advanceAmount": 200,
                            "advanceAccountId": "cash", "items": [{ "description": "x", "quantity": 1, "unitPrice": 1000 }] });
        let invoice = s(&e.call("invoice:create", &input).unwrap(), "id").to_string();
        e.call("payment:add", &json!({ "invoiceId": invoice, "amount": 300.5, "accountId": bank })).unwrap();
        let spend = json!({ "kind": "expense", "date": today(), "amount": 120.25, "accountId": "cash", "category": "Travel", "invoiceId": invoice });
        e.call("ledger:save", &spend).unwrap();
        e.call(
            "ledger:save",
            &json!({ "kind": "transfer", "date": today(), "amount": 50, "accountId": "cash", "toAccountId": bank }),
        )
        .unwrap();
        (e, invoice, bank)
    }

    #[test]
    fn balances_and_totals_add_up() {
        let (e, invoice, bank) = busy();
        assert_eq!((balance(&e, "cash"), balance(&e, &bank)), (29.75, 1350.5));
        let sum = e.call("ledger:summary", &json!({})).unwrap();
        assert_eq!((n(&sum["received"]), n(&sum["spent"]), n(&sum["profit"])), (500.5, 120.25, 380.25));
        assert_eq!(n(&sum["outstanding"]["owed"]), 499.5);
        assert_eq!(sum["months"].as_array().unwrap().len(), 1);
        let event = e.call("ledger:list", &json!({ "invoiceId": invoice })).unwrap();
        assert_eq!(event.as_array().unwrap().len(), 3);
        // Money on a trashed invoice stops counting, and comes back with it.
        e.call("invoice:move-to-trash", &json!({ "invoiceId": invoice })).unwrap();
        assert_eq!(balance(&e, &bank), 1050.0);
        assert!(e.call("accounts:delete", &json!(bank)).is_err());
        e.call("invoice:restore", &json!(invoice)).unwrap();
        assert_eq!(balance(&e, &bank), 1350.5);
    }

    #[test]
    fn filters_and_periods() {
        let (e, _, bank) = busy();
        let len = |arg: Value| e.call("ledger:list", &arg).unwrap().as_array().unwrap().len();
        assert_eq!(len(json!({})), 4);
        assert_eq!(len(json!({ "kind": "client" })), 2);
        assert_eq!(len(json!({ "account": bank })), 2);
        assert_eq!(len(json!({ "query": "trav" })), 1);
        assert_eq!(len(json!({ "to": "2020-01-01" })), 0);
        assert_eq!(len(json!({ "limit": 3 })), 3);
    }

    #[test]
    fn bad_entries_are_refused() {
        let e = engine();
        let good =
            json!({ "kind": "expense", "date": "2026-12-01", "amount": 5, "accountId": "cash", "category": "Food" });
        for (key, value) in [
            ("kind", json!("gift")),
            ("amount", json!(0)),
            ("amount", json!(-5)),
            ("date", json!("2026-02-30")),
            ("date", json!("")),
            ("accountId", json!("nope")),
            ("category", json!(" ")),
        ] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(e.call("ledger:save", &bad).is_err(), "{key}");
        }
        assert!(e.call("ledger:save", &json!({ "kind": "transfer", "date": "2026-12-01", "amount": 5, "accountId": "cash", "toAccountId": "cash" })).is_err());
        assert!(e.call("accounts:save", &json!({ "name": "CASH", "type": "cash" })).is_err());
        e.call("ledger:save", &good).unwrap();
    }

    #[test]
    fn old_money_can_be_assigned_in_one_go() {
        let e = engine();
        let input = json!({ "clientName": "A", "totalAmount": 100, "advanceAmount": 40, "items": [] });
        let id = e.call("invoice:create", &input).unwrap()["id"].clone();
        e.call("payment:add", &json!({ "invoiceId": id, "amount": 10 })).unwrap();
        assert_eq!(e.call("accounts:list", &Value::Null).unwrap()["unassigned"], json!({ "count": 2, "amount": 50.0 }));
        assert_eq!(e.call("ledger:assign", &json!({ "id": "unassigned", "accountId": "cash" })).unwrap(), 2);
        assert_eq!(balance(&e, "cash"), 50.0);
        // Editing the invoice keeps the advance where it was put.
        e.call("invoice:update", &json!({ "invoiceId": id, "clientName": "B" })).unwrap();
        assert_eq!(balance(&e, "cash"), 50.0);
    }

    #[test]
    fn a_backup_moves_everything_to_another_pc() {
        let (e, _, bank) = busy();
        let backup = e.snapshot().unwrap();
        let other = engine();
        other.call("accounts:save", &json!({ "name": "City Bank", "type": "bank" })).unwrap();
        for overwrite in [false, true, true] {
            other.import(&backup, overwrite).unwrap();
            assert_eq!((balance(&other, "cash"), balance(&other, &bank)), (29.75, 1350.5));
        }
    }

    #[test]
    fn csv_is_safe_to_open() {
        let (e, ..) = busy();
        let csv = e.csv(&json!({ "kind": "client" })).unwrap();
        assert!(
            csv.contains("\"'=Nadia, \"\"N\"\"\"") && csv.contains(",300.50,,,") && csv.lines().count() == 3,
            "{csv}"
        );
    }
}
