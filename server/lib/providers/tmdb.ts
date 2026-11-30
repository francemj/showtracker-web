import { redis } from "../redis"
import type {
  MetadataProvider,
  ProviderEpisode,
  ProviderFetchOptions,
  ProviderSearchResult,
  ProviderSeason,
  ProviderShow,
} from "./types"

const TMDB_API_KEY = process.env.TMDB_API_KEY
const TMDB_BASE_URL = "https://api.themoviedb.org/3"

if (!TMDB_API_KEY) {
  throw new Error("Missing TMDB_API_KEY environment variable")
}

// TMDB is the slow, rate-limited dependency in every request path: one show
// page costs a details call plus one call per season, and a status sweep
// repeats that for the whole library. The payloads change on TMDB's schedule,
// not ours, so they cache well. TTLs are short enough that a new episode or a
// status change ("Returning Series" → "Ended") lands the same day.
const TTL_SECONDS = {
  details: 60 * 60 * 12,
  season: 60 * 60 * 6,
  search: 60 * 60,
} as const

// Cached values are normalized, not raw upstream payloads, so the keyspace is
// versioned. Bumping this abandons entries written under an older shape rather
// than deserializing them into the wrong thing; they expire on their own TTL.
const CACHE_VERSION = "v3"
const key = (...parts: (string | number)[]) =>
  ["tmdb", CACHE_VERSION, ...parts].join(":")

/** The subset of TMDB's response we read. Everything else rides along in `raw`. */
interface TmdbShowPayload {
  id: number
  name?: string
  overview?: string | null
  poster_path?: string | null
  backdrop_path?: string | null
  first_air_date?: string | null
  vote_average?: number | string | null
  number_of_seasons?: number | null
  number_of_episodes?: number | null
  status?: string | null
  genres?: { id: number; name: string }[]
  external_ids?: { imdb_id?: string | null }
}

interface TmdbEpisodePayload {
  episode_number: number
  season_number?: number
  name?: string | null
  overview?: string | null
  still_path?: string | null
  air_date?: string | null
  runtime?: number | null
}

interface TmdbSeasonPayload {
  season_number?: number
  name?: string | null
  overview?: string | null
  poster_path?: string | null
  air_date?: string | null
  episodes?: TmdbEpisodePayload[]
}

/**
 * Read-through cache. Redis is an optimisation, never a dependency — if it is
 * down or slow, callers still get live data.
 */
async function cached<T>(
  cacheKey: string,
  ttlSeconds: number,
  fetcher: () => Promise<T>,
  options: ProviderFetchOptions = {}
): Promise<T> {
  if (!options.forceRefresh) {
    try {
      const hit = await redis.get<T>(cacheKey)
      if (hit) return hit
    } catch (err) {
      console.error(`TMDB cache read failed for ${cacheKey}:`, err)
    }
  }

  const value = await fetcher()

  try {
    await redis.set(cacheKey, value, { ex: ttlSeconds })
  } catch (err) {
    console.error(`TMDB cache write failed for ${cacheKey}:`, err)
  }

  return value
}

async function get<T>(path: string): Promise<T> {
  const separator = path.includes("?") ? "&" : "?"
  const response = await fetch(
    `${TMDB_BASE_URL}${path}${separator}api_key=${TMDB_API_KEY}`
  )
  if (!response.ok) {
    throw new Error(`TMDB request failed (${response.status}): ${path}`)
  }
  return response.json() as Promise<T>
}

function toShow(payload: TmdbShowPayload): ProviderShow {
  return {
    providerId: payload.id,
    name: payload.name ?? "",
    overview: payload.overview ?? null,
    posterPath: payload.poster_path ?? null,
    backdropPath: payload.backdrop_path ?? null,
    firstAirDate: payload.first_air_date ?? null,
    // The column is text: TMDB sends a number, and callers compared it as a
    // string, so the conversion happens once here rather than at each use.
    voteAverage:
      payload.vote_average === null || payload.vote_average === undefined
        ? null
        : String(payload.vote_average),
    numberOfSeasons: payload.number_of_seasons ?? null,
    numberOfEpisodes: payload.number_of_episodes ?? null,
    status: payload.status ?? null,
    genres: payload.genres?.map((genre) => genre.name) ?? [],
    // TMDB returns an empty string as often as null for "no IMDb id".
    imdbId: payload.external_ids?.imdb_id || null,
    raw: payload,
  }
}

function toEpisode(
  payload: TmdbEpisodePayload,
  seasonNumber: number
): ProviderEpisode {
  return {
    seasonNumber: payload.season_number ?? seasonNumber,
    episodeNumber: payload.episode_number,
    name: payload.name ?? null,
    overview: payload.overview ?? null,
    stillPath: payload.still_path ?? null,
    airDate: payload.air_date ?? null,
    runtime: payload.runtime ?? null,
  }
}

function toSeason(
  payload: TmdbSeasonPayload,
  seasonNumber: number
): ProviderSeason {
  const episodes = (payload.episodes ?? []).map((episode) =>
    toEpisode(episode, seasonNumber)
  )
  return {
    seasonNumber: payload.season_number ?? seasonNumber,
    name: payload.name ?? `Season ${seasonNumber}`,
    overview: payload.overview ?? "",
    posterPath: payload.poster_path ?? null,
    airDate: payload.air_date ?? null,
    episodeCount: episodes.length,
    episodes,
  }
}

export const tmdbProvider: MetadataProvider = {
  name: "tmdb",

  async searchShows(query, page = 1, options = {}) {
    return cached<ProviderSearchResult>(
      key("search", query.toLowerCase(), page),
      TTL_SECONDS.search,
      async () => {
        const data = await get<{
          results?: TmdbShowPayload[]
          page?: number
          total_pages?: number
          total_results?: number
        }>(`/search/tv?query=${encodeURIComponent(query)}&page=${page}`)
        return {
          results: (data.results ?? []).map(toShow),
          page: data.page ?? page,
          totalPages: data.total_pages ?? 0,
          totalResults: data.total_results ?? 0,
        }
      },
      options
    )
  },

  async getShow(providerId, options = {}) {
    return cached<ProviderShow>(
      key("show", providerId),
      TTL_SECONDS.details,
      async () =>
        toShow(
          await get<TmdbShowPayload>(
            // Details omit IMDb ids unless asked; this asks in the same request.
            `/tv/${providerId}?append_to_response=external_ids`
          )
        ),
      options
    )
  },

  async getSeason(providerId, seasonNumber, options = {}) {
    return cached<ProviderSeason>(
      key("season", providerId, seasonNumber),
      TTL_SECONDS.season,
      async () =>
        toSeason(
          await get<TmdbSeasonPayload>(
            `/tv/${providerId}/season/${seasonNumber}`
          ),
          seasonNumber
        ),
      options
    )
  },
}
