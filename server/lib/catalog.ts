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

/**
 * Numeric show ids are TMDB's, from before show ids were ours. Builds from
 * before then still send them, and so do cached responses on newer ones.
 * Delete this and the branch of resolveShowId that uses it once no installed
 * build predates the change, and in any case before switching providers,
 * after which these numbers name nothing.
 */
const LEGACY_PROVIDER = "tmdb"

function columnsFrom(show: ProviderShow) {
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
 * Turns a show id from a request into one of ours, or null when there is no
 * such show.
 */
export async function resolveShowId(raw: unknown): Promise<string | null> {
  if (typeof raw === "string" && UUID.test(raw)) {
    const [row] = await db
      .select({ id: shows.id })
      .from(shows)
      .where(eq(shows.id, raw))
      .limit(1)
    return row?.id ?? null
  }

  const legacyId =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+$/.test(raw)
        ? Number(raw)
        : NaN
  if (!Number.isSafeInteger(legacyId) || legacyId <= 0) return null
  if (provider.name !== LEGACY_PROVIDER) return null

  const [row] = await db
    .select({ id: shows.id })
    .from(shows)
    .where(
      and(eq(shows.provider, LEGACY_PROVIDER), eq(shows.providerId, legacyId))
    )
    .limit(1)
  if (row) return row.id

  // A legacy id can name a show no one has stored: one an old client saw in
  // search results back when those were not recorded.
  const found = await provider.getShow(legacyId).catch(() => null)
  if (!found) return null
  return (await recordShows([found])).get(found.providerId) ?? null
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
