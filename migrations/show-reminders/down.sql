-- Only after rolling the deploy back: the new code selects this column.
ALTER TABLE user_shows DROP COLUMN IF EXISTS reminders;
