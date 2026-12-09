import { and, eq, inArray } from "drizzle-orm"
import { db } from "./db"
import { shows } from "../../packages/shared/schema"
import {
  provider,
  type ProviderFetchOptions,
  type ProviderShow,
} from "./providers"

/**
 * The boundary between our show ids and the metadata provider's. Routes deal
 * only in our ids; anything that has to reach the provider comes through here
 * to be translated.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function columnsFrom(show: ProviderShow) {
  return {
    name: show.name,
    overview: show.overview,
    posterPath: show.posterPath,
    backdropPath: show.backdropPath,
    firstAirDate: show.firstAirDate,
    voteAverage: show.voteAverage,
    numberOfSeasons: show.numberOfSeasons,
    numberOfEpisodes: show.numberOfEpisodes,
    status: show.status,
    genres: show.genres,
    imdbId: show.imdbId,
    providerData: show.raw,
    lastUpdated: new Date(),
  }
}

/**
 * Gives each provider show one of our ids, storing any that are new. Search
 * results come through here, so every show a client is ever shown already has
 * a row -- which is what lets the API speak only in our ids. Rows that exist
 * are left alone: a search result is a partial view of a show and must not
 * overwrite a full refresh.
 */
export async function recordShows(
  found: ProviderShow[]
): Promise<Map<number, string>> {
  const unique = Array.from(
    new Map(found.map((s) => [s.providerId, s])).values()
  )
  if (unique.length === 0) return new Map()

  await db
    .insert(shows)
    .values(
      unique.map((show) => ({
        provider: provider.name,
        providerId: show.providerId,
        ...columnsFrom(show),
      }))
    )
    .onConflictDoNothing({ target: [shows.provider, shows.providerId] })

  const rows = await db
    .select({ id: shows.id, providerId: shows.providerId })
    .from(shows)
    .where(
      and(
        eq(shows.provider, provider.name),
        inArray(
          shows.providerId,
          unique.map((s) => s.providerId)
        )
      )
    )
  return new Map(rows.map((row) => [row.providerId, row.id]))
}

/**
 * Finds a show from another catalogue in the provider's, for shows that come
 * without the provider's own id: by IMDb id, the one id every catalogue
 * shares, and failing that by name and first-air year, but only when exactly
 * one search result started airing that year. A wrong match would put someone
 * else's show in a library, so a doubtful one is left unmatched.
 */
export async function findProviderId(show: {
  imdbId: string | null
  name: string
  year: number | null
}): Promise<{ id: number; by: "imdb" | "name-and-year" } | null> {
  if (show.imdbId) {
    const id = await provider.findByImdbId(show.imdbId)
    if (id) return { id, by: "imdb" }
  }
  if (!show.year || !show.name) return null
  const { results } = await provider.searchShows(show.name)
  const sameYear = results.filter((r) =>
    r.firstAirDate?.startsWith(String(show.year))
  )
  return sameYear.length === 1
    ? { id: sameYear[0].providerId, by: "name-and-year" }
    : null
}

/**
 * Turns a show id from a request into one of ours, or null when there is no
 * such show.
 */
export async function resolveShowId(raw: unknown): Promise<string | null> {
  if (typeof raw !== "string" || !UUID.test(raw)) return null
  const [row] = await db
    .select({ id: shows.id })
    .from(shows)
    .where(eq(shows.id, raw))
    .limit(1)
  return row?.id ?? null
}

/**
 * Provider fetchers bound to one show. The provider id is looked up once, so a
 * loop over a show's seasons costs one query rather than one per season.
 *
 * Refuses a show stored under a different provider. Its provider id belongs to
 * another catalogue, and looking it up in this one would return some other
 * show without any error -- such rows have to be remapped first.
 */
export async function metadataFor(showId: string) {
  const [row] = await db
    .select({ provider: shows.provider, providerId: shows.providerId })
    .from(shows)
    .where(eq(shows.id, showId))
    .limit(1)
  if (!row) throw new Error(`No show ${showId}`)
  if (row.provider !== provider.name) {
    throw new Error(
      `Show ${showId} is stored under ${row.provider}, not the active provider ${provider.name}`
    )
  }
  return {
    getShow: (options?: ProviderFetchOptions) =>
      provider.getShow(row.providerId, options),
    getSeason: (seasonNumber: number, options?: ProviderFetchOptions) =>
      provider.getSeason(row.providerId, seasonNumber, options),
  }
}

/**
 * Fetches a show's current details and writes them to its row. A failed write
 * is logged rather than thrown: callers want the details, and the row will be
 * refreshed again on the next pass.
 */
export async function refreshShow(
  showId: string,
  options: ProviderFetchOptions = {}
): Promise<ProviderShow> {
  const show = await (await metadataFor(showId)).getShow(options)
  try {
    await db.update(shows).set(columnsFrom(show)).where(eq(shows.id, showId))
  } catch (error) {
    console.error("Show refresh write failed:", error)
  }
  return show
}
