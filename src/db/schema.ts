/**
 * SQLite schema for the prototype. It maps 1:1 to Postgres for production
 * (JSON -> JSONB, TEXT dates -> DATE, add company_id to every table for tenancy).
 *
 * Conventions:
 *  - Dates are ISO strings; effective ranges are half-open [valid_from, valid_to), NULL = open-ended.
 *  - Inputs (employee_versions, group_memberships, rule_versions) are append-mostly and effective-dated,
 *    so the resolver can answer "as of any date" without a materialised history.
 *  - `assignments` is a materialised projection of "today" for fast reverse lookups and change events.
 *  - `change_log` + `assignment_events` are append-only audit tables.
 */
export const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS policy_types (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  cardinality       TEXT NOT NULL CHECK (cardinality IN ('single','multi')),
  default_policy_id TEXT REFERENCES policies(id),
  required          INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1))  -- everyone must hold one (coverage check)
);

CREATE TABLE IF NOT EXISTS policies (
  id             TEXT PRIMARY KEY,
  policy_type_id TEXT NOT NULL REFERENCES policy_types(id),
  name           TEXT NOT NULL,
  description    TEXT
);
CREATE INDEX IF NOT EXISTS policies_by_type ON policies(policy_type_id);

CREATE TABLE IF NOT EXISTS employees (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  hire_date TEXT NOT NULL
);

-- Effective-dated attribute snapshots. Each row is the full attribute set for its window.
CREATE TABLE IF NOT EXISTS employee_versions (
  employee_id TEXT NOT NULL REFERENCES employees(id),
  valid_from  TEXT NOT NULL,
  valid_to    TEXT,
  attributes  TEXT NOT NULL,          -- JSON: {department, country, state, employmentType, payType, managerId, ...}
  PRIMARY KEY (employee_id, valid_from)
);
-- "Who reports to X on date D", used to derive isManager.
CREATE INDEX IF NOT EXISTS employee_versions_manager
  ON employee_versions(json_extract(attributes, '$.managerId'), valid_from);

CREATE TABLE IF NOT EXISTS groups (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  deleted_at  TEXT                    -- soft delete: past memberships stay readable
);

CREATE TABLE IF NOT EXISTS group_memberships (
  group_id    TEXT NOT NULL REFERENCES groups(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  valid_from  TEXT NOT NULL,
  valid_to    TEXT,
  PRIMARY KEY (group_id, employee_id, valid_from)
);
CREATE INDEX IF NOT EXISTS group_memberships_by_employee ON group_memberships(employee_id);

-- A rule's identity; its content lives in immutable versions.
CREATE TABLE IF NOT EXISTS rules (
  id              TEXT PRIMARY KEY,
  current_version INTEGER NOT NULL,
  deleted_at      TEXT
);

CREATE TABLE IF NOT EXISTS rule_versions (
  rule_id        TEXT NOT NULL REFERENCES rules(id),
  version        INTEGER NOT NULL,
  name           TEXT NOT NULL,
  policy_id      TEXT NOT NULL REFERENCES policies(id),
  tier           TEXT NOT NULL CHECK (tier IN ('override','rule')),
  effect         TEXT NOT NULL CHECK (effect IN ('include','exclude')),
  priority       INTEGER NOT NULL,
  selector       TEXT NOT NULL,       -- JSON selector expression
  effective_from TEXT NOT NULL,
  effective_to   TEXT,
  recorded_at    TEXT NOT NULL,
  recorded_by    TEXT NOT NULL,
  PRIMARY KEY (rule_id, version)
);

-- Materialised current assignments (as of the system clock). One row per (employee, slot, policy).
CREATE TABLE IF NOT EXISTS assignments (
  employee_id    TEXT NOT NULL REFERENCES employees(id),
  policy_type_id TEXT NOT NULL REFERENCES policy_types(id),
  policy_id      TEXT NOT NULL REFERENCES policies(id),
  rule_id        TEXT,                -- NULL = slot default
  rule_version   INTEGER,
  assigned_since TEXT NOT NULL,
  PRIMARY KEY (employee_id, policy_type_id, policy_id)
);
CREATE INDEX IF NOT EXISTS assignments_by_policy ON assignments(policy_id);

-- Append-only log of every input change (who changed what, before/after).
CREATE TABLE IF NOT EXISTS change_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,          -- wall-clock timestamp
  actor       TEXT NOT NULL,
  entity_type TEXT NOT NULL,          -- employee | rule | group_membership | clock
  entity_id   TEXT NOT NULL,
  action      TEXT NOT NULL,
  effective_date TEXT,
  before      TEXT,
  after       TEXT
);

-- Append-only log of every change to materialised assignments, linked to its cause.
CREATE TABLE IF NOT EXISTS assignment_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL,
  as_of          TEXT NOT NULL,       -- system date the change took effect
  employee_id    TEXT NOT NULL,
  policy_type_id TEXT NOT NULL,
  policy_id      TEXT NOT NULL,
  action         TEXT NOT NULL CHECK (action IN ('added','removed','reattributed')),
  rule_id        TEXT,
  rule_version   INTEGER,
  change_id      INTEGER REFERENCES change_log(id)
);
CREATE INDEX IF NOT EXISTS assignment_events_by_employee ON assignment_events(employee_id, id);

CREATE TABLE IF NOT EXISTS system_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Admin users who can sign in to the API. Passwords are stored as salted scrypt hashes, never in plain text.
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  role          TEXT NOT NULL,
  password_hash TEXT NOT NULL
);

-- Bearer-token sessions. Only a SHA-256 hash of the token is stored, so a leaked database can't be replayed.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT
);
CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions(expires_at);

-- Failed sign-ins, counted per username (lower-cased) and per client IP, for lockout and throttling.
-- Unknown usernames are tracked too, so a lockout doesn't reveal which accounts exist. A username's row is
-- deleted on a successful sign-in or by an admin unlock; an IP's row is only cleared by time.
CREATE TABLE IF NOT EXISTS login_failures (
  scope          TEXT NOT NULL CHECK (scope IN ('user','ip')),
  key            TEXT NOT NULL,
  failures       INTEGER NOT NULL,
  last_failed_at TEXT NOT NULL,
  locked_until   TEXT,
  PRIMARY KEY (scope, key)
);
`;
