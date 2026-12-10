-- Pump It Training v2: weekly plan templates ("training days") for the Template library.
-- Routine templates are the routines of the library profile (users.pumpit_member_id = 'LIBRARY');
-- these plans only point at those routines by id, per weekday (getDay() index, 0 = Sunday).
CREATE TABLE IF NOT EXISTS training_plans (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  note    TEXT NOT NULL DEFAULT '',
  week    TEXT NOT NULL DEFAULT '{}',   -- JSON { "0".."6": <library routine id> }
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
