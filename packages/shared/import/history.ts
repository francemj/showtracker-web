/**
 * The common shape both sources are parsed into. Parsing happens in the
 * browser, so the export itself never leaves the user's device: only this
 * extract is sent to the server, a show and its episode numbers at a time.
 */

export type ImportSource = "trakt" | "tvtime"

export interface ImportedEpisode {
  season: number
  episode: number
  /** The source's title for the episode, used when the numbers disagree. */
  title: string | null
  /** ISO 8601. The latest play when the source records several. */
  watchedAt: string
}

/** What the source says about the show beyond its episodes. */
export type ImportedListing = "want_to_watch" | "stopped" | null

export interface ImportedShow {
  /** Unique within one parse; how the preview and server results line up. */
  ref: string
  name: string
  year: number | null
  tvdbId: number | null
  imdbId: string | null
  listing: ImportedListing
  episodes: ImportedEpisode[]
}

export interface ImportFile {
  name: string
  text: string
}

/**
 * Builds the show list, merging everything said about one show across files:
 * a show can appear in a history file, a progress file and a watchlist, under
 * the same id. Episodes keep their latest watch.
 */
export class ShowCollector {
  private shows = new Map<string, ImportedShow>()
  private episodes = new Map<string, Map<string, ImportedEpisode>>()

  show(
    ref: string,
    details: Omit<ImportedShow, "ref" | "episodes" | "listing">
  ): ImportedShow {
    let show = this.shows.get(ref)
    if (!show) {
      show = { ref, ...details, listing: null, episodes: [] }
      this.shows.set(ref, show)
      this.episodes.set(ref, new Map())
    }
    show.tvdbId ??= details.tvdbId
    show.imdbId ??= details.imdbId
    show.year ??= details.year
    if (!show.name) show.name = details.name
    return show
  }

  /** Stopped outranks want-to-watch: a show can be on a list and dropped. */
  list(show: ImportedShow, listing: Exclude<ImportedListing, null>) {
    if (show.listing !== "stopped") show.listing = listing
  }

  watched(show: ImportedShow, episode: ImportedEpisode) {
    if (
      !Number.isInteger(episode.season) ||
      !Number.isInteger(episode.episode) ||
      episode.season < 0 ||
      episode.episode < 0 ||
      Number.isNaN(Date.parse(episode.watchedAt))
    ) {
      return
    }
    const byKey = this.episodes.get(show.ref)!
    const key = `${episode.season}:${episode.episode}`
    const seen = byKey.get(key)
    if (!seen) {
      byKey.set(key, { ...episode })
      return
    }
    if (Date.parse(episode.watchedAt) > Date.parse(seen.watchedAt)) {
      seen.watchedAt = episode.watchedAt
    }
    seen.title ??= episode.title
  }

  result(): ImportedShow[] {
    return Array.from(this.shows.values())
      .map((show) => ({
        ...show,
        episodes: Array.from(this.episodes.get(show.ref)!.values()).sort(
          (a, b) => a.season - b.season || a.episode - b.episode
        ),
      }))
      .filter((show) => show.episodes.length > 0 || show.listing)
      .sort((a, b) => a.name.localeCompare(b.name))
  }
}

export const positiveInt = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value) : value
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null
}

export const imdbIdOf = (value: unknown): string | null =>
  typeof value === "string" && /^tt\d+$/.test(value) ? value : null
