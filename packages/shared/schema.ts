import { sql } from "drizzle-orm"
import {
  pgTable,
  pgView,
  text,
  integer,
  timestamp,
  boolean,
  jsonb,
} from "drizzle-orm/pg-core"

export * from "./episode-utils"
export * from "./episode-progress"
export * from "./episode-reminders"

// Users table.
export const users = pgTable("users", {
  id: text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()::text`),
  email: text("email").notNull().unique(),
  name: text("name"),
  picture: text("picture"),
  emailVerified: boolean("email_verified").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

// The id is ours. The metadata provider's id for the same show is data, held
// in provider/providerId, so changing providers re-points those two columns
// rather than every key that references a show.
export const shows = pgTable("shows", {
  id: text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()::text`),
  provider: text("provider").notNull(),
  providerId: integer("provider_id").notNull(),
  imdbId: text("imdb_id"),
  name: text("name").notNull(),
  overview: text("overview"),
  posterPath: text("poster_path"),
  backdropPath: text("backdrop_path"),
  firstAirDate: text("first_air_date"),
  voteAverage: text("vote_average"),
  numberOfSeasons: integer("number_of_seasons"),
  numberOfEpisodes: integer("number_of_episodes"),
  status: text("status"),
  genres: text("genres").array(),
  providerData: jsonb("provider_data"),
  lastUpdated: timestamp("last_updated").defaultNow().notNull(),
})

/**
 * The show columns the API sends. An allowlist rather than an exclusion, so a
 * server-only column added later stays server-only unless it is added here.
 */
export const publicShowColumns = {
  id: shows.id,
  name: shows.name,
  overview: shows.overview,
  posterPath: shows.posterPath,
  backdropPath: shows.backdropPath,
  firstAirDate: shows.firstAirDate,
  voteAverage: shows.voteAverage,
  numberOfSeasons: shows.numberOfSeasons,
  numberOfEpisodes: shows.numberOfEpisodes,
  status: shows.status,
  genres: shows.genres,
  lastUpdated: shows.lastUpdated,
}

// User's show collection
export const userShows = pgTable("user_shows", {
  id: text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()::text`),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  showId: text("show_id")
    .notNull()
    .references(() => shows.id, { onDelete: "cascade" }),
  status: text("status").notNull(), // "want_to_watch", "watching", "caught_up", "completed", "stopped"
  rating: integer("rating"), // 1-10
  notes: text("notes"),
  // Episode reminders for this show. On by default; muting a show keeps it in
  // "this week" and only stops its notifications.
  reminders: boolean("reminders").default(true).notNull(),
  addedAt: timestamp("added_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

// Episode information
export const episodes = pgTable("episodes", {
  id: text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()::text`),
  showId: text("show_id")
    .notNull()
    .references(() => shows.id, { onDelete: "cascade" }),
  seasonNumber: integer("season_number").notNull(),
  episodeNumber: integer("episode_number").notNull(),
  name: text("name"),
  overview: text("overview"),
  stillPath: text("still_path"),
  airDate: text("air_date"),
  runtime: integer("runtime"),
})

// Watch progress tracking
export const watchProgress = pgTable("watch_progress", {
  id: text("id")
    .primaryKey()
    .default(sql`gen_random_uuid()::text`),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  showId: text("show_id")
    .notNull()
    .references(() => shows.id, { onDelete: "cascade" }),
  seasonNumber: integer("season_number").notNull(),
  episodeNumber: integer("episode_number").notNull(),
  watched: boolean("watched").default(false).notNull(),
  watchedAt: timestamp("watched_at"),
})

/**
 * Sort-support views, declared with .existing() because their SQL lives in
 * database-schema.sql rather than being generated from here.
 *
 * Both existed only inside the hosted project until they were read back out of
 * the catalog during the migration; the shapes below come from those recovered
 * definitions.
 */
export const userShowsWithLastWatch = pgView("user_shows_with_last_watch", {
  id: text("id"),
  userId: text("user_id"),
  showId: text("show_id"),
  status: text("status"),
  rating: integer("rating"),
  notes: text("notes"),
  addedAt: timestamp("added_at"),
  updatedAt: timestamp("updated_at"),
  lastWatchAt: timestamp("last_watch_at"),
}).existing()

export const userShowsWithNextAir = pgView("user_shows_with_next_air", {
  id: text("id"),
  userId: text("user_id"),
  showId: text("show_id"),
  status: text("status"),
  rating: integer("rating"),
  notes: text("notes"),
  addedAt: timestamp("added_at"),
  updatedAt: timestamp("updated_at"),
  // TEXT rather than a date, matching the episodes.air_date column the view
  // reads. The view compares it to now() as a string, which holds only because
  // the values are ISO YYYY-MM-DD.
  nextAirDate: text("next_air_date"),
  nextSeasonNumber: integer("next_season_number"),
  nextEpisodeNumber: integer("next_episode_number"),
}).existing()

// TypeScript types
export type User = typeof users.$inferSelect

export type Show = typeof shows.$inferSelect

export type PublicShow = Pick<Show, keyof typeof publicShowColumns>

export type UserShow = typeof userShows.$inferSelect

export type Episode = typeof episodes.$inferSelect

export type WatchProgress = typeof watchProgress.$inferSelect

// Additional types for frontend
export type { StatusKey } from "./status"

export type PaginatedShowsResponse = {
  shows: ShowWithProgress[]
  total: number
  page: number
  totalPages: number
}

export type SearchResponse = {
  results: ShowSearchResult[]
  page: number
  totalPages: number
  totalResults: number
}

export type NextEpisode = {
  season: number
  episode: number
  name?: string
  airDate: string | null
  daysUntil: number | null
}

export type EpisodeProgress = {
  season: number
  episode: number
  watched: boolean
}

export type ShowStats = {
  totalShows: number
  watchingShows: number
  completedShows: number
  episodesWatched: number
}

export type ShowWithProgress = PublicShow & {
  userShow?: UserShow
  watchedEpisodes?: number
  totalEpisodes?: number
  progress?: number
  nextEpisode?: NextEpisode
  /** Set by the show endpoint; specials load separately, on demand. */
  hasSpecials?: boolean
}

export type ShowSearchResult = {
  id: string
  name: string
  overview: string
  poster_path: string | null
  backdrop_path: string | null
  first_air_date: string
  vote_average: number
  number_of_seasons?: number
  number_of_episodes?: number
  status?: string
  genres?: Array<{ id: number; name: string }>
}

export type ShowSeason = {
  /**
   * Ours, not the provider's: "<showId>-<season>". The seasons endpoint can
   * answer from the episodes table or from the provider, and those two paths
   * have no identifier in common — the episodes table never stored the
   * provider's. A value derived from the numbers both paths do have is stable
   * across them, and across a change of provider.
   */
  id: string
  season_number: number
  name: string
  overview: string
  poster_path: string | null
  air_date: string
  episode_count: number
  episodes?: SeasonEpisode[]
}

export type SeasonEpisode = {
  /** Ours: "<showId>-<season>-<episode>". See ShowSeason.id. */
  id: string
  episode_number: number
  season_number: number
  name: string
  overview: string
  still_path: string | null
  air_date: string
  runtime: number
  /**
   * Specials only, and only when the provider places them: the special airs
   * before S{airs_before_season}·E{airs_before_episode}, or after the whole of
   * airs_after_season.
   */
  airs_before_season?: number | null
  airs_before_episode?: number | null
  airs_after_season?: number | null
}
