-- Reverses up.sql. Keys return to being TMDB's ids, recovered from
-- provider_id, so this only works while every show is still a TMDB show;
-- after a switch of provider there is nothing to go back to.
--
-- Shows recorded since up.sql ran (search results, say) survive the trip.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM shows WHERE provider <> 'tmdb') THEN
    RAISE EXCEPTION 'shows from a provider other than tmdb exist; their integer ids cannot be recovered';
  END IF;
END
$$;

DROP VIEW user_shows_with_last_watch;
DROP VIEW user_shows_with_next_air;

ALTER TABLE shows ADD COLUMN old_id INTEGER;
UPDATE shows SET old_id = provider_id;

ALTER TABLE user_shows ADD COLUMN old_show_id INTEGER;
ALTER TABLE episodes ADD COLUMN old_show_id INTEGER;
ALTER TABLE watch_progress ADD COLUMN old_show_id INTEGER;
UPDATE user_shows t SET old_show_id = s.old_id FROM shows s WHERE s.id = t.show_id;
UPDATE episodes t SET old_show_id = s.old_id FROM shows s WHERE s.id = t.show_id;
UPDATE watch_progress t SET old_show_id = s.old_id FROM shows s WHERE s.id = t.show_id;

ALTER TABLE user_shows DROP COLUMN show_id;
ALTER TABLE episodes DROP COLUMN show_id;
ALTER TABLE watch_progress DROP COLUMN show_id;
ALTER TABLE shows DROP COLUMN id;
ALTER TABLE shows DROP COLUMN provider;
ALTER TABLE shows DROP COLUMN provider_id;
ALTER TABLE shows DROP COLUMN imdb_id;
ALTER TABLE shows RENAME COLUMN provider_data TO tmdb_data;

ALTER TABLE shows RENAME COLUMN old_id TO id;
ALTER TABLE shows
  ALTER COLUMN id SET NOT NULL,
  ADD CONSTRAINT shows_pkey PRIMARY KEY (id);

ALTER TABLE user_shows RENAME COLUMN old_show_id TO show_id;
ALTER TABLE user_shows
  ALTER COLUMN show_id SET NOT NULL,
  ADD CONSTRAINT user_shows_show_id_fkey
    FOREIGN KEY (show_id) REFERENCES shows(id) ON DELETE CASCADE,
  ADD CONSTRAINT user_shows_user_id_show_id_key UNIQUE (user_id, show_id);

ALTER TABLE episodes RENAME COLUMN old_show_id TO show_id;
ALTER TABLE episodes
  ALTER COLUMN show_id SET NOT NULL,
  ADD CONSTRAINT episodes_show_id_fkey
    FOREIGN KEY (show_id) REFERENCES shows(id) ON DELETE CASCADE,
  ADD CONSTRAINT episodes_show_id_season_number_episode_number_key
    UNIQUE (show_id, season_number, episode_number);

ALTER TABLE watch_progress RENAME COLUMN old_show_id TO show_id;
ALTER TABLE watch_progress
  ALTER COLUMN show_id SET NOT NULL,
  ADD CONSTRAINT watch_progress_show_id_fkey
    FOREIGN KEY (show_id) REFERENCES shows(id) ON DELETE CASCADE,
  ADD CONSTRAINT watch_progress_user_id_show_id_season_number_episode_number_key
    UNIQUE (user_id, show_id, season_number, episode_number);
CREATE INDEX idx_watch_progress_show_id ON watch_progress(show_id);

CREATE FUNCTION count_aired_watched_episodes(
  p_user_id TEXT,
  p_show_ids INTEGER[],
  p_now TEXT
)
RETURNS INTEGER
LANGUAGE sql
STABLE
AS $$
  SELECT COUNT(*)::INTEGER
  FROM watch_progress wp
  JOIN episodes e
    ON e.show_id = wp.show_id
   AND e.season_number = wp.season_number
   AND e.episode_number = wp.episode_number
  WHERE wp.user_id = p_user_id
    AND wp.watched = true
    AND wp.show_id = ANY(p_show_ids)
    AND e.air_date IS NOT NULL
    AND e.air_date <= p_now
$$;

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
