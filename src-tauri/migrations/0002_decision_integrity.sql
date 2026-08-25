ALTER TABLE decisions ADD COLUMN previous_today_date TEXT;
ALTER TABLE decisions ADD COLUMN previous_today_order INTEGER;
ALTER TABLE decisions ADD COLUMN task_revision INTEGER;
ALTER TABLE tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE trickles ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

DELETE FROM decisions
WHERE reverts_decision_id IS NOT NULL
  AND rowid NOT IN (
    SELECT MIN(rowid)
    FROM decisions
    WHERE reverts_decision_id IS NOT NULL
    GROUP BY reverts_decision_id
  );

CREATE UNIQUE INDEX decisions_one_undo
  ON decisions(reverts_decision_id)
  WHERE reverts_decision_id IS NOT NULL;

UPDATE app_settings SET value = '2' WHERE key = 'schema_version';
