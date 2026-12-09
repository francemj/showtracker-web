/**
 * Matching another catalogue's episode numbers to TVDB's. Written for the move
 * off TMDB and reused by history import (Trakt, TV Time). Pure, so the rules
 * can be tested without either catalogue.
 *
 * Watch progress is stored as (season, episode). Catalogues mostly agree on
 * those numbers, but not always: a split season, a double episode, a
 * renumbered pilot. Air dates are the one thing each records independently,
 * so a number is only trusted when the dates (or failing that, the titles)
 * agree. Where the source knows neither, as with an import that carries only
 * numbers, the numbers are taken as they are.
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
  /**
   * Further TVDB episodes the same watch covers: TVDB splits two-part
   * episodes that other catalogues list as one double-length entry.
   */
  also?: { season: number; episode: number }[]
}

export const keyOf = (season: number, episode: number) => `${season}:${episode}`

const DAY_MS = 24 * 60 * 60 * 1000

/** Dates within a day: catalogues disagree on time zones for late broadcasts. */
function closeDates(a: string, b: string): boolean {
  return Math.abs(Date.parse(a) - Date.parse(b)) <= DAY_MS
}

const PLACEHOLDER = /^(episode \d+|tba|tbd)$/
// Everything but letters and digits, in any script: "Giveth..." and
// "Giveth…" are the same title.
const NOT_WORD = new RegExp("[^\\p{L}\\p{N}]+", "gu")

function title(name: string | null): string | null {
  const normalized = name
    ?.normalize("NFKC")
    .toLowerCase()
    .replace(NOT_WORD, " ")
    .trim()
  return normalized && !PLACEHOLDER.test(normalized) ? normalized : null
}

function sameTitle(a: Episode, b: Episode): boolean {
  const ta = title(a.name)
  return ta !== null && ta === title(b.name)
}

/**
 * Same numbers count as the same episode unless something contradicts it.
 * Either agreeing is enough: streaming drops get one date in one catalogue and
 * weekly dates in the other, while titles drift in punctuation and spelling.
 */
function confirms(stored: Episode, target: Episode): boolean {
  if (sameTitle(stored, target)) return true
  if (stored.airDate && target.airDate) {
    return closeDates(stored.airDate, target.airDate)
  }
  return !(title(stored.name) && title(target.name))
}

function byNumber(a: Episode, b: Episode) {
  return a.season - b.season || a.episode - b.episode
}

/**
 * Finds the TVDB episode for each (season, episode) the user has progress on.
 * Keys missing from the result could not be placed with confidence.
 *
 * @param watched the source-numbered episodes with progress
 * @param stored  what the source says about each of its episodes
 * @param targets TVDB's episodes for the show
 */
export function matchEpisodes(
  watched: { season: number; episode: number; watched?: boolean }[],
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

  coverSplits(watched, stored, targets, matches)
  return matches
}

/**
 * Where every episode we had on a day was watched, every regular TVDB episode
 * on that day was too: TVDB lists the halves of a double-length episode
 * separately. The extra halves hang off the day's last watched episode.
 */
function coverSplits(
  watched: { season: number; episode: number; watched?: boolean }[],
  stored: Episode[],
  targets: Episode[],
  matches: Map<string, Match>
) {
  const seen = new Set(
    watched
      .filter((w) => w.watched !== false)
      .map((w) => keyOf(w.season, w.episode))
  )
  const targeted = new Set<string>()
  matches.forEach((m) => targeted.add(keyOf(m.season, m.episode)))

  const days = new Map<string, Episode[]>()
  for (const e of stored) {
    if (e.season > 0 && e.airDate) {
      days.set(e.airDate, [...(days.get(e.airDate) ?? []), e])
    }
  }
  days.forEach((ours, day) => {
    if (!ours.every((e) => seen.has(keyOf(e.season, e.episode)))) return
    const last = ours.sort(byNumber)[ours.length - 1]
    const match = matches.get(keyOf(last.season, last.episode))
    if (!match) return
    const rest = targets
      .filter(
        (t) =>
          t.season > 0 &&
          t.airDate === day &&
          !targeted.has(keyOf(t.season, t.episode))
      )
      .sort(byNumber)
    if (!rest.length) return
    match.also = [...(match.also ?? []), ...rest.map(pick)]
    rest.forEach((t) => targeted.add(keyOf(t.season, t.episode)))
  })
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
  // One of ours, several of theirs: a double episode TVDB splits in two. It
  // starts with the first part; coverSplits adds the others.
  if (ours.length === 1) return { ...pick(theirs[0]), how: "air-date-order" }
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
  const placed = rows.flatMap((row) => {
    const match = matches.get(keyOf(row.season, row.episode))
    if (!match) return [row]
    return [match, ...(match.also ?? [])].map((target) => ({
      ...row,
      season: target.season,
      episode: target.episode,
    }))
  })
  for (const next of placed) {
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
