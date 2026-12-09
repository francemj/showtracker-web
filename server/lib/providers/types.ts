/**
 * The internal shape of show metadata, independent of which provider supplied
 * it. Everything above the provider adapters works in these types; the raw
 * upstream payload never escapes an adapter except as `raw`, which is stored
 * verbatim so a later backfill can reread fields we don't model yet.
 */

export interface ProviderEpisode {
  seasonNumber: number
  episodeNumber: number
  name: string | null
  overview: string | null
  stillPath: string | null
  airDate: string | null
  runtime: number | null
  /**
   * Where a special falls among the regular episodes, when the provider says.
   * Always null for regular episodes.
   */
  airsBeforeSeason: number | null
  airsBeforeEpisode: number | null
  airsAfterSeason: number | null
}

export interface ProviderSeason {
  seasonNumber: number
  name: string
  overview: string
  posterPath: string | null
  airDate: string | null
  episodeCount: number
  episodes: ProviderEpisode[]
}

export interface ProviderShow {
  /** The provider's own identifier. Never our key; stored as data. */
  providerId: number
  /**
   * The one identifier every provider shares, and so the join key for moving
   * shows between them. Search results don't carry it, so it can be null.
   */
  imdbId: string | null
  name: string
  overview: string | null
  /** Complete artwork URLs, ready to display. */
  posterPath: string | null
  backdropPath: string | null
  firstAirDate: string | null
  voteAverage: string | null
  numberOfSeasons: number | null
  numberOfEpisodes: number | null
  /**
   * Production status in the words the clients compare against: "Returning
   * Series", "Ended" or "In Production".
   */
  status: string | null
  genres: string[]
  raw: unknown
}

export interface ProviderSearchResult {
  results: ProviderShow[]
  page: number
  totalPages: number
  totalResults: number
}

export interface ProviderFetchOptions {
  /**
   * Skip the cached copy and fetch upstream. The background sync exists to
   * pull the provider's latest into our database, so it must never be served a
   * cached response — that would refresh the source of truth with data we
   * already had. The fresh result is still written back, so the sync warms the
   * cache for everyone else.
   */
  forceRefresh?: boolean
}

export interface MetadataProvider {
  /** Stable identifier written to shows.provider. */
  readonly name: string
  searchShows(
    query: string,
    page?: number,
    options?: ProviderFetchOptions
  ): Promise<ProviderSearchResult>
  getShow(
    providerId: number,
    options?: ProviderFetchOptions
  ): Promise<ProviderShow>
  getSeason(
    providerId: number,
    seasonNumber: number,
    options?: ProviderFetchOptions
  ): Promise<ProviderSeason>
  /**
   * The provider id of the show with this IMDb id, or null when the provider
   * doesn't know it. How shows from other catalogues are found.
   */
  findByImdbId(imdbId: string): Promise<number | null>
  /** Whether a stored show (its `raw`) lists a specials season. */
  hasSpecials(raw: unknown): boolean
}

/** An upstream request the provider refused, with its HTTP status. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}
