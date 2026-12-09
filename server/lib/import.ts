import { z } from "zod"
import { and, eq, sql } from "drizzle-orm"

import { db } from "./db"
import { userShows, watchProgress } from "../../packages/shared/schema"
import type { ImportedEpisode } from "../../packages/shared/import/history"
import { parseAirDate } from "../../packages/shared/episode-utils"
import { findProviderId, metadataFor, recordShows } from "./catalog"
import { keyOf, matchEpisodes } from "./episode-match"
import { ensureUserShow, updateInferredStatus } from "./library"
import { provider, ProviderError, type ProviderEpisode } from "./providers"

/**
 * History import from Trakt and TV Time.
 *
 * The browser parses the export and sends only shows and episode numbers, in
 * batches: first to match each show to the catalogue, then, once the user has
 * seen the preview and confirmed, to write the progress. Nothing about an
 * import is kept between requests, so a batch can be retried, and a whole
 * import re-run, without harm: progress the user already has is never touched.
 *
 * Each request stops starting new shows once its time budget is spent and
 * hands the rest back as `pending`, for the client to send again. That keeps
 * a request inside the function's 30 seconds whatever TVDB's latency, and
 * only one batch is in flight per user, which keeps TVDB's load to a trickle.
 */

/** Leaves headroom under Vercel's 30s for the slowest show in flight. */
export const IMPORT_BUDGET_MS = 18_000
const MATCH_BATCH = 25
const APPLY_BATCH = 10
const MAX_EPISODES = 30_000
const CONCURRENCY = 4

export const matchRequest = z.object({
  shows: z
    .array(
      z.object({
        ref: z.string().min(1).max(300),
        name: z.string().max(500),
        year: z.number().int().positive().nullable(),
        tvdbId: z.number().int().positive().nullable(),
        imdbId: z
          .string()
          .regex(/^tt\d+$/)
          .nullable(),
      })
    )
    .min(1)
    .max(MATCH_BATCH),
})

export const applyRequest = z.object({
  shows: z
    .array(
      z.object({
        showId: z.string().uuid(),
        listing: z.enum(["want_to_watch", "stopped"]).nullable(),
        episodes: z.array(
          z.object({
            season: z.number().int().min(0),
            episode: z.number().int().min(0),
            title: z.string().max(500).nullable(),
            watchedAt: z.iso.datetime({ offset: true }),
          })
        ),
      })
    )
    .min(1)
    .max(APPLY_BATCH)
    .refine(
      (shows) =>
        shows.reduce((sum, s) => sum + s.episodes.length, 0) <= MAX_EPISODES,
      `At most ${MAX_EPISODES} episodes per request`
    ),
})

type MatchItem = z.infer<typeof matchRequest>["shows"][number]
type ApplyItem = z.infer<typeof applyRequest>["shows"][number]

/**
 * Runs `work` over `items`, a few at a time, starting nothing once the
 * deadline has passed. Items not started come back in `pending`.
 */
