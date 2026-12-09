import { and, asc, eq, gt, gte, inArray, lte } from "drizzle-orm"
import { db } from "./db"
import {
  episodes,
  shows,
  userShows,
  type UpcomingEpisode,
} from "../../packages/shared/schema"

// Reminders are for shows someone is following right now: watching, or caught
// up and waiting for more. Want to watch hasn't started; completed and stopped
// are over.
const FOLLOWED = ["watching", "caught_up"]

/**
 * Episodes in a user's followed shows whose air date falls in [from, to], both
 * YYYY-MM-DD. Specials (season 0) are left out, as they are everywhere else
 * "next" is worked out.
 */
export async function upcomingEpisodes(
  userId: string,
  from: string,
  to: string
): Promise<UpcomingEpisode[]> {
  const rows = await db
    .select({
      showId: shows.id,
      showName: shows.name,
      posterPath: shows.posterPath,
      season: episodes.seasonNumber,
      episode: episodes.episodeNumber,
      name: episodes.name,
      airDate: episodes.airDate,
      reminders: userShows.reminders,
    })
    .from(userShows)
    .innerJoin(shows, eq(shows.id, userShows.showId))
    .innerJoin(episodes, eq(episodes.showId, userShows.showId))
    .where(
      and(
        eq(userShows.userId, userId),
        inArray(userShows.status, FOLLOWED),
        gt(episodes.seasonNumber, 0),
        gte(episodes.airDate, from),
        lte(episodes.airDate, to)
      )
    )
    .orderBy(
      asc(episodes.airDate),
      asc(shows.name),
      asc(episodes.seasonNumber),
      asc(episodes.episodeNumber)
    )

  // The range filter already excludes a missing air date.
  return rows.map((row) => ({ ...row, airDate: row.airDate! }))
}
