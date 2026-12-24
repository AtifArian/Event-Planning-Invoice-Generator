CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  type TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  opening_balance REAL NOT NULL DEFAULT 0,
  show_on_invoice INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Money that is not a client payment: expenses, other income, and transfers between accounts.
CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer')),
  date TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  account_id TEXT,
  to_account_id TEXT,
  category TEXT NOT NULL DEFAULT '',
  payee TEXT NOT NULL DEFAULT '',
  invoice_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_transactions_date ON transactions(date);
CREATE INDEX idx_transactions_invoice ON transactions(invoice_id);

-- Where client money went. NULL means "not assigned yet", as for everything from the old app.
ALTER TABLE invoice_payments ADD COLUMN account_id TEXT;
ALTER TABLE invoices ADD COLUMN advance_account_id TEXT;

-- One list of all money in and out. Trashed invoices do not count.
CREATE VIEW ledger AS
  SELECT 'payment' AS kind, 'payment-' || p.id AS id, p.paid_on AS date, p.amount, p.account_id, NULL AS to_account_id,
         'Client payment' AS category, i.client_name AS payee, i.id AS invoice_id, COALESCE(p.note, '') AS note, p.created_at
  FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.is_deleted = 0
  UNION ALL
  SELECT 'advance', 'advance-' || id, date(created_at, 'localtime'), advance_amount, advance_account_id, NULL,
         'Booking advance', client_name, id, '', created_at
  FROM invoices WHERE is_deleted = 0 AND advance_amount > 0
  UNION ALL
  SELECT kind, id, date, amount, account_id, to_account_id, category, payee, invoice_id, note, created_at FROM transactions;

INSERT INTO accounts (id, name, type) VALUES ('cash', 'Cash', 'cash');
