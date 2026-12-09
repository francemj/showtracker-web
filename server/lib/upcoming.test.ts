import "../env-config"

import { after, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import { and, eq, inArray } from "drizzle-orm"

import { db } from "./db"
import { episodes, shows, userShows, users } from "../../packages/shared/schema"
import { upcomingEpisodes } from "./upcoming"

/**
 * Which episodes reach the phone's reminder planner. Needs a Postgres with
 * database-schema.sql applied, like the auth suite.
 */

const run = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
let userId: string
let otherUserId: string
const showIds: Record<string, string> = {}

async function addShow(key: string, providerId: number) {
  const [row] = await db
    .insert(shows)
    .values({
      provider: "tmdb",
      providerId,
      name: key,
      posterPath: `/${key}.jpg`,
    })
    .returning({ id: shows.id })
  showIds[key] = row.id
}

before(async () => {
  ;[{ id: userId }, { id: otherUserId }] = await db
    .insert(users)
    .values([
      { email: `upcoming-${run}@example.invalid`, name: "Upcoming" },
      { email: `upcoming-other-${run}@example.invalid`, name: "Other" },
    ])
    .returning({ id: users.id })

  const base = 800_000_000 + Math.floor(Math.random() * 1e6) * 10
  const statuses = {
    watching: "watching",
    caughtUp: "caught_up",
    wantToWatch: "want_to_watch",
    completed: "completed",
    stopped: "stopped",
  } as const
  let i = 0
  for (const [key, status] of Object.entries(statuses)) {
    await addShow(key, base + i++)
    await db.insert(userShows).values({ userId, showId: showIds[key], status })
  }
  await addShow("notFollowed", base + i++)

  const ep = (
    key: string,
    season: number,
    episode: number,
    airDate: string
  ) => ({
    showId: showIds[key],
    seasonNumber: season,
    episodeNumber: episode,
    name: `${key} ${season}x${episode}`,
    airDate,
  })
  await db.insert(episodes).values([
    ep("watching", 1, 2, "2026-12-10"),
    ep("watching", 1, 1, "2026-12-03"), // before the window
    ep("watching", 1, 9, "2027-02-01"), // after the window
    ep("watching", 0, 1, "2026-12-11"), // a special
    ep("caughtUp", 3, 1, "2026-12-15"),
    ep("caughtUp", 3, 2, "2026-12-15"),
    ep("wantToWatch", 1, 1, "2026-12-12"),
    ep("completed", 2, 1, "2026-12-12"),
    ep("stopped", 2, 1, "2026-12-12"),
    ep("notFollowed", 1, 1, "2026-12-12"),
  ])
  await db.insert(userShows).values({
    userId: otherUserId,
    showId: showIds.notFollowed,
    status: "watching",
  })
})

after(async () => {
  await db.delete(shows).where(inArray(shows.id, Object.values(showIds)))
  await db.delete(users).where(inArray(users.id, [userId, otherUserId]))
})

describe("upcomingEpisodes", () => {
  it("returns episodes in the window for watching and caught-up shows only", async () => {
    const found = await upcomingEpisodes(userId, "2026-12-07", "2026-12-23")

    assert.deepEqual(
      found.map((e) => `${e.showName} ${e.season}x${e.episode} ${e.airDate}`),
      [
        "watching 1x2 2026-12-10",
        "caughtUp 3x1 2026-12-15",
        "caughtUp 3x2 2026-12-15",
      ]
    )
  })

  it("carries the show's own id and name for the reminder", async () => {
    const [first] = await upcomingEpisodes(userId, "2026-12-10", "2026-12-10")
    assert.equal(first.showId, showIds.watching)
    assert.equal(first.showName, "watching")
    assert.equal(first.name, "watching 1x2")
  })

  it("includes both ends of the window", async () => {
    const found = await upcomingEpisodes(userId, "2026-12-10", "2026-12-15")
    assert.equal(found.length, 3)
  })

  it("never returns another user's shows", async () => {
    const found = await upcomingEpisodes(
      otherUserId,
      "2026-12-07",
      "2026-12-23"
    )
    assert.deepEqual(
      found.map((e) => e.showName),
      ["notFollowed"]
    )
  })

  it("carries each show's poster and reminders setting", async () => {
    await db
      .update(userShows)
      .set({ reminders: false })
      .where(
        and(
          eq(userShows.userId, userId),
          eq(userShows.showId, showIds.caughtUp)
        )
      )
    const found = await upcomingEpisodes(userId, "2026-12-07", "2026-12-23")

    assert.deepEqual(
      found.map((e) => [e.showName, e.posterPath, e.reminders]),
      [
        ["watching", "/watching.jpg", true],
        ["caughtUp", "/caughtUp.jpg", false],
        ["caughtUp", "/caughtUp.jpg", false],
      ]
    )
  })
})
