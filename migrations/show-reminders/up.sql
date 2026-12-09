-- Per-show episode reminders. Additive: existing rows take the default, and
-- code that predates the column never reads it, so this runs before the deploy.
-- A constant default makes ADD COLUMN a catalog change on Postgres 11+, with no
-- table rewrite.
ALTER TABLE user_shows
  ADD COLUMN IF NOT EXISTS reminders BOOLEAN NOT NULL DEFAULT TRUE;
