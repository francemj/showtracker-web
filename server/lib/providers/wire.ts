import type {
  ShowSeason,
  ShowSearchResult,
} from "../../../packages/shared/schema"
import type { ProviderSeason, ProviderShow } from "./types"

/**
 * Serializers for the API's response shape.
 *
 * Both clients read snake_case fields that originally came straight from the
 * first provider's payloads, so that shape is now our published contract, not an
 * implementation detail. These functions are the only place the internal
 * camelCase types are converted back to it — a provider swap changes what
 * feeds them, not what they emit.
 */

export function toSearchPayload(
  show: ProviderShow,
  id: string
): ShowSearchResult {
  return {
    id,
    name: show.name,
    overview: show.overview ?? "",
    poster_path: show.posterPath,
    backdrop_path: show.backdropPath,
    first_air_date: show.firstAirDate ?? "",
    // The clients call vote_average.toFixed(1), so this has to stay a number
    // even though the column that stores it is text.
    vote_average: show.voteAverage === null ? 0 : Number(show.voteAverage),
    number_of_seasons: show.numberOfSeasons ?? undefined,
    number_of_episodes: show.numberOfEpisodes ?? undefined,
    status: show.status ?? undefined,
  }
}

export function toSeasonPayload(
  showId: string,
  season: ProviderSeason
): ShowSeason {
  return {
    id: `${showId}-${season.seasonNumber}`,
    season_number: season.seasonNumber,
    name: season.name,
    overview: season.overview,
    poster_path: season.posterPath,
    air_date: season.airDate ?? "",
    episode_count: season.episodeCount,
    episodes: season.episodes.map((episode) => ({
      id: `${showId}-${episode.seasonNumber}-${episode.episodeNumber}`,
      episode_number: episode.episodeNumber,
      season_number: episode.seasonNumber,
      name: episode.name ?? "",
      overview: episode.overview ?? "",
      still_path: episode.stillPath,
      air_date: episode.airDate ?? "",
      runtime: episode.runtime ?? 0,
      ...(episode.seasonNumber === 0 && {
        airs_before_season: episode.airsBeforeSeason,
        airs_before_episode: episode.airsBeforeEpisode,
        airs_after_season: episode.airsAfterSeason,
      }),
    })),
  }
}
