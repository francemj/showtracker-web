import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { ProviderSeason, ProviderShow } from "./types"
import { toSearchPayload, toSeasonPayload } from "./wire"

const ID = "3f1c2a8e-5b7d-4e9a-8c6f-2d4b1a0e9f73"

const show: ProviderShow = {
  providerId: 1399,
  imdbId: "tt0944947",
  name: "Game of Thrones",
  overview: "Nine noble families fight for control.",
  posterPath: "/poster.jpg",
  backdropPath: "/backdrop.jpg",
  firstAirDate: "2011-04-17",
  voteAverage: "8.456",
  numberOfSeasons: 8,
  numberOfEpisodes: 73,
  status: "Ended",
  genres: ["Drama"],
  raw: {},
}

describe("toSearchPayload", () => {
  it("emits the snake_case fields both clients read", () => {
    const payload = toSearchPayload(show, ID)
    assert.equal(payload.id, ID)
    assert.equal(payload.name, "Game of Thrones")
    assert.equal(payload.poster_path, "/poster.jpg")
    assert.equal(payload.first_air_date, "2011-04-17")
    assert.equal(payload.number_of_seasons, 8)
  })

  it("carries our id and nothing that identifies the show to the provider", () => {
    const payload = toSearchPayload(show, ID)
    assert.equal(payload.id, ID)
    assert.ok(!JSON.stringify(payload).includes("1399"))
    assert.ok(!JSON.stringify(payload).includes("tt0944947"))
  })

  it("emits vote_average as a number, since the clients call toFixed on it", () => {
    const payload = toSearchPayload(show, ID)
    assert.equal(typeof payload.vote_average, "number")
    assert.equal(payload.vote_average.toFixed(1), "8.5")
  })

  it("sends 0 rather than null when a show is unrated", () => {
    // The clients guard with `vote_average > 0`, which null would not satisfy
    // safely and undefined would break outright.
    const payload = toSearchPayload({ ...show, voteAverage: null }, ID)
    assert.equal(payload.vote_average, 0)
  })

  it("substitutes empty strings where the clients expect text", () => {
    const payload = toSearchPayload(
      {
        ...show,
        overview: null,
        firstAirDate: null,
      },
      ID
    )
    assert.equal(payload.overview, "")
    assert.equal(payload.first_air_date, "")
  })
})

describe("toSeasonPayload", () => {
  const season: ProviderSeason = {
    seasonNumber: 1,
    name: "Season 1",
    overview: "",
    posterPath: null,
    airDate: "2011-04-17",
    episodeCount: 2,
    episodes: [
      {
        seasonNumber: 1,
        episodeNumber: 1,
        name: "Winter Is Coming",
        overview: "Ned is summoned.",
        stillPath: "/still.jpg",
        airDate: "2011-04-17",
        runtime: 62,
        airsBeforeSeason: null,
        airsBeforeEpisode: null,
        airsAfterSeason: null,
      },
      {
        seasonNumber: 1,
        episodeNumber: 2,
        name: null,
        overview: null,
        stillPath: null,
        airDate: null,
        runtime: null,
        airsBeforeSeason: null,
        airsBeforeEpisode: null,
        airsAfterSeason: null,
      },
    ],
  }

  it("builds ids from the show and episode numbers, not the provider's", () => {
    // The episodes table never stored a provider id, so the cache-backed path
    // cannot reproduce one. Deriving the id keeps both paths in agreement.
    const payload = toSeasonPayload(ID, season)
    assert.equal(payload.id, `${ID}-1`)
    assert.deepEqual(
      payload.episodes!.map((e) => e.id),
      [`${ID}-1-1`, `${ID}-1-2`]
    )
  })

  it("never puts the provider's id in a season or episode id", () => {
    const payload = toSeasonPayload(ID, season)
    assert.ok(!JSON.stringify(payload).includes("1399"))
  })

  it("emits the snake_case episode fields the clients read", () => {
    const [first] = toSeasonPayload(ID, season).episodes!
    assert.equal(first.episode_number, 1)
    assert.equal(first.season_number, 1)
    assert.equal(first.name, "Winter Is Coming")
    assert.equal(first.still_path, "/still.jpg")
    assert.equal(first.air_date, "2011-04-17")
    assert.equal(first.runtime, 62)
  })

  it("fills nulls with the empty values the clients render", () => {
    const [, second] = toSeasonPayload(ID, season).episodes!
    assert.equal(second.name, "")
    assert.equal(second.air_date, "")
    assert.equal(second.runtime, 0)
    // still_path stays null: the clients branch on it to decide whether to
    // render an image at all.
    assert.equal(second.still_path, null)
  })
})
