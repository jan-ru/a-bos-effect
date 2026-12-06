-- The records of every entity, as Records.SCHEMA declares them (src/Records.ts).
-- Applied once by Alchemy and never edited: a schema change is a new migration.

CREATE TABLE IF NOT EXISTS evaluation (
  id              INTEGER PRIMARY KEY,
  event           TEXT NOT NULL CHECK (event = 'ControlEvaluated'),
  entity          TEXT NOT NULL,
  control         TEXT NOT NULL,
  period          TEXT NOT NULL,
  due_on          TEXT NOT NULL,
  evaluated_on    TEXT NOT NULL,
  result          TEXT NOT NULL CHECK (result IN ('pass', 'fail')),
  evidence_path   TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL,
  performed_by    TEXT NOT NULL,
  access_by       TEXT,
  note            TEXT,
  recorded_at     TEXT NOT NULL,
  supersedes      INTEGER UNIQUE REFERENCES evaluation(id)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS one_original_per_run
  ON evaluation(control, period) WHERE supersedes IS NULL;

CREATE TRIGGER IF NOT EXISTS evaluation_no_update BEFORE UPDATE ON evaluation
  BEGIN SELECT RAISE(ABORT, 'evaluations are append-only'); END;

CREATE TRIGGER IF NOT EXISTS evaluation_no_delete BEFORE DELETE ON evaluation
  BEGIN SELECT RAISE(ABORT, 'evaluations are append-only'); END;

CREATE TABLE IF NOT EXISTS due_date (
  id           INTEGER PRIMARY KEY,
  event        TEXT NOT NULL CHECK (event = 'AssessmentReceived'),
  entity       TEXT NOT NULL,
  control      TEXT NOT NULL,                 -- the payment check the due date schedules
  assessment   TEXT NOT NULL,                 -- the number on the assessment
  instalment   INTEGER NOT NULL CHECK (instalment >= 1),
  due_on       TEXT NOT NULL,                 -- ISO
  received_on  TEXT NOT NULL,                 -- ISO
  recorded_at  TEXT NOT NULL,                 -- ISO, timezone-aware
  supersedes   INTEGER UNIQUE REFERENCES due_date(id)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS one_original_per_instalment
  ON due_date(control, assessment, instalment) WHERE supersedes IS NULL;

CREATE TRIGGER IF NOT EXISTS due_date_no_update BEFORE UPDATE ON due_date
  BEGIN SELECT RAISE(ABORT, 'assessment due dates are append-only'); END;

CREATE TRIGGER IF NOT EXISTS due_date_no_delete BEFORE DELETE ON due_date
  BEGIN SELECT RAISE(ABORT, 'assessment due dates are append-only'); END;

CREATE TABLE IF NOT EXISTS resolution (
  id           INTEGER PRIMARY KEY,
  event        TEXT NOT NULL CHECK (event = 'BreachResolved'),
  entity       TEXT NOT NULL,
  indicator    TEXT NOT NULL,                     -- [[indicator]] id in register.toml
  control      TEXT NOT NULL,                     -- a control the indicator watches
  period       TEXT NOT NULL,                     -- the run's period, as in the store
  resolved_by  TEXT NOT NULL,                     -- a role: the indicator's escalate_to
  note         TEXT NOT NULL CHECK (length(trim(note)) > 0),
  recorded_at  TEXT NOT NULL,                     -- ISO, timezone-aware: when it takes effect
  supersedes   INTEGER UNIQUE REFERENCES resolution(id)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS one_original_per_breach
  ON resolution(indicator, control, period) WHERE supersedes IS NULL;

CREATE TRIGGER IF NOT EXISTS resolution_no_update BEFORE UPDATE ON resolution
  BEGIN SELECT RAISE(ABORT, 'resolutions are append-only'); END;

CREATE TRIGGER IF NOT EXISTS resolution_no_delete BEFORE DELETE ON resolution
  BEGIN SELECT RAISE(ABORT, 'resolutions are append-only'); END;

CREATE TABLE IF NOT EXISTS evidence (
  entity  TEXT NOT NULL,
  path    TEXT NOT NULL,                     -- as evaluation.evidence_path
  sha256  TEXT NOT NULL,                     -- of the file as kept
  PRIMARY KEY (entity, path)
) STRICT;
