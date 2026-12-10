-- Pump It Training: the handoff replaces every other way in.

-- One openGym user per Pump It Member. Unique, so two handoffs racing cannot create two profiles.
ALTER TABLE users ADD COLUMN pumpit_member_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_pumpit_member ON users(pumpit_member_id)
  WHERE pumpit_member_id IS NOT NULL;

-- Single-use handoff token ids. A row exists from the moment a token is accepted until its
-- expiry has passed (swept on every handoff and by the cron); a second POST of the same token
-- hits the primary key and is refused as "replayed".
CREATE TABLE IF NOT EXISTS handoff_jti (
  jti TEXT PRIMARY KEY,
  exp INTEGER NOT NULL            -- ms since epoch, after which the row is no longer needed
);
CREATE INDEX IF NOT EXISTS handoff_jti_exp ON handoff_jti(exp);

-- Every write made in a staff session, with the actor. Never swept: it is the member's record
-- of what Pump It staff changed, shown in their settings.
CREATE TABLE IF NOT EXISTS staff_audit (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  staff_id   TEXT NOT NULL,
  staff_name TEXT NOT NULL,
  area       TEXT NOT NULL,        -- Routines, Weekly plan, Workout history, ...
  method     TEXT NOT NULL,
  path       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS staff_audit_user ON staff_audit(user_id, id);
