/**
 * How a user's watch history becomes the numbers on a show card.
 *
 * Specials (season 0) can be watched, but never count: TVDB's specials lists
 * run long with featurettes and extras, so counting them would keep almost
 * every show from ever reading as finished, and would put some extra ahead of
 * the real next episode.
 */

export interface CachedEpisode {
  seasonNumber: number
  episodeNumber: number
  airDate: string | null
  name: string | null
}

export interface NextEpisode {
  season: number
  episode: number
  airDate: string | null
  daysUntil: number | null
  name: string | null
}

export const episodeKey = (season: number, episode: number) =>
  `${season}-${episode}`

/**
 * `showEpisodes` is the show's cached episodes in season/episode order, or
 * undefined when none are cached yet; `fallbackTotal` (the provider's episode
 * count) stands in for them then. `watched` holds episodeKey()s.
 */
export function showProgress(
  showEpisodes: CachedEpisode[] | undefined,
  watched: Set<string>,
  fallbackTotal: number | null | undefined,
  now: Date = new Date()
): {
  watchedEpisodes: number
  totalEpisodes: number
  progress: number
  nextEpisode: NextEpisode | null
} {
  const nowIso = now.toISOString()
  const regular = showEpisodes?.filter((ep) => ep.seasonNumber !== 0)

  let watchedEpisodes: number
  let totalEpisodes: number
  if (regular) {
    const airedKeys = new Set(
      regular
        .filter((ep) => ep.airDate && ep.airDate <= nowIso)
        .map((ep) => episodeKey(ep.seasonNumber, ep.episodeNumber))
    )
    watchedEpisodes = Array.from(watched).filter((key) =>
      airedKeys.has(key)
    ).length
    totalEpisodes = airedKeys.size || 1
  } else {
    // No cached episodes yet: fall back to the provider's count rather than
    // regress to "0/1".
    watchedEpisodes = Array.from(watched).filter(
      (key) => !key.startsWith("0-")
    ).length
    totalEpisodes = fallbackTotal || 1
  }

  const next = regular?.find(
    (ep) => !watched.has(episodeKey(ep.seasonNumber, ep.episodeNumber))
  )
  const nextEpisode = next
    ? {
        season: next.seasonNumber,
        episode: next.episodeNumber,
        airDate: next.airDate,
        daysUntil: next.airDate
          ? Math.ceil(
              (new Date(next.airDate).getTime() - now.getTime()) / 86400000
            )
          : null,
        name: next.name,
      }
    : null

  return {
    watchedEpisodes,
    totalEpisodes,
    progress: (watchedEpisodes / totalEpisodes) * 100,
    nextEpisode,
  }
}
