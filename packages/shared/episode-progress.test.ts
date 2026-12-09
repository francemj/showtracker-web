import { afterEach, beforeEach, describe, it, mock } from "node:test"
import assert from "node:assert/strict"
import type { EpisodeProgress, ShowSeason } from "./schema"
import {
  buildEpisodesToMark,
  buildEpisodesToUnmark,
  findLastAiredEpisode,
  hasUnwatchedEpisodesBefore,
  inferShowStatus,
  isEpisodeWatched,
} from "./episode-progress"

// Fixed "now" so air dates either side of it stay meaningful as the real date
// moves. AIRED is comfortably past, UNAIRED comfortably future.
const NOW = new Date(2026, 8, 3, 12, 0, 0) // 3 Sep 2026, local noon
const AIRED = "2026-01-10"
const UNAIRED = "2027-01-10"

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: NOW })
})

afterEach(() => {
  mock.timers.reset()
})

function episode(episodeNumber: number, airDate: string) {
  return {
    id: `e${episodeNumber}`,
    episode_number: episodeNumber,
    season_number: 0,
    name: `Episode ${episodeNumber}`,
    overview: "",
    still_path: null,
    air_date: airDate,
    runtime: 42,
  }
}

function season(
  seasonNumber: number,
  episodes: ReturnType<typeof episode>[]
): ShowSeason {
  return {
    id: `s${seasonNumber}`,
    season_number: seasonNumber,
    name: `Season ${seasonNumber}`,
    overview: "",
    poster_path: null,
    air_date: AIRED,
    episode_count: episodes.length,
    episodes,
  }
}

function watched(...pairs: [number, number][]): EpisodeProgress[] {
  return pairs.map(([s, e]) => ({ season: s, episode: e, watched: true }))
}

// Two aired seasons of three episodes each.
const twoSeasons = [
  season(1, [episode(1, AIRED), episode(2, AIRED), episode(3, AIRED)]),
  season(2, [episode(1, AIRED), episode(2, AIRED), episode(3, AIRED)]),
]

describe("isEpisodeWatched", () => {
  it("finds a watched episode and distinguishes season from episode number", () => {
    const progress = watched([1, 2])
    assert.equal(isEpisodeWatched(progress, 1, 2), true)
    assert.equal(isEpisodeWatched(progress, 2, 1), false)
  })

  it("treats an explicit watched:false record as unwatched", () => {
    const progress: EpisodeProgress[] = [
      { season: 1, episode: 1, watched: false },
    ]
    assert.equal(isEpisodeWatched(progress, 1, 1), false)
  })

  it("handles missing progress", () => {
    assert.equal(isEpisodeWatched(undefined, 1, 1), false)
    assert.equal(isEpisodeWatched([], 1, 1), false)
  })
})

describe("hasUnwatchedEpisodesBefore", () => {
  it("reports a gap in an earlier season", () => {
    const progress = watched([1, 1], [1, 3])
    assert.equal(hasUnwatchedEpisodesBefore(twoSeasons, progress, 2, 1), true)
  })

  it("reports a gap earlier in the same season", () => {
    const progress = watched([1, 1], [1, 2], [1, 3])
    assert.equal(hasUnwatchedEpisodesBefore(twoSeasons, progress, 2, 3), true)
  })

  it("returns false when everything before the target is watched", () => {
    const progress = watched([1, 1], [1, 2], [1, 3], [2, 1])
    assert.equal(hasUnwatchedEpisodesBefore(twoSeasons, progress, 2, 2), false)
  })

  it("does not count the target episode itself", () => {
    const progress = watched([1, 1], [1, 2], [1, 3])
    assert.equal(hasUnwatchedEpisodesBefore(twoSeasons, progress, 2, 1), false)
  })

  it("ignores unaired episodes before the target", () => {
    const seasons = [
      season(1, [episode(1, AIRED), episode(2, UNAIRED)]),
      season(2, [episode(1, AIRED)]),
    ]
    const progress = watched([1, 1])
    assert.equal(hasUnwatchedEpisodesBefore(seasons, progress, 2, 1), false)
  })

  it("scans every earlier season regardless of the order they arrive in", () => {
    // The API returns seasons ascending today, but nothing in the signature
    // requires it, and the sibling build* functions do not depend on it. With
    // a season above the target sorted first, an early exit would stop the
    // scan before reaching the gap in season 1.
    const descending = [
      season(3, [episode(1, AIRED)]),
      season(2, [episode(1, AIRED)]),
      season(1, [episode(1, AIRED)]),
    ]
    assert.equal(hasUnwatchedEpisodesBefore(descending, [], 2, 1), true)
  })

  it("agrees with buildEpisodesToMark on which episodes come before the target", () => {
    const descending = [
      season(3, [episode(1, AIRED)]),
      season(2, [episode(1, AIRED)]),
      season(1, [episode(1, AIRED)]),
    ]
    const gaps = buildEpisodesToMark(descending, [], 2, 1).filter(
      (e) => !(e.season === 2 && e.episode === 1)
    )
    assert.equal(
      hasUnwatchedEpisodesBefore(descending, [], 2, 1),
      gaps.length > 0
    )
  })

  it("returns false when seasons are missing", () => {
    assert.equal(hasUnwatchedEpisodesBefore(undefined, [], 1, 1), false)
  })
})

