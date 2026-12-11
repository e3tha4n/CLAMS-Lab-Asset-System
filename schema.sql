PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('Administrator','Laboratory Technician','Instructor','User')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY,
  tag TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  brand TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', serial TEXT NOT NULL DEFAULT '',
  purchase_date TEXT, cost REAL NOT NULL DEFAULT 0 CHECK(cost >= 0),
  location_id INTEGER REFERENCES locations(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  condition TEXT NOT NULL DEFAULT 'Good' CHECK(condition IN ('Good','Under Maintenance','Defective')),
  status TEXT NOT NULL DEFAULT 'Available' CHECK(status IN ('Available','Assigned','Under Maintenance','Defective')),
  description TEXT NOT NULL DEFAULT '', archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS assignments (
  id INTEGER PRIMARY KEY,
  asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  recipient TEXT NOT NULL, role TEXT NOT NULL, assigned_at TEXT NOT NULL,
  expected_return TEXT, returned_at TEXT, remarks TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  CHECK(returned_at IS NULL OR returned_at >= assigned_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_assignment_per_asset ON assignments(asset_id) WHERE returned_at IS NULL;
CREATE INDEX IF NOT EXISTS assignments_dates ON assignments(assigned_at, returned_at);
CREATE TABLE IF NOT EXISTS maintenance_records (
  id INTEGER PRIMARY KEY,
  asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  problem TEXT NOT NULL, reported_at TEXT NOT NULL, technician TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('Reported','Under Inspection','Under Repair','Completed','Unrepairable')),
  actions TEXT NOT NULL DEFAULT '', completed_at TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS maintenance_asset_status ON maintenance_records(asset_id, status);
CREATE INDEX IF NOT EXISTS maintenance_dates ON maintenance_records(reported_at, completed_at);
CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL, description TEXT NOT NULL,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS activity_dates ON activity_logs(created_at);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);

-- Append-only record history for Asset Records. legacy_id makes browser migration idempotent.
CREATE TABLE IF NOT EXISTS record_history (
  id INTEGER PRIMARY KEY,
  legacy_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK(type IN ('asset','assignment','borrowing','maintenance')),
  payload TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS record_history_created ON record_history(created_at DESC);

INSERT OR IGNORE INTO categories(name) VALUES
 ('Desktop Computers'),('Monitors'),('Keyboards'),('Mice'),('Printers'),('Networking Equipment'),('Other Peripherals');
INSERT OR IGNORE INTO locations(name) VALUES
 ('Computer Laboratory 1'),('Computer Laboratory 2'),('Networking Laboratory'),('Electronics Laboratory');
