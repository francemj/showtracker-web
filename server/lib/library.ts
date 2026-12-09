import { and, eq, isNotNull, lte, ne, sql } from "drizzle-orm"
import { db } from "./db"
import {
  episodes,
  shows,
  userShows,
  watchProgress,
} from "../../packages/shared/schema"
import { inferShowStatus } from "../../packages/shared/episode-progress"
import { metadataFor, refreshShow } from "./catalog"
import type { ProviderSeason } from "./providers"

/**
 * Keeping a user's library consistent with their watch progress: the episode
 * cache that status is counted against, and the status itself. Shared by the
 * progress routes and history import, so both land a show in the same place.
 */

// Ensure episodes are cached for a show (fetches from the provider if missing). No-op if already cached.
export async function ensureEpisodesCached(showId: string): Promise<void> {
  const [cachedCount] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(episodes)
    .where(and(eq(episodes.showId, showId), ne(episodes.seasonNumber, 0)))
  if (cachedCount.value > 0) return

  const selectSeasonCount = async () => {
    const [row] = await db
      .select({ numberOfSeasons: shows.numberOfSeasons })
      .from(shows)
      .where(eq(shows.id, showId))
      .limit(1)
    return row
  }

  let show = await selectSeasonCount()

  if (!show?.numberOfSeasons) {
    await refreshShow(showId)
    show = await selectSeasonCount()
  }

  const n = show?.numberOfSeasons
  if (!n) return

  const source = await metadataFor(showId)
  const seasons = await Promise.all(
    Array.from({ length: n }, (_, i) => i + 1).map((s) => source.getSeason(s))
  )
  await cacheEpisodesInDatabase(showId, seasons)
}

// Cache episodes in the database for faster lookups
export async function cacheEpisodesInDatabase(
  showId: string,
  seasons: ProviderSeason[]
) {
  try {
    const episodesToCache: (typeof episodes.$inferInsert)[] = []

    for (const season of seasons) {
      for (const episode of season.episodes) {
        episodesToCache.push({
          showId,
          seasonNumber: season.seasonNumber,
          episodeNumber: episode.episodeNumber,
          name: episode.name,
          airDate: episode.airDate,
          runtime: episode.runtime,
          overview: episode.overview,
          stillPath: episode.stillPath,
        })
      }
    }

    if (episodesToCache.length > 0) {
      // Upsert episodes in batches with error handling
      const CHUNK_SIZE = 100
      for (let i = 0; i < episodesToCache.length; i += CHUNK_SIZE) {
        const chunk = episodesToCache.slice(i, i + CHUNK_SIZE)

        await db
          .insert(episodes)
          .values(chunk)
          .onConflictDoUpdate({
            target: [
              episodes.showId,
              episodes.seasonNumber,
              episodes.episodeNumber,
            ],
            set: {
              name: sql`excluded.name`,
              overview: sql`excluded.overview`,
              stillPath: sql`excluded.still_path`,
              airDate: sql`excluded.air_date`,
              runtime: sql`excluded.runtime`,
            },
          })
      }
      console.log(
        `✓ Cached ${episodesToCache.length} episodes for show ${showId}`
      )
    }
  } catch (error) {
    console.error(`Error caching episodes for show ${showId}:`, error)
    throw error
  }
}

// Marking an episode watched is a statement that you are tracking the show, so
// every progress write makes sure a user_shows row exists first. Without this,
// `watch_progress` rows accumulate for shows that were never added — and
// updateInferredStatus, which UPDATEs user_shows by (user_id, show_id), matches
// zero rows and silently does nothing. Adding the show later then inherits that
// orphaned progress, arriving with a status that contradicts it.
export async function ensureUserShow(
  userId: string,
  showId: string
): Promise<void> {
  // Seeded, not decided: updateInferredStatus runs immediately after every
  // caller and replaces this with the status the progress actually implies.
  // onConflictDoNothing replaces a select-then-insert that could double-insert
  // when two episodes were ticked at once.
  try {
    await db
      .insert(userShows)
      .values({ userId, showId, status: "watching" })
      .onConflictDoNothing({ target: [userShows.userId, userShows.showId] })
  } catch (error) {
    console.error(`Error creating user_shows row for show ${showId}:`, error)
  }
}

// Update show status based on watch progress and show details
// This is called whenever progress changes to keep the stored status in sync
// Uses cached episodes from the database for accurate aired episode counting
export async function updateInferredStatus(
  userId: string,
  showId: string
): Promise<string | null> {
  try {
    // Get show status
    const [show] = await db
      .select({ status: shows.status })
      .from(shows)
      .where(eq(shows.id, showId))
      .limit(1)

    if (!show) {
      console.log(`⚠ Show ${showId} not found, skipping status update`)
      return null
    }

    // Count watched episodes. Specials never count toward completion.
    const [watched] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(watchProgress)
      .where(
        and(
          eq(watchProgress.userId, userId),
          eq(watchProgress.showId, showId),
          eq(watchProgress.watched, true),
          ne(watchProgress.seasonNumber, 0)
        )
      )
    const watchedCount = watched?.value ?? 0

    // Count aired episodes from cached episodes table
    const now = new Date().toISOString()
    const countAired = async () => {
      const [row] = await db
        .select({ value: sql<number>`count(*)::int` })
        .from(episodes)
        .where(
          and(
            eq(episodes.showId, showId),
            ne(episodes.seasonNumber, 0),
            isNotNull(episodes.airDate),
            lte(episodes.airDate, now) // Only count aired episodes
          )
        )
      return row?.value ?? 0
    }

    let totalAiredEpisodes = await countAired()

    // If no episodes cached yet, try to fetch and cache from the provider, then re-query
    if (totalAiredEpisodes === 0) {
      await ensureEpisodesCached(showId)
      totalAiredEpisodes = await countAired()
      if (totalAiredEpisodes === 0) {
        console.log(
          `⚠ No cached episodes for show ${showId}, skipping status update`
        )
        return null
      }
    }

    // Determine new status based on aired episodes
    const newStatus = inferShowStatus({
      productionStatus: show.status,
      watchedEpisodes: watchedCount,
      totalAiredEpisodes,
    })

    // Update the status in the database
    try {
      await db
        .update(userShows)
        .set({ status: newStatus, updatedAt: new Date() })
        .where(and(eq(userShows.userId, userId), eq(userShows.showId, showId)))
    } catch (updateError) {
      console.error(
        `Error updating user_shows status for show ${showId}:`,
        updateError
      )
      return null
    }

    console.log(
      `✓ Auto-updated show ${showId} status to "${newStatus}" (${watchedCount}/${totalAiredEpisodes} aired episodes watched, show status: ${show.status})`
    )
    return newStatus
  } catch (error) {
    console.error(`Error updating inferred status:`, error)
    // Don't throw - we don't want status updates to fail progress tracking
    return null
  }
}