describe("buildEpisodesToMark", () => {
  it("includes the target episode and everything aired before it", () => {
    assert.deepEqual(buildEpisodesToMark(twoSeasons, [], 2, 2), [
      { season: 1, episode: 1, watched: true },
      { season: 1, episode: 2, watched: true },
      { season: 1, episode: 3, watched: true },
      { season: 2, episode: 1, watched: true },
      { season: 2, episode: 2, watched: true },
    ])
  })

  it("skips episodes already watched", () => {
    const progress = watched([1, 1], [1, 2], [1, 3])
    assert.deepEqual(buildEpisodesToMark(twoSeasons, progress, 2, 1), [
      { season: 2, episode: 1, watched: true },
    ])
  })

  it("never marks an unaired episode", () => {
    const seasons = [season(1, [episode(1, AIRED), episode(2, UNAIRED)])]
    assert.deepEqual(buildEpisodesToMark(seasons, [], 1, 2), [
      { season: 1, episode: 1, watched: true },
    ])
  })

  it("returns nothing when there is nothing left to mark", () => {
    const progress = watched([1, 1], [1, 2], [1, 3], [2, 1])
    assert.deepEqual(buildEpisodesToMark(twoSeasons, progress, 2, 1), [])
  })

  it("returns nothing when seasons are missing", () => {
    assert.deepEqual(buildEpisodesToMark(undefined, [], 1, 1), [])
  })
})

describe("buildEpisodesToUnmark", () => {
  it("includes the target episode and everything aired after it", () => {
    const progress = watched([1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3])
    assert.deepEqual(buildEpisodesToUnmark(twoSeasons, progress, 2, 2), [
      { season: 2, episode: 2, watched: false },
      { season: 2, episode: 3, watched: false },
    ])
  })

  it("leaves earlier seasons alone", () => {
    const progress = watched([1, 1], [1, 2], [1, 3], [2, 1])
    assert.deepEqual(buildEpisodesToUnmark(twoSeasons, progress, 2, 1), [
      { season: 2, episode: 1, watched: false },
    ])
  })

  it("only unmarks episodes that are currently watched", () => {
    assert.deepEqual(buildEpisodesToUnmark(twoSeasons, [], 1, 1), [])
  })

  it("returns nothing when seasons are missing", () => {
    assert.deepEqual(buildEpisodesToUnmark(undefined, [], 1, 1), [])
  })
})

describe("findLastAiredEpisode", () => {
  it("finds the last aired episode of the latest season", () => {
    assert.deepEqual(findLastAiredEpisode(twoSeasons), {
      season: 2,
      episode: 3,
    })
  })

  it("falls back to an earlier season when the latest has not aired", () => {
    const seasons = [
      season(1, [episode(1, AIRED), episode(2, AIRED)]),
      season(2, [episode(1, UNAIRED)]),
    ]
    assert.deepEqual(findLastAiredEpisode(seasons), { season: 1, episode: 2 })
  })

  it("stops at the last aired episode within a part-aired season", () => {
    const seasons = [
      season(1, [episode(1, AIRED), episode(2, AIRED), episode(3, UNAIRED)]),
    ]
    assert.deepEqual(findLastAiredEpisode(seasons), { season: 1, episode: 2 })
  })

  it("skips specials in season 0", () => {
    const seasons = [
      season(0, [episode(1, AIRED)]),
      season(1, [episode(1, AIRED)]),
    ]
    assert.deepEqual(findLastAiredEpisode(seasons), { season: 1, episode: 1 })
  })

  it("returns null when only specials have aired", () => {
    assert.equal(findLastAiredEpisode([season(0, [episode(1, AIRED)])]), null)
  })

  it("returns null when nothing has aired, or seasons are missing", () => {
    assert.equal(findLastAiredEpisode([season(1, [episode(1, UNAIRED)])]), null)
    assert.equal(findLastAiredEpisode(undefined), null)
  })

  it("does not depend on the order seasons arrive in", () => {
    const outOfOrder = [twoSeasons[1], twoSeasons[0]]
    assert.deepEqual(findLastAiredEpisode(outOfOrder), {
      season: 2,
      episode: 3,
    })
  })
})

