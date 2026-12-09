import { parseAirDate } from "./episode-utils"

/** An episode airing soon in a show the user follows, as the API sends it. */
export type UpcomingEpisode = {
  showId: string
  showName: string
  posterPath: string | null
  season: number
  episode: number
  name: string | null
  airDate: string
  /** Whether the user wants reminders for this show. */
  reminders: boolean
}

/**
 * One show's episodes on one air date: the unit a reminder is built from, and
 * a row in "this week". A season dropped all at once is one of these.
 */
export type ShowDay = {
  showId: string
  showName: string
  posterPath: string | null
  airDate: string
  reminders: boolean
  /** In season and episode order. */
  episodes: UpcomingEpisode[]
}

export type EpisodeReminder = {
  /**
   * One per show per day, and stable across refreshes, so scheduling it again
   * replaces the pending reminder instead of adding a second.
   */
  id: string
  showId: string
  title: string
  body: string
  fireAt: Date
}

/** How far ahead the app keeps reminders. The server pads this by a day. */
export const REMINDER_WINDOW_DAYS = 14

/**
 * Local hour a reminder goes off on its air date. Air dates carry no time, so
 * this is a morning heads-up rather than a release alarm: streaming drops are
 * out by then, and evening broadcasts are still to come.
 */
export const REMINDER_HOUR = 9

/**
 * iOS keeps at most 64 pending local notifications per app and silently
 * drops the rest, so the soonest are kept and the tail waits for a refresh.
 */
export const MAX_REMINDERS = 60

export const REMINDER_ID_PREFIX = "episode:"

const DAY_MS = 24 * 60 * 60 * 1000

// Episodes nobody has named yet come through as "TBA" or "Episode 3"; quoting
// that back says nothing the S/E numbers don't.
const PLACEHOLDER_NAME = /^(Episode \d+|TBA|TBD)$/i

function groupByShowAndDay(upcoming: UpcomingEpisode[]): ShowDay[] {
  const groups = new Map<string, ShowDay>()
  for (const episode of upcoming) {
    const key = `${episode.showId}:${episode.airDate}`
    const group = groups.get(key) ?? {
      showId: episode.showId,
      showName: episode.showName,
      posterPath: episode.posterPath,
      airDate: episode.airDate,
      reminders: episode.reminders,
      episodes: [],
    }
    group.episodes.push(episode)
    groups.set(key, group)
  }
  const days = Array.from(groups.values())
  for (const day of days) {
    day.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
  }
  return days
}

/** The episode's own title, unless all it has is a placeholder. */
function titleOf(episode: UpcomingEpisode): string | null {
  return episode.name && !PLACEHOLDER_NAME.test(episode.name)
    ? episode.name
    : null
}

/** "S1 E3", "S1 E1–E3", or null when the episodes aren't one run. */
function rangeOf(episodes: UpcomingEpisode[]): string | null {
  const first = episodes[0]
  const last = episodes[episodes.length - 1]
  if (episodes.length === 1) return `S${first.season} E${first.episode}`
  const consecutive =
    first.season === last.season &&
    last.episode - first.episode === episodes.length - 1
  return consecutive
    ? `S${first.season} E${first.episode}–E${last.episode}`
    : null
}

/** A row's subtitle in "this week": what airs, without restating the day. */
export function describeShowDay(day: ShowDay): string {
  const { episodes } = day
  const range = rangeOf(episodes)
  if (episodes.length === 1) {
    const title = titleOf(episodes[0])
    return title ? `${range} · ${title}` : range!
  }
  return range
    ? `${range} · ${episodes.length} episodes`
    : `${episodes.length} episodes`
}

function reminderBody(day: ShowDay): string {
  const { episodes } = day
  const range = rangeOf(episodes)
  if (episodes.length === 1) {
    const title = titleOf(episodes[0])
    return `New episode today: ${range}${title ? ` "${title}"` : ""}`
  }
  return range
    ? `${episodes.length} new episodes today: ${range}`
    : `${episodes.length} new episodes today`
}

/**
 * Turns upcoming episodes into the reminders that should be pending right now.
 * Only reminders still ahead of `now` are returned, so planning again after one
 * has fired never brings it back. Shows the user has muted get none.
 */
export function planReminders(
  upcoming: UpcomingEpisode[],
  now: Date
): EpisodeReminder[] {
  const horizon = now.getTime() + REMINDER_WINDOW_DAYS * DAY_MS

  const reminders: EpisodeReminder[] = []
  for (const day of groupByShowAndDay(upcoming)) {
    if (!day.reminders) continue
    const date = parseAirDate(day.airDate)
    if (!date) continue
    const fireAt = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      REMINDER_HOUR
    )
    if (fireAt.getTime() <= now.getTime() || fireAt.getTime() > horizon) {
      continue
    }
    reminders.push({
      id: `${REMINDER_ID_PREFIX}${day.showId}:${day.airDate}`,
      showId: day.showId,
      title: day.showName,
      body: reminderBody(day),
      fireAt,
    })
  }

  return reminders
    .sort(
      (a, b) =>
        a.fireAt.getTime() - b.fireAt.getTime() ||
        a.title.localeCompare(b.title)
    )
    .slice(0, MAX_REMINDERS)
}

export type AiringDay = {
  airDate: string
  /** "Today" or "Tomorrow"; null for later days, which clients name. */
  relativeLabel: "Today" | "Tomorrow" | null
  shows: ShowDay[]
}

/** YYYY-MM-DD for the local calendar day `offset` days after `now`. */
function localDate(now: Date, offset: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * What airs from today through six days out, in local time, grouped by day and
 * then by show. Muted shows are included: silencing reminders for a show
 * doesn't mean you stop wanting to know when it's on. Days with nothing on
 * are left out.
 */
export function airingThisWeek(
  upcoming: UpcomingEpisode[],
  now: Date
): AiringDay[] {
  const week = Array.from({ length: 7 }, (_, i) => localDate(now, i))
  const byDay = new Map<string, ShowDay[]>()
  for (const day of groupByShowAndDay(upcoming)) {
    const date = parseAirDate(day.airDate)
    if (!date) continue
    const key = localDate(date, 0)
    if (!week.includes(key)) continue
    byDay.set(key, [...(byDay.get(key) ?? []), day])
  }

  return week
    .filter((date) => byDay.has(date))
    .map((date) => ({
      airDate: date,
      relativeLabel:
        date === week[0] ? "Today" : date === week[1] ? "Tomorrow" : null,
      shows: byDay
        .get(date)!
        .sort((a, b) => a.showName.localeCompare(b.showName)),
    }))
}
