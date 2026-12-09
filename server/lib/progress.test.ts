import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { episodeKey, showProgress, type CachedEpisode } from "./progress"

const NOW = new Date("2026-12-09T12:00:00Z")
const AIRED = "2026-01-10"
const UNAIRED = "2027-01-10"

const ep = (
  seasonNumber: number,
  episodeNumber: number,
  airDate: string | null = AIRED
): CachedEpisode => ({
  seasonNumber,
  episodeNumber,
  airDate,
  name: `S${seasonNumber}E${episodeNumber}`,
})

const watched = (...pairs: [number, number][]) =>
  new Set(pairs.map(([s, e]) => episodeKey(s, e)))

// Ordered as the episodes query returns them: specials first.
const show = [ep(0, 1), ep(0, 2), ep(1, 1), ep(1, 2), ep(2, 1, UNAIRED)]

describe("showProgress with specials", () => {
  it("leaves specials out of the aired total", () => {
    const result = showProgress(show, watched(), null, NOW)
    assert.equal(result.totalEpisodes, 2)
    assert.equal(result.watchedEpisodes, 0)
  })

  it("doesn't count a watched special toward progress", () => {
    const result = showProgress(show, watched([0, 1], [1, 1]), null, NOW)
    assert.equal(result.watchedEpisodes, 1)
    assert.equal(result.progress, 50)
  })

  it("reads 100% with every regular episode watched and no specials", () => {
    const result = showProgress(show, watched([1, 1], [1, 2]), null, NOW)
    assert.equal(result.watchedEpisodes, result.totalEpisodes)
    assert.equal(result.progress, 100)
  })

  it("never picks a special as the next episode", () => {
    assert.deepEqual(
      showProgress(show, watched(), null, NOW).nextEpisode?.season,
      1
    )
    const next = showProgress(
      show,
      watched([1, 1], [1, 2]),
      null,
      NOW
    ).nextEpisode
    assert.equal(next?.season, 2)
    assert.equal(next?.episode, 1)
    assert.equal(next?.daysUntil, 32)
  })

  it("has no next episode when only specials are left", () => {
    const finished = [ep(0, 1), ep(1, 1)]
    assert.equal(
      showProgress(finished, watched([1, 1]), null, NOW).nextEpisode,
      null
    )
  })

  it("leaves watched specials out of the fallback before episodes are cached", () => {
    const result = showProgress(undefined, watched([0, 1], [1, 1]), 10, NOW)
    assert.equal(result.watchedEpisodes, 1)
    assert.equal(result.totalEpisodes, 10)
  })
})
