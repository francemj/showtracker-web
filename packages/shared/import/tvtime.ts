import { parseCsv } from "./csv"
import {
  ShowCollector,
  positiveInt,
  type ImportFile,
  type ImportedShow,
} from "./history"

/**
 * TV Time's GDPR export: a password-protected ZIP of CSV dumps, one per
 * internal table. Files are recognised by their columns, since the names have
 * changed between export versions.
 *
 * - tracking-prod-records-v2.csv (current): one table of mixed records told
 *   apart by `key`. `user-series-…` rows are followed shows with their flags,
 *   `watch-episode-…` and `rewatch-episode-…` rows are watches. `s_id` is the
 *   TVDB series id.
 * - seen_episode*.csv (older): watches keyed by show name only.
 * - user_tv_show_data.csv, followed_tv_show.csv, user_show_special_status.csv
 *   (older): show ids, archived flags and "for later". `tv_show_id` is TV
 *   Time's show id, which is TVDB's.
 *
 * Timestamps are "YYYY-MM-DD HH:MM:SS" with no zone, taken as UTC.
 */

type Row = Record<string, string>

const has = (row: Row, ...columns: string[]) =>
  columns.every((column) => column in row)

const truthy = (value: string | undefined) =>
  value === "true" || value === "1" || value === "True"

function timestamp(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (!value) continue
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(value)) {
      const iso = value.replace(" ", "T")
      return /Z|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso.slice(0, 19)}Z`
    }
  }
  return ""
}

const nameKey = (name: string) => name.trim().toLowerCase()

export function parseTvTime(files: ImportFile[]): ImportedShow[] {
  const tables = files
    .filter((file) => /\.csv$/i.test(file.name))
    .map((file) => parseCsv(file.text))
    .filter((rows) => rows.length > 0)
  const where = (...columns: string[]) =>
    tables.filter((rows) => has(rows[0], ...columns)).flat()

  const tracking = where("key", "s_id")
  const seen = where("episode_season_number", "episode_number", "tv_show_name")
  const showData = where("tv_show_id", "tv_show_name")
  const followed = where("tv_show_id", "archived")
  const special = where("tv_show_id", "status")

  // Older files name shows without ids; any file that pairs the two lets
  // those rows join the show they belong to.
  const idByName = new Map<string, number>()
  const nameById = new Map<number, string>()
  const learn = (id: number | null, name: string | undefined) => {
    if (!id || !name) return
    if (!idByName.has(nameKey(name))) idByName.set(nameKey(name), id)
    if (!nameById.has(id)) nameById.set(id, name)
  }
  for (const row of tracking) learn(positiveInt(row.s_id), row.series_name)
  for (const row of showData)
    learn(positiveInt(row.tv_show_id), row.tv_show_name)

  const collector = new ShowCollector()
  const showById = (id: number, name?: string) =>
    collector.show(`tvdb:${id}`, {
      name: name || nameById.get(id) || "",
      year: null,
      tvdbId: id,
      imdbId: null,
    })
  const showByName = (name: string) => {
    const id = idByName.get(nameKey(name))
    if (id) return showById(id, name)
    return collector.show(`name:${nameKey(name)}`, {
      name,
      year: null,
      tvdbId: null,
      imdbId: null,
    })
  }

  for (const row of tracking) {
    const id = positiveInt(row.s_id)
    if (!id) continue
    if (row.key.startsWith("user-series-")) {
      const show = showById(id, row.series_name)
      if (truthy(row.is_archived)) collector.list(show, "stopped")
      else if (truthy(row.is_for_later) || truthy(row.is_followed)) {
        collector.list(show, "want_to_watch")
      }
    } else if (/^(re)?watch-episode-/.test(row.key)) {
      collector.watched(showById(id, row.series_name), {
        season: Number(row.season_number || row.s_no),
        episode: Number(row.episode_number || row.ep_no),
        title: null,
        watchedAt: timestamp(row.created_at, row.updated_at),
      })
    }
  }

  for (const row of seen) {
    if (!row.tv_show_name) continue
    collector.watched(showByName(row.tv_show_name), {
      season: Number(row.episode_season_number),
      episode: Number(row.episode_number),
      title: null,
      watchedAt: timestamp(row.created_at, row.updated_at),
    })
  }

  for (const row of showData) {
    const id = positiveInt(row.tv_show_id)
    if (id && truthy(row.is_followed)) {
      collector.list(showById(id, row.tv_show_name), "want_to_watch")
    }
  }
  for (const row of followed) {
    const id = positiveInt(row.tv_show_id)
    if (!id) continue
    collector.list(
      showById(id),
      truthy(row.archived) ? "stopped" : "want_to_watch"
    )
  }
  for (const row of special) {
    const id = positiveInt(row.tv_show_id)
    if (id && row.status === "for_later") {
      collector.list(showById(id, row.tv_show_name), "want_to_watch")
    }
  }

  return collector.result().filter((show) => show.name || show.tvdbId)
}
