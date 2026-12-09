import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  formatAirDate,
  isEpisodeAired,
  parseAirDate,
  specialPlacement,
} from "./episode-utils"

// The bug this module exists to prevent only appears west of UTC, so a run in
// the runner's default zone would pass without testing anything. Node rereads
// TZ on assignment, and the test runner gives each file its own process, so
// this pins the zone here without affecting any other test file.
process.env.TZ = "America/Los_Angeles"

describe("parseAirDate", () => {
  it("parses a date-only string to local midnight, not UTC midnight", () => {
    const parsed = parseAirDate("2026-08-25")!

    assert.equal(parsed.getFullYear(), 2026)
    assert.equal(parsed.getMonth(), 7) // August, zero-indexed
    assert.equal(parsed.getDate(), 25)
    assert.equal(parsed.getHours(), 0)
  })

  it("keeps the calendar date that new Date() would shift a day earlier", () => {
    // The regression this guards: `new Date("2026-08-25")` is UTC midnight,
    // which is 5pm on the 24th in Los Angeles.
    assert.equal(new Date("2026-08-25").getDate(), 24)
    assert.equal(parseAirDate("2026-08-25")!.getDate(), 25)
  })

  it("ignores a time component on an otherwise ISO date", () => {
    assert.equal(parseAirDate("2026-08-25T18:30:00Z")!.getDate(), 25)
  })

  it("falls back to Date parsing for non-ISO input", () => {
    assert.equal(parseAirDate("August 25, 2026")!.getDate(), 25)
  })

  it("returns null for empty, null, undefined and unparseable input", () => {
    assert.equal(parseAirDate(null), null)
    assert.equal(parseAirDate(undefined), null)
    assert.equal(parseAirDate(""), null)
    assert.equal(parseAirDate("not a date"), null)
  })
})

describe("isEpisodeAired", () => {
  const now = new Date(2026, 8, 3, 12, 0, 0) // 3 Sep 2026, local noon

  it("treats an episode airing earlier today as aired", () => {
    assert.equal(isEpisodeAired("2026-09-03", now), true)
  })

  it("treats a past air date as aired", () => {
    assert.equal(isEpisodeAired("2026-08-25", now), true)
  })

  it("treats a future air date as not aired", () => {
    assert.equal(isEpisodeAired("2026-09-04", now), false)
  })

  it("treats a missing air date as not aired", () => {
    // Unannounced episodes carry no date and must never count as watchable.
    assert.equal(isEpisodeAired(null, now), false)
    assert.equal(isEpisodeAired(undefined, now), false)
  })
})

describe("formatAirDate", () => {
  it("formats a parseable date and returns null otherwise", () => {
    assert.ok(formatAirDate("2026-08-25")!.includes("2026"))
    assert.equal(formatAirDate(null), null)
  })
})

describe("specialPlacement", () => {
  it("places a special before an episode, before a season, or after one", () => {
    assert.equal(
      specialPlacement({ airs_before_season: 2, airs_before_episode: 4 }),
      "Airs before S2 E4"
    )
    assert.equal(
      specialPlacement({ airs_before_season: 3 }),
      "Airs before Season 3"
    )
    assert.equal(
      specialPlacement({ airs_after_season: 2 }),
      "Airs after Season 2"
    )
  })

  it("says nothing when the special isn't placed", () => {
    assert.equal(specialPlacement({}), null)
    assert.equal(
      specialPlacement({
        airs_before_season: null,
        airs_before_episode: null,
        airs_after_season: null,
      }),
      null
    )
  })
})
