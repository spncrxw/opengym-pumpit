-- Server-sent reminders (reminders.ts). The scheduler Durable Object keeps each Member's next due
-- times; D1 keeps what it was last told, so a save that leaves the reminder settings alone costs no
-- call to it, and when the profile was last written, which holds the missed-workout nudge back
-- while a workout is under way.
ALTER TABLE users ADD COLUMN remind TEXT;
ALTER TABLE users ADD COLUMN wrote INTEGER;
