-- Starting structure for Jarvis-owned household bills data.
-- Jarvis may read, write, extend or replace this structure as the use case develops.
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS bills (
    bill_id TEXT PRIMARY KEY,
    payee TEXT,
    account_reference TEXT,
    invoice_number TEXT,
    bill_date TEXT,
    due_date TEXT,
    amount_minor INTEGER,
    currency TEXT,
    payment_status TEXT NOT NULL DEFAULT 'unknown',
    amount_paid_minor INTEGER,
    paid_date TEXT,
    payment_reference TEXT,
    receipt_capture_id TEXT,
    notes TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS bills_status_due ON bills(payment_status,due_date);
CREATE INDEX IF NOT EXISTS bills_payee_invoice ON bills(payee,invoice_number);

CREATE TABLE IF NOT EXISTS bill_sources (
    source_id TEXT PRIMARY KEY,
    bill_id TEXT NOT NULL REFERENCES bills(bill_id) ON DELETE CASCADE,
    artifact_id TEXT,
    extraction_artifact_id TEXT,
    workspace_path TEXT,
    original_filename TEXT,
    sha256 TEXT,
    ocr_text TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS bill_sources_bill ON bill_sources(bill_id);

CREATE TABLE IF NOT EXISTS bill_labels (
    bill_id TEXT NOT NULL REFERENCES bills(bill_id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    PRIMARY KEY(bill_id,label)
);

CREATE TABLE IF NOT EXISTS bill_reminders (
    reminder_id TEXT PRIMARY KEY,
    bill_id TEXT NOT NULL REFERENCES bills(bill_id) ON DELETE CASCADE,
    connection_id TEXT,
    calendar_id TEXT,
    event_id TEXT,
    operation_id TEXT,
    event_start_at TEXT,
    remind_at TEXT,
    time_zone TEXT,
    state TEXT NOT NULL DEFAULT 'planned',
    last_error TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS bill_reminders_bill ON bill_reminders(bill_id);

-- History remains editable and may outlive a deleted current bill.
CREATE TABLE IF NOT EXISTS bill_revisions (
    revision_id TEXT PRIMARY KEY,
    bill_id TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    note TEXT,
    recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS bill_revisions_bill ON bill_revisions(bill_id,recorded_at);

CREATE TABLE IF NOT EXISTS preferences (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    origin TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
