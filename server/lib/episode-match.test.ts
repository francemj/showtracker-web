import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  matchEpisodes,
  renumber,
  type Episode,
  type ProgressRow,
} from "./episode-match"

const ep = (
  season: number,
  episode: number,
  airDate: string | null,
  name: string | null = `Title ${season}x${episode}`
): Episode => ({ season, episode, airDate, name })

function matched(
  watched: [number, number][],
  stored: Episode[],
  targets: Episode[]
) {
  const result = matchEpisodes(
    watched.map(([season, episode]) => ({ season, episode })),
    stored,
    targets
  )
  return Object.fromEntries(
    Array.from(result, ([key, m]) => [key, `${m.season}:${m.episode} ${m.how}`])
  )
}

describe("matchEpisodes", () => {
  it("keeps numbers both catalogues agree on", () => {
    assert.deepEqual(
      matched(
        [[1, 1]],
        [ep(1, 1, "2020-01-01")],
        [ep(1, 1, "2020-01-02", "Another title")]
      ),
      { "1:1": "1:1 same" }
    )
  })

  it("follows the air date when TVDB numbers the episode differently", () => {
    // TMDB folds a two-part premiere into season 1; TVDB counts it as a pilot.
    assert.deepEqual(
      matched(
        [
          [1, 1],
          [1, 2],
        ],
        [ep(1, 1, "2020-01-01", "Pilot"), ep(1, 2, "2020-01-08", "Second")],
        [
          ep(1, 1, "2020-01-08", "Second"),
          ep(1, 2, "2020-01-15", "Third"),
          ep(0, 1, "2020-01-01"),
        ]
      ),
      { "1:1": "0:1 air-date", "1:2": "1:1 air-date" }
    )
  })

  it("uses titles to separate episodes that aired the same day", () => {
    assert.deepEqual(
      matched(
        [[2, 5]],
        [
          ep(2, 4, "2021-03-01", "Part One"),
          ep(2, 5, "2021-03-01", "Part Two"),
        ],
        [
          ep(3, 1, "2021-03-01", "Part One"),
          ep(3, 2, "2021-03-01", "Part Two"),
          ep(3, 3, "2021-03-01", "Part Three"),
        ]
      ),
      { "2:5": "3:2 air-date" }
    )
  })

  it("matches a whole-season drop by position when titles don't help", () => {
    const day = "2022-06-10"
    assert.deepEqual(
      matched(
        [
          [1, 2],
          [1, 3],
        ],
        [1, 2, 3].map((n) => ep(1, n, day, `Episode ${n}`)),
        [1, 2, 3].map((n) => ep(2, n, day, "TBA"))
      ),
      { "1:2": "2:2 air-date-order", "1:3": "2:3 air-date-order" }
    )
  })

  it("falls back to an exact title when the dates are missing or disagree", () => {
    assert.deepEqual(
      matched(
        [[1, 9]],
        [ep(1, 9, "2019-05-05", "The Long Night")],
        [
          ep(1, 9, "2019-09-09", "Other"),
          ep(8, 3, "2019-04-28", "The long night!"),
        ]
      ),
      { "1:9": "8:3 title" }
    )
  })

  it("accepts the same numbers unconfirmed when we stored nothing about them", () => {
    assert.deepEqual(matched([[4, 2]], [], [ep(4, 2, "2018-01-01")]), {
      "4:2": "4:2 unverified",
    })
  })

  it("leaves out episodes it can't place", () => {
    assert.deepEqual(
      matched(
        [
          [1, 1],
          [5, 5],
        ],
        [ep(1, 1, "2020-01-01", "Gone")],
        [ep(1, 1, "2024-01-01", "Different"), ep(1, 2, "2024-01-08", "Also")]
      ),
      {}
    )
  })

  it("does not treat placeholder titles as a match", () => {
    assert.deepEqual(
      matched(
        [[1, 4]],
        [ep(1, 4, null, "TBA")],
        [ep(1, 4, "2030-01-01", "Real"), ep(2, 1, null, "TBA")]
      ),
      { "1:4": "1:4 same" }
    )
  })
})

