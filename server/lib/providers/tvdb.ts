import { redis } from "../redis"
import { cached } from "./cache"
import {
  ProviderError,
  type MetadataProvider,
  type ProviderEpisode,
  type ProviderFetchOptions,
  type ProviderSearchResult,
  type ProviderSeason,
  type ProviderShow,
} from "./types"

const TVDB_API_KEY = process.env.TVDB_API_KEY
const TVDB_BASE_URL = "https://api4.thetvdb.com/v4"
const ARTWORK_BASE_URL = "https://artworks.thetvdb.com"

if (!TVDB_API_KEY) {
  throw new Error("Missing TVDB_API_KEY environment variable")
}

// TVDB recommends caching its responses and syncing on your own schedule. TTLs
// are short enough that a new episode or an "Ended" status lands the same day.
const TTL_SECONDS = {
  details: 60 * 60 * 12,
  episodes: 60 * 60 * 6,
  search: 60 * 60,
} as const

// Cached values are normalized, so the keyspace is versioned: bumping this
// abandons entries written under an older shape. They expire on their own TTL.
const CACHE_VERSION = "v2"
const key = (...parts: (string | number)[]) =>
  ["tvdb", CACHE_VERSION, ...parts].join(":")

const SEARCH_PAGE_SIZE = 20
const LANGUAGE = "eng"

// Artwork type ids for series, from /artwork/types. They have been stable
// since v4 launched; looking them up on every request would cost a call to
// learn two constants.
const ARTWORK_POSTER = 2
const ARTWORK_BACKGROUND = 3

/** The subset of TVDB's payloads we read. Everything else rides along in `raw`. */
interface TvdbRemoteId {
  id: string
  sourceName?: string
}

interface TvdbArtwork {
  image?: string | null
  type?: number
  language?: string | null
  score?: number | null
}

interface TvdbSeasonRecord {
  number?: number
  name?: string | null
  image?: string | null
  type?: { id?: number; type?: string }
}

interface TvdbSeriesRecord {
  id: number
  name?: string | null
  overview?: string | null
  image?: string | null
  firstAired?: string | null
  status?: { name?: string | null } | null
  genres?: { name: string }[]
  remoteIds?: TvdbRemoteId[]
  artworks?: TvdbArtwork[]
  seasons?: TvdbSeasonRecord[]
  defaultSeasonType?: number
  translations?: {
    nameTranslations?: { language: string; name?: string | null }[]
    overviewTranslations?: { language: string; overview?: string | null }[]
  }
  characters?: unknown
  trailers?: unknown
}

interface TvdbEpisodeRecord {
  seasonNumber: number
  number: number
  name?: string | null
  overview?: string | null
  image?: string | null
  aired?: string | null
  runtime?: number | null
  airsBeforeSeason?: number | null
  airsBeforeEpisode?: number | null
  airsAfterSeason?: number | null
}

interface TvdbSearchRecord {
  tvdb_id: string
  name?: string | null
  translations?: Record<string, string>
  overviews?: Record<string, string>
  overview?: string | null
  image_url?: string | null
  first_air_time?: string | null
  status?: string | null
  genres?: string[]
  remote_ids?: TvdbRemoteId[]
}

interface TvdbResponse<T> {
  data: T
  links?: { next?: string | null; total_items?: number }
}

/**
 * The clients compare production status against these strings to tell a show
 * that has finished from one that is between seasons, so TVDB's vocabulary is
 * translated rather than passed through.
 */
const STATUS: Record<string, string> = {
  Continuing: "Returning Series",
  Ended: "Ended",
  Upcoming: "In Production",
}

let token: string | null = null
const TOKEN_KEY = "tvdb:token"
// Tokens last a month; refreshing early keeps a cached one from expiring
// mid-request.
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 25

