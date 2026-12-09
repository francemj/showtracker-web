import type { ShowSeason, EpisodeProgress, StatusKey } from "./schema"
import { isEpisodeAired } from "./episode-utils"

export function isEpisodeWatched(
  progress: EpisodeProgress[] | undefined,
  seasonNumber: number,
  episodeNumber: number
): boolean {
  return !!progress?.some(
    (wp) =>
      wp.season === seasonNumber && wp.episode === episodeNumber && wp.watched
  )
}

// Specials (season 0) sit outside watch order: marking one never cascades to
// other episodes, and marking a regular episode never sweeps in specials.
const isSpecials = (seasonNumber: number) => seasonNumber === 0

export function hasUnwatchedEpisodesBefore(
  seasons: ShowSeason[] | undefined,
  progress: EpisodeProgress[] | undefined,
  targetSeason: number,
  targetEpisode: number
): boolean {
  if (!seasons || isSpecials(targetSeason)) return false
  for (const season of seasons) {
    if (isSpecials(season.season_number)) continue
    // `continue`, not `break`: a break would end the scan at the first season
    // above the target, which is only safe if seasons arrive ascending. The
    // API happens to return them that way, but the signature does not say so
    // and buildEpisodesToMark does not assume it.
    if (season.season_number > targetSeason) continue
    if (season.episodes) {
      for (const episode of season.episodes) {
        if (!isEpisodeAired(episode.air_date)) continue
        if (season.season_number < targetSeason) {
          if (
            !isEpisodeWatched(
              progress,
              season.season_number,
              episode.episode_number
            )
          )
            return true
        } else if (
          season.season_number === targetSeason &&
          episode.episode_number < targetEpisode
        ) {
          if (
            !isEpisodeWatched(
              progress,
              season.season_number,
              episode.episode_number
            )
          )
            return true
        }
      }
    }
  }
  return false
}

export function buildEpisodesToMark(
  seasons: ShowSeason[] | undefined,
  progress: EpisodeProgress[] | undefined,
  targetSeason: number,
  targetEpisode: number
): Array<{ season: number; episode: number; watched: true }> {
  if (!seasons) return []
  const episodesToMark: Array<{
    season: number
    episode: number
    watched: true
  }> = []
  if (isSpecials(targetSeason)) return episodesToMark
  for (const season of seasons) {
    if (isSpecials(season.season_number)) continue
    if (season.season_number > targetSeason) continue
    if (season.episodes) {
      for (const episode of season.episodes) {
        if (!isEpisodeAired(episode.air_date)) continue
        if (season.season_number < targetSeason) {
          if (
            !isEpisodeWatched(
              progress,
              season.season_number,
              episode.episode_number
            )
          )
            episodesToMark.push({
              season: season.season_number,
              episode: episode.episode_number,
              watched: true,
            })
        } else if (
          season.season_number === targetSeason &&
          episode.episode_number <= targetEpisode
        ) {
          if (
            !isEpisodeWatched(
              progress,
              season.season_number,
              episode.episode_number
            )
          )
            episodesToMark.push({
              season: season.season_number,
              episode: episode.episode_number,
              watched: true,
            })
        }
      }
    }
  }
  return episodesToMark
}

export function buildEpisodesToUnmark(
  seasons: ShowSeason[] | undefined,
  progress: EpisodeProgress[] | undefined,
  targetSeason: number,
  targetEpisode: number
): Array<{ season: number; episode: number; watched: false }> {
  if (!seasons) return []
  const episodesToUnmark: Array<{
    season: number
    episode: number
    watched: false
  }> = []
  if (isSpecials(targetSeason)) return episodesToUnmark
  for (const season of seasons) {
    if (isSpecials(season.season_number)) continue
    if (season.season_number < targetSeason) continue
    if (season.episodes) {
      for (const episode of season.episodes) {
        if (!isEpisodeAired(episode.air_date)) continue
        if (season.season_number > targetSeason) {
          if (
            isEpisodeWatched(
              progress,
              season.season_number,
              episode.episode_number
            )
          )
            episodesToUnmark.push({
              season: season.season_number,
              episode: episode.episode_number,
              watched: false,
            })
        } else if (
          season.season_number === targetSeason &&
          episode.episode_number >= targetEpisode
        ) {
          if (
            isEpisodeWatched(
              progress,
              season.season_number,
              episode.episode_number
            )
          )
            episodesToUnmark.push({
              season: season.season_number,
              episode: episode.episode_number,
              watched: false,
            })
        }
      }
    }
  }
  return episodesToUnmark
}

// Last aired episode across a show, walking seasons from the end. Skips
// specials (season 0). Returns null when nothing has aired yet.
export function findLastAiredEpisode(
  seasons: ShowSeason[] | undefined
): { season: number; episode: number } | null {
  if (!seasons) return null
  const ordered = [...seasons]
    .filter((s) => !isSpecials(s.season_number))
    .sort((a, b) => b.season_number - a.season_number)

  for (const season of ordered) {
    let lastEpisode = 0
    for (const episode of season.episodes ?? []) {
      if (isEpisodeAired(episode.air_date))
        lastEpisode = Math.max(lastEpisode, episode.episode_number)
    }
    if (lastEpisode > 0)
      return { season: season.season_number, episode: lastEpisode }
  }
  return null
}

// The single definition of how watch progress maps to a collection status.
// Used by the server after every progress change, and by the web client when
// resuming a stopped show so both agree on where the show lands.
export function inferShowStatus({
  productionStatus,
  watchedEpisodes,
  totalAiredEpisodes,
}: {
  productionStatus: string | null | undefined
  watchedEpisodes: number
  totalAiredEpisodes: number
}): StatusKey {
  if (watchedEpisodes === 0) return "want_to_watch"

  const isShowEnded =
    productionStatus === "Ended" || productionStatus === "Canceled"
  const allAiredWatched =
    totalAiredEpisodes > 0 && watchedEpisodes >= totalAiredEpisodes

  if (allAiredWatched) return isShowEnded ? "completed" : "caught_up"
  return "watching"
}