describe("matchEpisodes with real-catalogue quirks", () => {
  it("trusts same numbers with the same title even when dates disagree", () => {
    // Vikings 6B: one streaming date in TMDB, weekly dates in TVDB.
    assert.deepEqual(
      matched(
        [[6, 19]],
        [ep(6, 19, "2020-12-30", "The Lord Giveth...")],
        [ep(6, 19, "2021-02-24", "The Lord Giveth\u2026")]
      ),
      { "6:19": "6:19 same" }
    )
  })

  it("rejects same numbers when both the date and the title disagree", () => {
    assert.deepEqual(
      matched(
        [[2, 1]],
        [ep(2, 1, "2010-01-01", "Alpha")],
        [ep(2, 1, "2012-06-06", "Omega")]
      ),
      {}
    )
  })

  it("marks both halves watched when TVDB splits a double episode", () => {
    // Friends: TMDB's one "Proposal" is TVDB's parts 1 and 2, and TVDB's
    // extra episode earlier in the season shifts the numbers by one.
    const result = matchEpisodes(
      [{ season: 6, episode: 23, watched: true }],
      [ep(6, 23, "2000-05-18", "The One with the Proposal")],
      [
        ep(6, 23, "2000-05-11", "The One with the Ring"),
        ep(6, 24, "2000-05-18", "The One with the Proposal (1)"),
        ep(6, 25, "2000-05-18", "The One with the Proposal (2)"),
      ]
    )
    const m = result.get("6:23")!
    assert.deepEqual(
      [m.season, m.episode, m.also],
      [6, 24, [{ season: 6, episode: 25 }]]
    )
  })

  it("adds the second half to a finale whose numbers already agree", () => {
    const result = matchEpisodes(
      [{ season: 8, episode: 9, watched: true }],
      [ep(8, 9, "2021-09-16", "The Last Day")],
      [
        ep(8, 9, "2021-09-16", "The Last Day (1)"),
        ep(8, 10, "2021-09-16", "The Last Day (2)"),
      ]
    )
    assert.deepEqual(result.get("8:9")?.also, [{ season: 8, episode: 10 }])
  })

  it("adds nothing when the day wasn't fully watched", () => {
    const result = matchEpisodes(
      [
        { season: 1, episode: 1, watched: true },
        { season: 1, episode: 2, watched: false },
      ],
      [ep(1, 1, "2020-01-01", "A"), ep(1, 2, "2020-01-01", "B")],
      [
        ep(1, 1, "2020-01-01", "A"),
        ep(1, 2, "2020-01-01", "B"),
        ep(1, 3, "2020-01-01", "C"),
      ]
    )
    assert.equal(result.get("1:1")?.also, undefined)
    assert.equal(result.get("1:2")?.also, undefined)
  })
})

describe("renumber", () => {
  const row = (
    season: number,
    episode: number,
    watched = true,
    at: string | null = "2024-01-01T00:00:00Z"
  ): ProgressRow => ({
    userId: "u",
    season,
    episode,
    watched,
    watchedAt: at ? new Date(at) : null,
  })

  it("moves rows to their matched numbers and keeps the rest", () => {
    const out = renumber(
      [row(1, 1), row(1, 2)],
      new Map([["1:1", { season: 0, episode: 1, how: "air-date" as const }]])
    )
    assert.deepEqual(
      out.map((r) => [r.season, r.episode]),
      [
        [0, 1],
        [1, 2],
      ]
    )
  })

  it("merges two rows that land on one episode, keeping the later watch", () => {
    const out = renumber(
      [
        row(1, 1, true, "2024-01-01T00:00:00Z"),
        row(1, 2, false, "2024-02-01T00:00:00Z"),
      ],
      new Map([
        ["1:1", { season: 1, episode: 1, how: "same" as const }],
        ["1:2", { season: 1, episode: 1, how: "air-date" as const }],
      ])
    )
    assert.equal(out.length, 1)
    assert.equal(out[0].watched, true)
    assert.equal(out[0].watchedAt?.toISOString(), "2024-02-01T00:00:00.000Z")
  })

  it("writes a row for each half of a split episode", () => {
    const out = renumber(
      [row(6, 23)],
      new Map([
        [
          "6:23",
          {
            season: 6,
            episode: 24,
            how: "air-date-order" as const,
            also: [{ season: 6, episode: 25 }],
          },
        ],
      ])
    )
    assert.deepEqual(
      out.map((r) => [r.season, r.episode, r.watched]),
      [
        [6, 24, true],
        [6, 25, true],
      ]
    )
  })
})
