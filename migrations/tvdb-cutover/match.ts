/**
 * Matching TMDB-numbered episodes to TVDB's numbering. Pure, so the rules can
 * be tested without either catalogue.
 *
 * Watch progress is stored as (season, episode). The two catalogues mostly
 * agree on those numbers, but not always: a split season, a double episode, a
 * renumbered pilot. Air dates are the one thing both record independently, so
 * a number is only trusted when the dates (or failing that, the titles) agree.
 */

export interface Episode {
  season: number
  episode: number
  name: string | null
  airDate: string | null
}

export type How =
  /** Same numbers, and the air date or title confirms it. */
  | "same"
  /** Same numbers, with nothing stored to confirm them against. */
  | "unverified"
  /** Moved to the TVDB episode that aired that day. */
  | "air-date"
  /** Several aired that day; matched by position within the day. */
  | "air-date-order"
  /** Moved to the TVDB episode with the same title. */
  | "title"

export interface Match {
  season: number
  episode: number
  how: How
}

export const keyOf = (season: number, episode: number) => `${season}:${episode}`

const DAY_MS = 24 * 60 * 60 * 1000

/** Dates within a day: catalogues disagree on time zones for late broadcasts. */
function closeDates(a: string, b: string): boolean {
  return Math.abs(Date.parse(a) - Date.parse(b)) <= DAY_MS
}

const PLACEHOLDER = /^(episode \d+|tba|tbd)$/

function title(name: string | null): string | null {
  const normalized = name
    ?.toLowerCase()
    .replace(/[^a-z0-9\u00c0-\uffff]+/g, " ")
    .trim()
  return normalized && !PLACEHOLDER.test(normalized) ? normalized : null
}

function sameTitle(a: Episode, b: Episode): boolean {
  const ta = title(a.name)
  return ta !== null && ta === title(b.name)
}

function confirms(stored: Episode, target: Episode): boolean {
  if (stored.airDate && target.airDate) {
    return closeDates(stored.airDate, target.airDate)
  }
  if (title(stored.name) && title(target.name)) return sameTitle(stored, target)
  return true
}

function byNumber(a: Episode, b: Episode) {
  return a.season - b.season || a.episode - b.episode
}

/**
 * Finds the TVDB episode for each (season, episode) the user has progress on.
 * Keys missing from the result could not be placed with confidence.
 *
 * @param watched the TMDB-numbered episodes with progress
 * @param stored  what we stored about every TMDB episode of the show
 * @param targets TVDB's episodes for the show
 */
export function matchEpisodes(
  watched: { season: number; episode: number }[],
  stored: Episode[],
  targets: Episode[]
): Map<string, Match> {
  const storedByKey = new Map(
    stored.map((e) => [keyOf(e.season, e.episode), e])
  )
  const targetByKey = new Map(
    targets.map((e) => [keyOf(e.season, e.episode), e])
  )
  const matches = new Map<string, Match>()

  for (const { season, episode } of watched) {
    const key = keyOf(season, episode)
    if (matches.has(key)) continue
    const mine = storedByKey.get(key)
    const sameNumbers = targetByKey.get(key)

    if (sameNumbers && (!mine || confirms(mine, sameNumbers))) {
      matches.set(key, { season, episode, how: mine ? "same" : "unverified" })
      continue
    }
    if (!mine) continue

    const found = byAirDate(mine, stored, targets) ?? byTitle(mine, targets)
    if (found) matches.set(key, found)
  }

  return matches
}

function byAirDate(
  mine: Episode,
  stored: Episode[],
  targets: Episode[]
): Match | null {
  if (!mine.airDate) return null
  const exact = targets.filter((t) => t.airDate === mine.airDate)
  const sameDay = exact.length
    ? exact
    : targets.filter((t) => t.airDate && closeDates(t.airDate, mine.airDate!))

  if (sameDay.length === 1) return { ...pick(sameDay[0]), how: "air-date" }
  if (sameDay.length === 0) return null

  const titled = sameDay.filter((t) => sameTitle(mine, t))
  if (titled.length === 1) return { ...pick(titled[0]), how: "air-date" }

  // A season dropped in one day: if both catalogues list the same number of
  // episodes that day, the nth of ours is the nth of theirs.
  const ours = stored.filter((s) => s.airDate === mine.airDate).sort(byNumber)
  const theirs = [...sameDay].sort(byNumber)
  if (ours.length === theirs.length) {
    const position = ours.findIndex(
      (s) => s.season === mine.season && s.episode === mine.episode
    )
    return { ...pick(theirs[position]), how: "air-date-order" }
  }
  return null
}

function byTitle(mine: Episode, targets: Episode[]): Match | null {
  const titled = targets.filter((t) => sameTitle(mine, t))
  return titled.length === 1 ? { ...pick(titled[0]), how: "title" } : null
}

function pick(e: Episode) {
  return { season: e.season, episode: e.episode }
}

export interface ProgressRow {
  userId: string
  season: number
  episode: number
  watched: boolean
  watchedAt: Date | null
}

/**
 * Renumbers progress rows. Rows that couldn't be matched keep their numbers
 * (the report lists them). Two rows landing on one episode, as when a double
 * episode is one entry in TVDB, merge: watched if either was, at the later time.
 */
export function renumber(
  rows: ProgressRow[],
  matches: Map<string, Match>
): ProgressRow[] {
  const merged = new Map<string, ProgressRow>()
  for (const row of rows) {
    const match = matches.get(keyOf(row.season, row.episode))
    const next = match
      ? { ...row, season: match.season, episode: match.episode }
      : row
    const key = `${next.userId}:${keyOf(next.season, next.episode)}`
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, next)
      continue
    }
    const times = [existing.watchedAt, next.watchedAt].filter(
      (t): t is Date => t !== null
    )
    merged.set(key, {
      ...existing,
      watched: existing.watched || next.watched,
      watchedAt: times.length
        ? new Date(Math.max(...times.map((t) => t.getTime())))
        : null,
    })
  }
  return Array.from(merged.values())
}
