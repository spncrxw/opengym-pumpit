-- Pump It Training (openGym v1.4.6 on D1). One database per environment: pumpit-training-dev
-- (and pumpit-training, not deployed). Add tables and columns in new numbered files; never edit
-- one that has been applied.

-- One openGym profile per Pump It Member, found by the Member ID the handoff carries, plus the one
-- shared Template library (pumpit_member_id = 'LIBRARY'). `rev` and `wid` are the profile
-- document's revision and write id (the document carries them too, as _rev and _wid): kept here so
-- the half-minute revision check (GET /api/data/rev) reads one small row. `lang` is the document's
-- language, for push notification copy.
CREATE TABLE users (
  id               TEXT PRIMARY KEY,
  pumpit_member_id TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  created          INTEGER NOT NULL,
  rev              INTEGER NOT NULL DEFAULT 0,
  wid              TEXT,
  lang             TEXT
);

-- The profile document (upstream's state-<uid>.json), split into 64 KB rows to stay under D1's
-- statement and row limits. Reassembled in seq order.
CREATE TABLE state_chunks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seq     INTEGER NOT NULL,
  body    TEXT NOT NULL,
  PRIMARY KEY (user_id, seq)
);

-- Single-use handoff token ids (R210). A row lives from the moment a token is accepted until its
-- expiry has passed; it is swept on every handoff.
CREATE TABLE handoff_jti (
  jti TEXT PRIMARY KEY,
  exp INTEGER NOT NULL
);
CREATE INDEX handoff_jti_exp ON handoff_jti(exp);

-- Every change made in a staff session, with the staff member (R211). Written in the same batch as
-- the change itself, so there is a row exactly when the change landed. Never swept: it is the
-- Member's record of what Pump It staff changed ("Changes by Pump It staff" in their settings).
CREATE TABLE staff_audit (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  staff_id   TEXT NOT NULL,
  staff_name TEXT NOT NULL,
  area       TEXT NOT NULL,
  method     TEXT NOT NULL,
  path       TEXT NOT NULL
);
CREATE INDEX staff_audit_user ON staff_audit(user_id, id);

-- Weekly plan templates of the Template library (Training v2): { "0".."6": library routine id },
-- getDay() indexes, 0 = Sunday. Routine templates are the library profile's own routines.
CREATE TABLE training_plans (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  note    TEXT NOT NULL DEFAULT '',
  week    TEXT NOT NULL DEFAULT '{}',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);

-- Web Push subscriptions (rest-timer alerts). `device_id` lets a rest timer go to the device that
-- started it only, as upstream does.
CREATE TABLE push_subs (
  endpoint  TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh    TEXT NOT NULL,
  auth      TEXT NOT NULL,
  device_id TEXT,
  created   INTEGER NOT NULL
);
CREATE INDEX push_subs_user ON push_subs(user_id);
