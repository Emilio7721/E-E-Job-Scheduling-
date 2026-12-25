const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Everything that must survive a restart lives here: the SQLite database, the
// session-signing secret, the VAPID keys, and uploaded/signed documents. On a
// host with an ephemeral filesystem (Railway, Fly, Render) point DATA_DIR at a
// mounted volume — see docs/DEPLOY.md — or a redeploy takes the lot with it.
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'documents');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));

// Compiling SQL costs more than running most of these queries, so every
// statement is compiled once and reused. Query text is always a constant or one
// of a few fixed combinations (lists go through json_each, never a variable run
// of "?"), which keeps this map small.
const compile = db.prepare.bind(db);
const statements = new Map();
db.prepare = (sql) => {
  let stmt = statements.get(sql);
  if (!stmt) statements.set(sql, stmt = compile(sql));
  return stmt;
};

// Runs `fn` as one all-or-nothing write. Besides safety it is much faster: a
// batch commits to disk once instead of once per row.
let txDepth = 0;
function tx(fn) {
  if (txDepth) return fn(); // already inside one — join it
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally { txDepth--; }
}

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA synchronous = NORMAL;   -- safe with WAL, and far fewer disk flushes
  PRAGMA busy_timeout = 5000;
  PRAGMA cache_size = -16000;    -- 16 MB of pages kept in memory
  PRAGMA temp_store = MEMORY;

  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass_hash  TEXT NOT NULL,
    role       TEXT NOT NULL DEFAULT 'member', -- 'admin' | 'member'
    color      TEXT NOT NULL DEFAULT '#4f46e5',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS venues (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    address    TEXT NOT NULL DEFAULT '',
    notes      TEXT NOT NULL DEFAULT '',
    color      TEXT NOT NULL DEFAULT '#0ea5e9',
    archived   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS shifts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    venue_id   INTEGER REFERENCES venues(id) ON DELETE SET NULL,
    starts_at  TEXT NOT NULL, -- ISO 8601 UTC
    ends_at    TEXT NOT NULL,
    notes      TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_shifts_starts ON shifts(starts_at);

  CREATE TABLE IF NOT EXISTS shift_assignees (
    shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status   TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'accepted' | 'declined'
    PRIMARY KEY (shift_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS channels (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'group', -- 'group' | 'dm'
    dm_key     TEXT UNIQUE,                   -- 'minUserId:maxUserId' for DMs
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS channel_members (
    channel_id   INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (channel_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);

  CREATE TABLE IF NOT EXISTS push_subs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    url        TEXT NOT NULL DEFAULT '/',
    read       INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS time_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shift_id   INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
    clock_in   TEXT NOT NULL,
    clock_out  TEXT,
    in_lat     REAL, in_lng REAL,
    out_lat    REAL, out_lng REAL,
    note       TEXT NOT NULL DEFAULT '',
    approved   INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_time_user ON time_entries(user_id, clock_in);

  CREATE TABLE IF NOT EXISTS timeoff_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL, -- YYYY-MM-DD
    end_date   TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'vacation', -- vacation | sick | personal | other
    note       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | denied
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    notes      TEXT NOT NULL DEFAULT '',
    due_at     TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS task_assignees (
    task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    done_at  TEXT,
    PRIMARY KEY (task_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS forms (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    fields      TEXT NOT NULL DEFAULT '[]', -- JSON array of field specs
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    archived    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS form_submissions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    form_id    INTEGER NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    answers    TEXT NOT NULL DEFAULT '{}', -- JSON: field id -> answer
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS posts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title      TEXT NOT NULL DEFAULT '',
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS post_likes (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS roles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    archived   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS hour_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    venue_id   INTEGER REFERENCES venues(id) ON DELETE SET NULL,
    role_id    INTEGER REFERENCES roles(id) ON DELETE SET NULL,
    starts_at  TEXT NOT NULL,
    ends_at    TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'pending', -- pending | approved | denied
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS positions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    is_admin   INTEGER NOT NULL DEFAULT 0,
    archived   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Per-shift checklists. A checklist belongs to a venue, so every job at that
// venue carries it, and it is filled fresh each shift — unlike `forms`, which
// are uploaded PDFs a person signs once.
db.exec(`
  CREATE TABLE IF NOT EXISTS checklists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    venue_id   INTEGER REFERENCES venues(id) ON DELETE CASCADE,
    fields     TEXT NOT NULL DEFAULT '[]',  -- JSON array of field specs, in order
    positions  TEXT NOT NULL DEFAULT '[]',  -- JSON array of position ids that must fill it
    published  INTEGER NOT NULL DEFAULT 1,
    archived   INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS checklist_submissions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    checklist_id INTEGER NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
    shift_id     INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
    user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    answers      TEXT NOT NULL DEFAULT '{}', -- JSON: field id -> answer (signatures inline)
    photos       TEXT NOT NULL DEFAULT '{}', -- JSON: field id -> file path on disk
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_checklists_venue ON checklists(venue_id);
  CREATE INDEX IF NOT EXISTS idx_checklist_subs_shift ON checklist_submissions(shift_id);
  CREATE INDEX IF NOT EXISTS idx_checklist_subs_list ON checklist_submissions(checklist_id);
`);

// Knowledge base: the standing rules everyone works to. Body is the small
// markdown dialect rendered by renderRules() in the client. An empty
// `positions` means everyone can read it; otherwise only those positions.
db.exec(`
  CREATE TABLE IF NOT EXISTS knowledge_articles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    folder     TEXT NOT NULL DEFAULT '',
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    positions  TEXT NOT NULL DEFAULT '[]',
    published  INTEGER NOT NULL DEFAULT 1,
    archived   INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_knowledge_folder ON knowledge_articles(folder);
`);

// Text message blasts: one row per message the office sends out, plus a row per
// person it went to. Recipients are snapshotted (name + number at send time) so
// the delivery record still reads correctly after someone changes their number
// or leaves. `scheduled_at` in the future means the sweep sends it later.
db.exec(`
  CREATE TABLE IF NOT EXISTS text_messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    body         TEXT NOT NULL,
    from_number  TEXT NOT NULL DEFAULT '',
    audience     TEXT NOT NULL DEFAULT 'all',       -- 'all' | 'some'
    scheduled_at TEXT,                              -- ISO 8601 UTC; NULL = sent straight away
    sent_at      TEXT,
    status       TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | sent | canceled | failed
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS text_recipients (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id   INTEGER NOT NULL REFERENCES text_messages(id) ON DELETE CASCADE,
    user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name         TEXT NOT NULL DEFAULT '',
    phone        TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'queued',    -- queued | delivered | app | failed | no_number | canceled
    error        TEXT NOT NULL DEFAULT '',
    price        REAL NOT NULL DEFAULT 0,
    provider_id  TEXT,
    delivered_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_text_recipients_msg ON text_recipients(message_id);
  CREATE INDEX IF NOT EXISTS idx_text_messages_due ON text_messages(status, scheduled_at);
`);

// Lightweight migrations for databases created before a column existed.
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
ensureColumn('users', 'hourly_rate', 'hourly_rate REAL NOT NULL DEFAULT 0');
ensureColumn('users', 'pin', 'pin TEXT');
ensureColumn('users', 'phone', 'phone TEXT');
ensureColumn('users', 'role_id', 'role_id INTEGER');
ensureColumn('users', 'position_id', 'position_id INTEGER');
ensureColumn('users', 'worker_id', 'worker_id TEXT');
ensureColumn('users', 'notif_prefs', 'notif_prefs TEXT');
ensureColumn('roles', 'is_admin', 'is_admin INTEGER NOT NULL DEFAULT 0');
ensureColumn('shifts', 'role_id', 'role_id INTEGER');
ensureColumn('shifts', 'reminded_at', 'reminded_at TEXT');
ensureColumn('shifts', 'attire_id', 'attire_id INTEGER');
ensureColumn('time_entries', 'venue_id', 'venue_id INTEGER');
ensureColumn('time_entries', 'role_id', 'role_id INTEGER');
ensureColumn('time_entries', 'mileage', 'mileage REAL NOT NULL DEFAULT 0');
ensureColumn('forms', 'require_signature', 'require_signature INTEGER NOT NULL DEFAULT 1');
ensureColumn('form_submissions', 'signature', 'signature TEXT');
ensureColumn('form_submissions', 'signed_name', 'signed_name TEXT');
ensureColumn('form_submissions', 'signed_at', 'signed_at TEXT');
ensureColumn('forms', 'doc_name', 'doc_name TEXT');
ensureColumn('forms', 'doc_path', 'doc_path TEXT');
ensureColumn('forms', 'doc_pages', 'doc_pages INTEGER');
ensureColumn('form_submissions', 'signed_path', 'signed_path TEXT');

db.exec(`
  CREATE TABLE IF NOT EXISTS unavailability (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date       TEXT NOT NULL,               -- YYYY-MM-DD, local to APP_TZ
    all_day    INTEGER NOT NULL DEFAULT 0,
    start_min  INTEGER NOT NULL DEFAULT 0,  -- minutes from midnight
    end_min    INTEGER NOT NULL DEFAULT 1440,
    note       TEXT NOT NULL DEFAULT '',
    series_id  TEXT,                        -- set when it repeats weekly
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_unavail_user ON unavailability(user_id, date);

  CREATE TABLE IF NOT EXISTS shift_changes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_id   INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    summary    TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_shift_changes ON shift_changes(shift_id, id);

  CREATE TABLE IF NOT EXISTS attire (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color       TEXT NOT NULL DEFAULT '#a8862c',
    photo_path  TEXT,
    archived    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS worker_id_roster (
    name_key     TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    worker_id    TEXT NOT NULL,
    imported_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS signature_fields (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    form_id INTEGER NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    page    INTEGER NOT NULL DEFAULT 0,
    kind    TEXT NOT NULL DEFAULT 'signature', -- signature | date | name
    x       REAL NOT NULL,  -- PDF points, bottom-left of the box
    y       REAL NOT NULL,
    w       REAL NOT NULL,
    h       REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sigfields_form ON signature_fields(form_id);
`);


// Indexes behind the screens people open most. Without them the schedule, the
// clock and the payroll period each scanned a whole table.
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_shifts_ends ON shifts(ends_at);
  CREATE INDEX IF NOT EXISTS idx_assignees_user ON shift_assignees(user_id, shift_id);
  CREATE INDEX IF NOT EXISTS idx_members_user ON channel_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_time_clock_in ON time_entries(clock_in);
  CREATE INDEX IF NOT EXISTS idx_time_open ON time_entries(user_id) WHERE clock_out IS NULL;
  CREATE INDEX IF NOT EXISTS idx_form_subs ON form_submissions(form_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subs(user_id);
  CREATE INDEX IF NOT EXISTS idx_unavail_series ON unavailability(series_id);
  CREATE INDEX IF NOT EXISTS idx_hour_requests_user ON hour_requests(user_id);
`);

// Phones running the App Store / Play Store build. Web push subscriptions live
// in push_subs; these are the platform tokens Apple and Google hand out.
db.exec(`
  CREATE TABLE IF NOT EXISTS device_tokens (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform   TEXT NOT NULL,             -- 'ios' | 'android'
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);
`);

// Guest tips. The money goes guest -> team member inside Venmo and never
// touches the company or this app; tip_log is what the person says they got.
db.exec(`
  CREATE TABLE IF NOT EXISTS tip_profiles (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    venmo      TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS tip_links (
    token    TEXT PRIMARY KEY,
    user_id  INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    shift_id INTEGER UNIQUE REFERENCES shifts(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS tip_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date       TEXT NOT NULL,             -- YYYY-MM-DD
    cents      INTEGER NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_tip_log ON tip_log(user_id, date);
`);

// Payroll. Money is integer cents throughout. A stub is a snapshot: it carries
// its own copy of the name, rate and hours and outlives the account it was for,
// because pay records have to be kept for years after someone leaves.
db.exec(`
  CREATE TABLE IF NOT EXISTS pay_profiles (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    rate_cents INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS bank_accounts (
    user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    holder      TEXT NOT NULL,
    kind        TEXT NOT NULL,            -- 'checking' | 'savings'
    routing_enc TEXT NOT NULL,            -- AES-256-GCM, see lib/vault.js
    account_enc TEXT NOT NULL,
    last4       TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending', -- pending until an admin confirms it
    verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS pay_runs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    period_start TEXT NOT NULL,           -- YYYY-MM-DD, a Monday
    period_end   TEXT NOT NULL,           -- YYYY-MM-DD, inclusive
    pay_date     TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'draft', -- draft | final | void
    employer     TEXT NOT NULL DEFAULT '{}',    -- name and address as printed
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    finalized_at TEXT
  );
  CREATE TABLE IF NOT EXISTS pay_stubs (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id         INTEGER NOT NULL REFERENCES pay_runs(id) ON DELETE CASCADE,
    user_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name           TEXT NOT NULL,
    employee_ref   TEXT NOT NULL,
    rate_cents     INTEGER NOT NULL,
    regular_ms     INTEGER NOT NULL,
    ot15_ms        INTEGER NOT NULL,
    ot20_ms        INTEGER NOT NULL,
    lines          TEXT NOT NULL DEFAULT '[]', -- extra earnings and deductions
    federal_cents  INTEGER,                    -- NULL = nobody has entered it yet
    state_cents    INTEGER,
    ss_cents       INTEGER NOT NULL DEFAULT 0,
    medicare_cents INTEGER NOT NULL DEFAULT 0,
    sdi_cents      INTEGER NOT NULL DEFAULT 0,
    gross_cents    INTEGER NOT NULL DEFAULT 0,
    taxable_cents  INTEGER NOT NULL DEFAULT 0,
    net_cents      INTEGER NOT NULL DEFAULT 0,
    ytd            TEXT NOT NULL DEFAULT '{}',
    deposit_last4  TEXT,                       -- set when it went into a bank file
    UNIQUE (run_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_pay_stubs_user ON pay_stubs(user_id);
  CREATE TABLE IF NOT EXISTS ach_exports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id      INTEGER NOT NULL REFERENCES pay_runs(id) ON DELETE CASCADE,
    user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    entries     INTEGER NOT NULL,
    total_cents INTEGER NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Every user gets a unique 5-digit clock-in PIN.
function newPin() {
  for (;;) {
    const pin = String(crypto.randomInt(10000, 100000));
    if (!db.prepare('SELECT 1 FROM users WHERE pin = ?').get(pin)) return pin;
  }
}
for (const u of db.prepare(`SELECT id FROM users WHERE pin IS NULL OR pin = ''`).all()) {
  db.prepare('UPDATE users SET pin = ? WHERE id = ?').run(newPin(), u.id);
}

// Ensure the company-wide "General" channel exists.
const general = db.prepare(`SELECT id FROM channels WHERE kind = 'group' AND name = 'General'`).get();
if (!general) {
  db.prepare(`INSERT INTO channels (name, kind) VALUES ('General', 'group')`).run();
}

module.exports = { db, tx, DATA_DIR, UPLOAD_DIR, newPin };