async function login(): Promise<string> {
  const response = await fetch(`${TVDB_BASE_URL}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apikey: TVDB_API_KEY }),
  })
  if (!response.ok) {
    throw new Error(`TVDB login failed (${response.status})`)
  }
  const { data } = (await response.json()) as TvdbResponse<{ token: string }>
  try {
    await redis.set(TOKEN_KEY, data.token, { ex: TOKEN_TTL_SECONDS })
  } catch (err) {
    console.error("TVDB token cache write failed:", err)
  }
  return data.token
}

// Concurrent requests share one token lookup, so a rejected token leads to a
// single login rather than one per request in flight.
let pendingToken: Promise<string> | null = null

async function loadToken(): Promise<string> {
  try {
    const stored = await redis.get<string>(TOKEN_KEY)
    if (stored) return stored
  } catch (err) {
    console.error("TVDB token cache read failed:", err)
  }
  return login()
}

async function authToken(): Promise<string> {
  if (token) return token
  pendingToken ??= loadToken()
    .then((loaded) => (token = loaded))
    .finally(() => (pendingToken = null))
  return pendingToken
}

async function forgetToken(rejected: string) {
  // Another request may already have replaced it; only drop the one refused.
  if (token !== rejected) return
  token = null
  try {
    await redis.del(TOKEN_KEY)
  } catch (err) {
    console.error("TVDB token cache clear failed:", err)
  }
}

async function get<T>(path: string, retried = false): Promise<TvdbResponse<T>> {
  const url = path.startsWith("http") ? path : `${TVDB_BASE_URL}${path}`
  const used = await authToken()
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${used}` },
  })
  // A token revoked or expired early: log in again, once.
  if (response.status === 401 && !retried) {
    await forgetToken(used)
    return get<T>(path, true)
  }
  if (!response.ok) {
    throw new ProviderError(
      `TVDB request failed (${response.status}): ${path}`,
      response.status
    )
  }
  return response.json() as Promise<TvdbResponse<T>>
}

// TVDB tells same-named shows apart by appending the year ("Taboo (2017)").
// The clients show the year beside the name already. Other qualifiers, like
// "House of Cards (US)", say something the year doesn't, so they stay.
const YEAR_SUFFIX = / \((19|20)\d{2}\)$/

function displayName(name: string | null | undefined): string {
  return (name ?? "").replace(YEAR_SUFFIX, "")
}

/** TVDB mostly sends complete URLs, but older records carry bare paths. */
function artworkUrl(image: string | null | undefined): string | null {
  if (!image) return null
  return image.startsWith("/") ? `${ARTWORK_BASE_URL}${image}` : image
}

function imdbIdOf(remoteIds: TvdbRemoteId[] | undefined): string | null {
  return remoteIds?.find((r) => r.sourceName === "IMDB")?.id || null
}

/**
 * The best-scored artwork of a type, taking languages in the order given and
 * any other language last. Null is artwork with no text on it.
 */
function pickArtwork(
  artworks: TvdbArtwork[],
  type: number,
  languages: (string | null)[]
): string | null {
  const rank = (a: TvdbArtwork) => {
    const i = languages.indexOf(a.language ?? null)
    return i === -1 ? languages.length : i
  }
  const best = artworks
    .filter((a) => a.type === type && a.image)
    .sort((a, b) => rank(a) - rank(b) || (b.score ?? 0) - (a.score ?? 0))[0]
  return artworkUrl(best?.image)
}

function toEpisode(record: TvdbEpisodeRecord): ProviderEpisode {
  // TVDB sends 0 or nothing for "no placement"; season 0 itself is never a
  // meaningful neighbour, and placement means nothing for regular episodes.
  const placement = (n: number | null | undefined) =>
    record.seasonNumber === 0 && n ? n : null
  return {
    seasonNumber: record.seasonNumber,
    episodeNumber: record.number,
    name: record.name ?? null,
    overview: record.overview ?? null,
    stillPath: artworkUrl(record.image),
    airDate: record.aired || null,
    runtime: record.runtime ?? null,
    airsBeforeSeason: placement(record.airsBeforeSeason),
    airsBeforeEpisode: placement(record.airsBeforeEpisode),
    airsAfterSeason: placement(record.airsAfterSeason),
  }
}

