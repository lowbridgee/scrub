CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('later','today','parking','done','deleted')),
  today_date TEXT,
  today_order INTEGER,
  source TEXT NOT NULL CHECK (source IN ('onboarding','later','parking')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  deleted_at TEXT
);

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  local_date TEXT NOT NULL,
  phase TEXT NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reverts_decision_id TEXT REFERENCES decisions(id)
);

CREATE INDEX decisions_task_date ON decisions(task_id, local_date);

CREATE TABLE daily_sessions (
  local_date TEXT PRIMARY KEY,
  morning_started_at TEXT,
  morning_completed_at TEXT,
  evening_started_at TEXT,
  evening_completed_at TEXT
);

CREATE TABLE trickles (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  next_step TEXT,
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  last_touched_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE trickle_touches (
  id TEXT PRIMARY KEY,
  trickle_id TEXT NOT NULL REFERENCES trickles(id),
  mode TEXT NOT NULL CHECK (mode IN ('progress','step_completed')),
  previous_next_step TEXT,
  next_next_step TEXT,
  note TEXT,
  touched_at TEXT NOT NULL
);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO app_settings (key, value) VALUES ('schema_version', '1');
INSERT INTO app_settings (key, value) VALUES ('app_version', '0.1.0');
INSERT INTO app_settings (key, value) VALUES ('global_shortcut', 'Alt+Space');
