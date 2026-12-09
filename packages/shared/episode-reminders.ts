import { parseAirDate } from "./episode-utils"

/** An episode airing soon in a show the user follows, as the API sends it. */
export type UpcomingEpisode = {
  showId: string
  showName: string
  season: number
  episode: number
  name: string | null
  airDate: string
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

// TMDB names episodes it knows nothing about yet "Episode 3"; quoting that back
// says nothing the S/E numbers don't.
const PLACEHOLDER_NAME = /^Episode \d+$/i

/**
 * Turns upcoming episodes into the reminders that should be pending right now.
 * Only reminders still ahead of `now` are returned, so planning again after one
 * has fired never brings it back.
 */
export function planReminders(
  upcoming: UpcomingEpisode[],
  now: Date
): EpisodeReminder[] {
  const horizon = now.getTime() + REMINDER_WINDOW_DAYS * 24 * 60 * 60 * 1000

  const byShowAndDay = new Map<string, UpcomingEpisode[]>()
  for (const episode of upcoming) {
    const key = `${episode.showId}:${episode.airDate}`
    byShowAndDay.set(key, [...(byShowAndDay.get(key) ?? []), episode])
  }

  const reminders: EpisodeReminder[] = []
  byShowAndDay.forEach((episodes, key) => {
    const day = parseAirDate(episodes[0].airDate)
    if (!day) return
    const fireAt = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate(),
      REMINDER_HOUR
    )
    if (fireAt.getTime() <= now.getTime() || fireAt.getTime() > horizon) return

    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
    reminders.push({
      id: `${REMINDER_ID_PREFIX}${key}`,
      showId: episodes[0].showId,
      title: episodes[0].showName,
      body: describe(episodes),
      fireAt,
    })
  })

  return reminders
    .sort(
      (a, b) =>
        a.fireAt.getTime() - b.fireAt.getTime() ||
        a.title.localeCompare(b.title)
    )
    .slice(0, MAX_REMINDERS)
}

function describe(episodes: UpcomingEpisode[]): string {
  if (episodes.length === 1) {
    const [episode] = episodes
    const name =
      episode.name && !PLACEHOLDER_NAME.test(episode.name)
        ? ` "${episode.name}"`
        : ""
    return `New episode today: S${episode.season} E${episode.episode}${name}`
  }

  const first = episodes[0]
  const last = episodes[episodes.length - 1]
  const consecutive =
    first.season === last.season &&
    last.episode - first.episode === episodes.length - 1
  return consecutive
    ? `${episodes.length} new episodes today: S${first.season} E${first.episode}–E${last.episode}`
    : `${episodes.length} new episodes today`
}