function toShow(
  series: TvdbSeriesRecord,
  episodes: ProviderEpisode[]
): ProviderShow {
  const name =
    series.translations?.nameTranslations?.find((t) => t.language === LANGUAGE)
      ?.name || series.name
  const overview =
    series.translations?.overviewTranslations?.find(
      (t) => t.language === LANGUAGE
    )?.overview || series.overview
  const artworks = series.artworks ?? []
  const regular = episodes.filter((e) => e.seasonNumber > 0)
  const seasonNumbers = [
    ...regular.map((e) => e.seasonNumber),
    ...defaultSeasons(series).map((s) => s.number ?? 0),
  ]

  // Characters and artwork lists run to hundreds of entries and nothing reads
  // them back, so they're left out of the stored copy.
  const raw: Partial<TvdbSeriesRecord> = { ...series }
  delete raw.characters
  delete raw.artworks
  delete raw.trailers
  // TVDB lists a specials season for many shows that have no specials, so
  // the stored copy keeps it only when it holds episodes. hasSpecials reads it.
  if (!episodes.some((e) => e.seasonNumber === 0)) {
    raw.seasons = series.seasons?.filter((s) => s.number !== 0)
  }

  return {
    providerId: series.id,
    imdbId: imdbIdOf(series.remoteIds),
    name: displayName(name),
    overview: overview ?? null,
    posterPath:
      pickArtwork(artworks, ARTWORK_POSTER, [LANGUAGE, null]) ??
      artworkUrl(series.image),
    // A background tagged English usually has the title logo printed on it,
    // so textless ones come first.
    backdropPath: pickArtwork(artworks, ARTWORK_BACKGROUND, [null, LANGUAGE]),
    firstAirDate: series.firstAired || null,
    // TVDB has no user rating; its score is a popularity hint with no scale.
    voteAverage: null,
    numberOfSeasons: seasonNumbers.length ? Math.max(...seasonNumbers) : null,
    numberOfEpisodes: regular.length,
    status: STATUS[series.status?.name ?? ""] ?? series.status?.name ?? null,
    genres: series.genres?.map((g) => g.name) ?? [],
    raw,
  }
}

function toSearchShow(record: TvdbSearchRecord): ProviderShow {
  return {
    providerId: Number(record.tvdb_id),
    imdbId: imdbIdOf(record.remote_ids),
    name: displayName(record.translations?.[LANGUAGE] || record.name),
    overview: record.overviews?.[LANGUAGE] || record.overview || null,
    posterPath: artworkUrl(record.image_url),
    backdropPath: null,
    firstAirDate: record.first_air_time || null,
    voteAverage: null,
    numberOfSeasons: null,
    numberOfEpisodes: null,
    status: STATUS[record.status ?? ""] ?? record.status ?? null,
    genres: record.genres ?? [],
    raw: record,
  }
}

/** Seasons in the order TVDB uses by default, the one the episode list follows. */
function defaultSeasons(series: TvdbSeriesRecord): TvdbSeasonRecord[] {
  return (series.seasons ?? []).filter((s) =>
    series.defaultSeasonType
      ? s.type?.id === series.defaultSeasonType
      : s.type?.type === "official"
  )
}

async function fetchSeries(providerId: number): Promise<TvdbSeriesRecord> {
  const { data } = await get<TvdbSeriesRecord>(
    `/series/${providerId}/extended?meta=translations`
  )
  return data
}

async function fetchEpisodes(providerId: number): Promise<ProviderEpisode[]> {
  const episodes: ProviderEpisode[] = []
  let next: string | null =
    `/series/${providerId}/episodes/default/${LANGUAGE}?page=0`
  while (next) {
    const page: TvdbResponse<{ episodes?: TvdbEpisodeRecord[] }> =
      await get(next)
    episodes.push(...(page.data.episodes ?? []).map(toEpisode))
    next = page.links?.next ?? null
  }
  return episodes
}