describe("inferShowStatus", () => {
  it("is want_to_watch when nothing has been watched", () => {
    assert.equal(
      inferShowStatus({
        productionStatus: "Returning Series",
        watchedEpisodes: 0,
        totalAiredEpisodes: 10,
      }),
      "want_to_watch"
    )
  })

  it("is watching when some but not all aired episodes are watched", () => {
    assert.equal(
      inferShowStatus({
        productionStatus: "Returning Series",
        watchedEpisodes: 4,
        totalAiredEpisodes: 10,
      }),
      "watching"
    )
  })

  it("is caught_up when an ongoing show has no aired episodes left", () => {
    assert.equal(
      inferShowStatus({
        productionStatus: "Returning Series",
        watchedEpisodes: 10,
        totalAiredEpisodes: 10,
      }),
      "caught_up"
    )
  })

  it("is completed when a finished show has been fully watched", () => {
    for (const productionStatus of ["Ended", "Canceled"]) {
      assert.equal(
        inferShowStatus({
          productionStatus,
          watchedEpisodes: 10,
          totalAiredEpisodes: 10,
        }),
        "completed"
      )
    }
  })

  it("treats an unknown or missing show status as ongoing", () => {
    // Anything that is not Ended/Canceled can still air more, so a fully
    // watched show is caught_up rather than completed.
    assert.equal(
      inferShowStatus({
        productionStatus: null,
        watchedEpisodes: 10,
        totalAiredEpisodes: 10,
      }),
      "caught_up"
    )
  })

  it("stays caught_up when more episodes are watched than have aired", () => {
    // Possible after a show's episode list is revised downward.
    assert.equal(
      inferShowStatus({
        productionStatus: "Returning Series",
        watchedEpisodes: 12,
        totalAiredEpisodes: 10,
      }),
      "caught_up"
    )
  })

  it("is watching when episodes are watched but none are recorded as aired", () => {
    // Guards a divide-by-nothing: totalAiredEpisodes of 0 must not read as
    // "all aired episodes watched" and complete the show.
    assert.equal(
      inferShowStatus({
        productionStatus: "Ended",
        watchedEpisodes: 3,
        totalAiredEpisodes: 0,
      }),
      "watching"
    )
  })
})

describe("specials", () => {
  const withSpecials = [
    season(0, [episode(1, AIRED), episode(2, AIRED)]),
    ...twoSeasons,
  ]

  it("doesn't count an unwatched special as a gap before a regular episode", () => {
    const progress = watched([1, 1], [1, 2], [1, 3])
    assert.equal(
      hasUnwatchedEpisodesBefore(withSpecials, progress, 2, 1),
      false
    )
  })

  it("never sweeps specials into marking previous episodes", () => {
    assert.deepEqual(
      buildEpisodesToMark(withSpecials, [], 1, 2).map((e) => [
        e.season,
        e.episode,
      ]),
      [
        [1, 1],
        [1, 2],
      ]
    )
  })

  it("never cascades from a special to the regular seasons", () => {
    const progress = watched([0, 1], [1, 1], [2, 3])
    assert.equal(hasUnwatchedEpisodesBefore(withSpecials, [], 0, 2), false)
    assert.deepEqual(buildEpisodesToMark(withSpecials, [], 0, 2), [])
    assert.deepEqual(buildEpisodesToUnmark(withSpecials, progress, 0, 1), [])
  })

  it("leaves watched specials alone when unmarking regular episodes", () => {
    const progress = watched([0, 1], [1, 3], [2, 1])
    assert.deepEqual(
      buildEpisodesToUnmark(withSpecials, progress, 1, 3).map((e) => [
        e.season,
        e.episode,
      ]),
      [
        [1, 3],
        [2, 1],
      ]
    )
  })
})