async function withinBudget<T, R>(
  items: T[],
  deadline: number,
  work: (item: T) => Promise<R>
): Promise<{ done: { item: T; result: R }[]; failed: T[]; pending: T[] }> {
  const done: { item: T; result: R }[] = []
  const failed: T[] = []
  const pending: T[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]
      if (Date.now() > deadline) {
        pending.push(item)
        continue
      }
      try {
        done.push({ item, result: await work(item) })
      } catch (error) {
        console.error("Import step failed:", error)
        failed.push(item)
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  return { done, failed, pending }
}

export interface MatchedShow {
  ref: string
  showId: string
  name: string
  year: number | null
  by: "tvdb" | "imdb" | "name-and-year"
}

/**
 * Finds each show in the catalogue: by TVDB id when the source has one, then
 * by IMDb id, then by name and year. TMDB ids never reach here; the client
 * drops them. Matched shows get a row of ours, as search results do, and
 * looking them up warms the provider cache the apply step reads from.
 */
async function findShow(item: MatchItem) {
  if (item.tvdbId && provider.name === "tvdb") {
    try {
      return { show: await provider.getShow(item.tvdbId), by: "tvdb" as const }
    } catch (error) {
      // An id TVDB has since merged or deleted: try the other routes.
      if (!(error instanceof ProviderError && error.status === 404)) throw error
    }
  }
  const found = await findProviderId(item)
  return found && { show: await provider.getShow(found.id), by: found.by }
}

export async function matchShows(items: MatchItem[], deadline: number) {
  const { done, failed, pending } = await withinBudget(
    items,
    deadline,
    findShow
  )
  const found = done.filter(({ result }) => result)
  const ids = await recordShows(found.map(({ result }) => result!.show))
  return {
    matched: found.map(({ item, result }): MatchedShow => {
      const { show, by } = result!
      return {
        ref: item.ref,
        showId: ids.get(show.providerId)!,
        name: show.name,
        year: Number(show.firstAirDate?.slice(0, 4)) || null,
        by,
      }
    }),
    unmatched: done.filter(({ result }) => !result).map(({ item }) => item.ref),
    failed: failed.map((item) => item.ref),
    pending: pending.map((item) => item.ref),
  }
}

/**
 * Which of the catalogue's episodes an imported history covers, with the
 * latest watch time for each. Numbers are checked against the source's titles
 * where it has them (Trakt does, TV Time doesn't) using the same rules as the
 * move to TVDB. An episode the catalogue dates in the future is skipped, as
 * the app won't mark one watched; one it has no date for is taken on the
 * source's word, since the user watched it.
 */
export function planEpisodes(
  imported: ImportedEpisode[],
  targets: ProviderEpisode[],
  now: Date = new Date()
) {
  const byKey = new Map(
    targets.map((t) => [keyOf(t.seasonNumber, t.episodeNumber), t])
  )
  const matches = matchEpisodes(
    imported,
    imported.map((e) => ({ ...e, name: e.title, airDate: null })),
    targets.map((t) => ({
      season: t.seasonNumber,
      episode: t.episodeNumber,
      name: t.name,
      airDate: t.airDate,
    }))
  )

  const rows = new Map<
    string,
    { season: number; episode: number; watchedAt: Date }
  >()
  let unplaced = 0
  let notAired = 0
  for (const e of imported) {
    const match = matches.get(keyOf(e.season, e.episode))
    if (!match) {
      unplaced += 1
      continue
    }
    const airDate = parseAirDate(
      byKey.get(keyOf(match.season, match.episode))?.airDate
    )
    if (airDate && airDate > now) {
      notAired += 1
      continue
    }
    const watchedAt = new Date(Math.min(Date.parse(e.watchedAt), now.getTime()))
    for (const { season, episode } of [match, ...(match.also ?? [])]) {
      const key = keyOf(season, episode)
      const seen = rows.get(key)
      if (!seen || seen.watchedAt < watchedAt) {
        rows.set(key, { season, episode, watchedAt })
      }
    }
  }
  return { rows: Array.from(rows.values()), unplaced, notAired }
}

async function allEpisodes(showId: string): Promise<ProviderEpisode[]> {
  const source = await metadataFor(showId)
  const show = await source.getShow()
  const seasons = await Promise.all(
    Array.from({ length: (show.numberOfSeasons ?? 0) + 1 }, (_, n) =>
      source.getSeason(n)
    )
  )
  return seasons.flatMap((season) => season.episodes)
}

const INSERT_CHUNK = 500

/**
 * Writes one show's history. Only adds: an episode with a progress row
 * already, watched or deliberately unwatched, keeps it, so re-running an
 * import changes nothing and newer local progress always wins.
 *
 * Status follows the same rule as ticking episodes in the app, except that a
 * show the user had already stopped stays stopped, and a show the source says
 * was dropped comes in stopped. A listed show with nothing watched comes in as
 * want-to-watch; one dropped with nothing watched is left out, as there is
 * nothing to resume.
 */
async function applyShow(userId: string, item: ApplyItem) {
  const { rows, unplaced, notAired } = planEpisodes(
    item.episodes,
    await allEpisodes(item.showId)
  )

  const [existing] = await db
    .select({ status: userShows.status })
    .from(userShows)
    .where(and(eq(userShows.userId, userId), eq(userShows.showId, item.showId)))

  let added = 0
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const inserted = await db
      .insert(watchProgress)
      .values(
        rows.slice(i, i + INSERT_CHUNK).map((row) => ({
          userId,
          showId: item.showId,
          seasonNumber: row.season,
          episodeNumber: row.episode,
          watched: true,
          watchedAt: row.watchedAt,
        }))
      )
      .onConflictDoNothing()
      .returning({ id: watchProgress.id })
    added += inserted.length
  }

  const [{ watched }] = await db
    .select({ watched: sql<number>`count(*)::int` })
    .from(watchProgress)
    .where(
      and(
        eq(watchProgress.userId, userId),
        eq(watchProgress.showId, item.showId),
        eq(watchProgress.watched, true)
      )
    )

  if (!existing && item.listing === "stopped" && watched > 0) {
    await db
      .insert(userShows)
      .values({ userId, showId: item.showId, status: "stopped" })
      .onConflictDoNothing({ target: [userShows.userId, userShows.showId] })
  } else if (watched > 0 && existing?.status !== "stopped") {
    if (!existing || added > 0) {
      await ensureUserShow(userId, item.showId)
      await updateInferredStatus(userId, item.showId)
    }
  } else if (!existing && item.listing === "want_to_watch") {
    await db
      .insert(userShows)
      .values({ userId, showId: item.showId, status: "want_to_watch" })
      .onConflictDoNothing({ target: [userShows.userId, userShows.showId] })
  }

  const [after] = await db
    .select({ status: userShows.status })
    .from(userShows)
    .where(and(eq(userShows.userId, userId), eq(userShows.showId, item.showId)))

  return {
    showId: item.showId,
    added,
    alreadyHad: rows.length - added,
    unplaced,
    notAired,
    status: after?.status ?? null,
  }
}

export async function applyShows(
  userId: string,
  items: ApplyItem[],
  deadline: number
) {
  const { done, failed, pending } = await withinBudget(
    items,
    deadline,
    (item) => applyShow(userId, item)
  )
  return {
    applied: done.map(({ result }) => result),
    failed: failed.map((item) => item.showId),
    pending: pending.map((item) => item.showId),
  }
}