// A show page asks for every season at once, and each season is cut from the
// same episode list. Sharing the in-flight request means one fetch, not one per
// season, even when the cache is cold or bypassed.
const inFlight = new Map<string, Promise<unknown>>()

function shared<T>(id: string, load: () => Promise<T>): Promise<T> {
  const pending = inFlight.get(id)
  if (pending) return pending as Promise<T>
  const promise = load().finally(() => inFlight.delete(id))
  inFlight.set(id, promise)
  return promise
}

function seriesFor(providerId: number, options: ProviderFetchOptions) {
  const id = key("series", providerId)
  return shared(`${id}:${!!options.forceRefresh}`, () =>
    cached(id, TTL_SECONDS.details, () => fetchSeries(providerId), options)
  )
}

function episodesFor(providerId: number, options: ProviderFetchOptions) {
  const id = key("episodes", providerId)
  return shared(`${id}:${!!options.forceRefresh}`, () =>
    cached(id, TTL_SECONDS.episodes, () => fetchEpisodes(providerId), options)
  )
}

export const tvdbProvider: MetadataProvider = {
  name: "tvdb",

  hasSpecials(raw) {
    return defaultSeasons((raw ?? {}) as TvdbSeriesRecord).some(
      (s) => s.number === 0
    )
  },

  async searchShows(query, page = 1, options = {}) {
    return cached<ProviderSearchResult>(
      key("search", query.toLowerCase(), page),
      TTL_SECONDS.search,
      async () => {
        const params = new URLSearchParams({
          query,
          type: "series",
          limit: String(SEARCH_PAGE_SIZE),
          offset: String((page - 1) * SEARCH_PAGE_SIZE),
        })
        const { data, links } = await get<TvdbSearchRecord[]>(
          `/search?${params}`
        )
        const total = links?.total_items ?? data?.length ?? 0
        return {
          results: (data ?? []).map(toSearchShow),
          page,
          totalPages: Math.ceil(total / SEARCH_PAGE_SIZE),
          totalResults: total,
        }
      },
      options
    )
  },

  // Wrapped in an object so a miss is cached too: `cached` reads a bare null
  // as "not cached", and an import retried for the same unknown ids would
  // otherwise ask TVDB again every time.
  async findByImdbId(imdbId) {
    const { id } = await cached(
      key("imdb", imdbId),
      TTL_SECONDS.details,
      async () => {
        const { data } = await get<{ series?: { id: number } }[]>(
          `/search/remoteid/${encodeURIComponent(imdbId)}`
        )
        return { id: data?.find((match) => match.series)?.series?.id ?? null }
      }
    )
    return id
  },

  async getShow(providerId, options = {}) {
    const [series, episodes] = await Promise.all([
      seriesFor(providerId, options),
      episodesFor(providerId, options),
    ])
    return toShow(series, episodes)
  },

  async getSeason(providerId, seasonNumber, options = {}) {
    const [series, episodes] = await Promise.all([
      // Season names and posters change rarely; only the episodes need to be
      // current, so a forced refresh doesn't refetch the whole series.
      seriesFor(providerId, {}),
      episodesFor(providerId, options),
    ])
    const record = defaultSeasons(series).find((s) => s.number === seasonNumber)
    const inSeason = episodes
      .filter((e) => e.seasonNumber === seasonNumber)
      .sort((a, b) => a.episodeNumber - b.episodeNumber)
    const airDates = inSeason
      .map((e) => e.airDate)
      .filter((d): d is string => !!d)
      .sort()
    return {
      seasonNumber,
      name:
        record?.name ||
        (seasonNumber === 0 ? "Specials" : `Season ${seasonNumber}`),
      overview: "",
      posterPath: artworkUrl(record?.image),
      airDate: airDates[0] ?? null,
      episodeCount: inSeason.length,
      episodes: inSeason,
    } satisfies ProviderSeason
  },
}
