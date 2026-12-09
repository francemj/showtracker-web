import {
  ShowCollector,
  imdbIdOf,
  positiveInt,
  type ImportFile,
  type ImportedShow,
} from "./history"

/**
 * Trakt's data export (trakt.tv/settings/data, "Export now") is a ZIP of JSON
 * files whose entries have the same shapes as the API's /sync responses.
 * Trakt doesn't document the file names, so entries are recognised by shape
 * rather than by which file they came from. Two shapes are ambiguous on their
 * own, a watchlist entry and a custom list entry both carrying `listed_at`, so
 * for those the file name (or the object key above them) has to say which.
 *
 * TMDB ids ride along in `ids` and are dropped: TMDB is not a catalogue we
 * use any more.
 */

interface TraktIds {
  trakt?: number
  slug?: string
  tvdb?: number | null
  imdb?: string | null
}

interface TraktShow {
  title?: string
  year?: number | null
  ids?: TraktIds
}

interface TraktEntry {
  type?: string
  watched_at?: string
  listed_at?: string
  hidden_at?: string
  show?: TraktShow
  episode?: { season?: number; number?: number; title?: string | null }
  seasons?: {
    number?: number
    episodes?: { number?: number; last_watched_at?: string | null }[]
  }[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function parseTrakt(files: ImportFile[]): ImportedShow[] {
  const collector = new ShowCollector()

  const showOf = (show: TraktShow) => {
    const ids = show.ids ?? {}
    const ref = ids.trakt
      ? `trakt:${ids.trakt}`
      : `title:${(show.title ?? "").toLowerCase()}:${show.year ?? ""}`
    return collector.show(ref, {
      name: show.title ?? "",
      year: positiveInt(show.year),
      tvdbId: positiveInt(ids.tvdb),
      imdbId: imdbIdOf(ids.imdb),
    })
  }

  const entry = (item: TraktEntry, context: string) => {
    if (!isObject(item.show) || !item.show.title) return

    if (item.watched_at && isObject(item.episode)) {
      collector.watched(showOf(item.show), {
        season: item.episode.season ?? -1,
        episode: item.episode.number ?? -1,
        title: item.episode.title ?? null,
        watchedAt: item.watched_at,
      })
      return
    }

    // Watched progress. A collection entry has the same seasons shape but
    // `collected_at` rather than `last_watched_at`, so it adds nothing.
    if (Array.isArray(item.seasons)) {
      const show = showOf(item.show)
      for (const season of item.seasons) {
        for (const ep of season.episodes ?? []) {
          if (!ep.last_watched_at) continue
          collector.watched(show, {
            season: season.number ?? -1,
            episode: ep.number ?? -1,
            title: null,
            watchedAt: ep.last_watched_at,
          })
        }
      }
      return
    }

    if (item.type === "show" && item.listed_at && /watchlist/i.test(context)) {
      collector.list(showOf(item.show), "want_to_watch")
    } else if (item.hidden_at && /dropped/i.test(context)) {
      collector.list(showOf(item.show), "stopped")
    }
  }

  const walk = (value: unknown, context: string) => {
    if (Array.isArray(value)) {
      for (const item of value) if (isObject(item)) entry(item, context)
    } else if (isObject(value)) {
      for (const [key, child] of Object.entries(value)) {
        walk(child, `${context}/${key}`)
      }
    }
  }

  for (const file of files) {
    if (!/\.json$/i.test(file.name)) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(file.text)
    } catch {
      throw new Error(`${file.name} isn't valid JSON`)
    }
    walk(parsed, file.name)
  }
  return collector.result()
}
