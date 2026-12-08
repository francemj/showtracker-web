-- Re-key shows on an id of our own, and keep the provider's id as data.
--
-- One transaction: it either applies completely or not at all. Nothing here
-- says CASCADE. Dropping a column takes that table's own constraints and
-- indexes with it, child foreign keys included, so every dependency this
-- schema knows about is handled explicitly -- and anything else depending on
-- these columns (an object that exists only in production, say) aborts the
-- whole transaction instead of being dropped silently.
--
-- Deploy order and the rollback are in the pull request.

BEGIN;

-- Both views read the integer columns and are recreated, unchanged, at the
-- end. The counting function has had no caller since the move off PostgREST,
-- and its signature is the integer key, so it goes rather than being ported.
DROP VIEW user_shows_with_last_watch;
DROP VIEW user_shows_with_next_air;
DROP FUNCTION count_aired_watched_episodes(TEXT, INTEGER[], TEXT);

-- Every show so far came from TMDB, so that is the provider for every row.
ALTER TABLE shows
  ADD COLUMN new_id TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  ADD COLUMN provider TEXT,
  ADD COLUMN provider_id INTEGER,
  ADD COLUMN imdb_id TEXT;
UPDATE shows SET provider = 'tmdb', provider_id = id;
ALTER TABLE shows
  ALTER COLUMN provider SET NOT NULL,
  ALTER COLUMN provider_id SET NOT NULL;
ALTER TABLE shows RENAME COLUMN tmdb_data TO provider_data;

ALTER TABLE user_shows ADD COLUMN new_show_id TEXT;
ALTER TABLE episodes ADD COLUMN new_show_id TEXT;
ALTER TABLE watch_progress ADD COLUMN new_show_id TEXT;
UPDATE user_shows t SET new_show_id = s.new_id FROM shows s WHERE s.id = t.show_id;
UPDATE episodes t SET new_show_id = s.new_id FROM shows s WHERE s.id = t.show_id;
UPDATE watch_progress t SET new_show_id = s.new_id FROM shows s WHERE s.id = t.show_id;

-- Children first: their foreign keys go with their columns, which leaves
-- nothing outside shows depending on shows.id.
ALTER TABLE user_shows DROP COLUMN show_id;
ALTER TABLE episodes DROP COLUMN show_id;
ALTER TABLE watch_progress DROP COLUMN show_id;
ALTER TABLE shows DROP COLUMN id;

ALTER TABLE shows RENAME COLUMN new_id TO id;
ALTER TABLE shows
  ADD CONSTRAINT shows_pkey PRIMARY KEY (id),
  ADD CONSTRAINT shows_provider_provider_id_key UNIQUE (provider, provider_id);

-- SET NOT NULL is also the check that every child row found its show.
ALTER TABLE user_shows RENAME COLUMN new_show_id TO show_id;
ALTER TABLE user_shows
  ALTER COLUMN show_id SET NOT NULL,
  ADD CONSTRAINT user_shows_show_id_fkey
    FOREIGN KEY (show_id) REFERENCES shows(id) ON DELETE CASCADE,
  ADD CONSTRAINT user_shows_user_id_show_id_key UNIQUE (user_id, show_id);

ALTER TABLE episodes RENAME COLUMN new_show_id TO show_id;
ALTER TABLE episodes
  ALTER COLUMN show_id SET NOT NULL,
  ADD CONSTRAINT episodes_show_id_fkey
    FOREIGN KEY (show_id) REFERENCES shows(id) ON DELETE CASCADE,
  ADD CONSTRAINT episodes_show_id_season_number_episode_number_key
    UNIQUE (show_id, season_number, episode_number);

ALTER TABLE watch_progress RENAME COLUMN new_show_id TO show_id;
ALTER TABLE watch_progress
  ALTER COLUMN show_id SET NOT NULL,
  ADD CONSTRAINT watch_progress_show_id_fkey
    FOREIGN KEY (show_id) REFERENCES shows(id) ON DELETE CASCADE,
  ADD CONSTRAINT watch_progress_user_id_show_id_season_number_episode_number_key
    UNIQUE (user_id, show_id, season_number, episode_number);
CREATE INDEX idx_watch_progress_show_id ON watch_progress(show_id);

CREATE VIEW user_shows_with_last_watch AS
  SELECT id, user_id, show_id, status, rating, notes, added_at, updated_at,
         (SELECT max(wp.watched_at)
            FROM watch_progress wp
           WHERE wp.user_id = us.user_id
             AND wp.show_id = us.show_id
             AND wp.watched = true) AS last_watch_at
    FROM user_shows us;

CREATE VIEW user_shows_with_next_air AS
  SELECT us.id, us.user_id, us.show_id, us.status, us.rating, us.notes,
         us.added_at, us.updated_at,
         next_ep.next_air_date, next_ep.next_season_number, next_ep.next_episode_number
    FROM user_shows us
    LEFT JOIN LATERAL (
      SELECT e.air_date AS next_air_date,
             e.season_number AS next_season_number,
             e.episode_number AS next_episode_number
        FROM episodes e
       WHERE e.show_id = us.show_id
         AND e.season_number <> 0
         AND e.air_date IS NOT NULL
         AND e.air_date > ((now() AT TIME ZONE 'utc'))::text
       ORDER BY e.air_date
       LIMIT 1
    ) next_ep ON true;

COMMIT;
