-- Milestone (b): categories, chores, completions.

CREATE TABLE categories (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  name  TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_categories_name_nocase ON categories(name COLLATE NOCASE);

-- Dates are household-local calendar dates (YYYY-MM-DD), not UTC instants.
CREATE TABLE chores (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,
  notes         TEXT NOT NULL DEFAULT '',
  category_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  assignee_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  schedule_type TEXT NOT NULL CHECK (schedule_type IN ('floating', 'fixed')),
  interval_n    INTEGER NOT NULL DEFAULT 1 CHECK (interval_n >= 1),
  interval_unit TEXT NOT NULL CHECK (interval_unit IN ('day', 'week', 'month', 'year')),
  weekday       INTEGER CHECK (weekday BETWEEN 0 AND 6),
  due_date      TEXT NOT NULL,
  archived      INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (schedule_type = 'floating' OR (weekday IS NOT NULL AND interval_unit = 'week'))
);
CREATE INDEX idx_chores_active_due ON chores(archived, due_date);

CREATE TABLE chore_completions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  chore_id         INTEGER NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  completed_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  due_date_before  TEXT NOT NULL,
  due_date_after   TEXT NOT NULL,
  -- Household-local date of the completion. Lets the server reject a same-day repeat when a
  -- completion leaves the due date unchanged (floating chore finished the day it was set).
  completed_on     TEXT NOT NULL
);
CREATE INDEX idx_completions_chore ON chore_completions(chore_id, id DESC);
