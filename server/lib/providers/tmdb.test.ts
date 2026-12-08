import { afterEach, before, beforeEach, describe, it, mock } from "node:test"
import assert from "node:assert/strict"
import type { MetadataProvider } from "./types"

// Both the adapter and the Redis client refuse to load without credentials.
// None of these are used for real. `??=` leaves real values alone when CI
// provides them.
process.env.TMDB_API_KEY ??= "test-key"
process.env.UPSTASH_REDIS_REST_URL ??= "https://redis.invalid"
process.env.UPSTASH_REDIS_REST_TOKEN ??= "test-token"

let tmdbProvider: MetadataProvider

before(async () => {
  // Imported here, not at the top, so the environment above is set first.
  ;({ tmdbProvider } = await import("./tmdb"))
})

let tmdbResponse: () => Response

beforeEach(() => {
  // The Upstash client talks to Redis over fetch too, so the stub routes by
  // host. Every non-TMDB request gets a 503, which puts each test on the
  // adapter's "Redis is unavailable" path -- a supported mode -- and means no
  // test can be answered from a cache instead of exercising the mapping.
  // It answers rather than throws: Upstash retries a thrown fetch with
  // backoff, about four seconds a call, but fails an HTTP error at once.
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString()
    if (url.startsWith("https://api.themoviedb.org/")) return tmdbResponse()
    return Response.json({ error: "unavailable" }, { status: 503 })
  })
  // That path logs each cache miss; the output is expected and only noise.
  mock.method(console, "error", () => {})
})

afterEach(() => {
  mock.restoreAll()
})

function respondWith(body: unknown, status = 200) {
  tmdbResponse = () => Response.json(body, { status })
}

function pick<T extends object>(value: T, keys: (keyof T)[]) {
  return Object.fromEntries(keys.map((key) => [key, value[key]]))
}

describe("tmdbProvider.getShow", () => {
  const payload = {
    id: 1399,
    name: "Game of Thrones",
    overview: "Nine noble families fight for control.",
    poster_path: "/poster.jpg",
    backdrop_path: "/backdrop.jpg",
    first_air_date: "2011-04-17",
    vote_average: 8.456,
    number_of_seasons: 8,
    number_of_episodes: 73,
    status: "Ended",
    genres: [
      { id: 1, name: "Drama" },
      { id: 2, name: "Fantasy" },
    ],
  }

  it("maps TMDB's snake_case payload onto the normalized shape", async () => {
    respondWith(payload)
    const show = await tmdbProvider.getShow(1399)

    const expected = {
      providerId: 1399,
      name: "Game of Thrones",
      posterPath: "/poster.jpg",
      backdropPath: "/backdrop.jpg",
      firstAirDate: "2011-04-17",
      numberOfSeasons: 8,
      numberOfEpisodes: 73,
      status: "Ended",
      genres: ["Drama", "Fantasy"],
    }
    assert.deepEqual(
      pick(show, Object.keys(expected) as (keyof typeof show)[]),
      expected
    )
  })

  it("asks for IMDb ids in the same request, and maps them", async () => {
    respondWith({ ...payload, external_ids: { imdb_id: "tt0944947" } })
    const show = await tmdbProvider.getShow(1399)

    const calls = (globalThis.fetch as unknown as ReturnType<typeof mock.fn>)
      .mock.calls
    const tmdbUrl = calls
      .map((call) => String(call.arguments[0]))
      .find((url) => url.startsWith("https://api.themoviedb.org/"))
    assert.match(tmdbUrl!, /\/tv\/1399\?append_to_response=external_ids&/)
    assert.equal(show.imdbId, "tt0944947")
  })

  it("treats TMDB's empty-string IMDb id as no id", async () => {
    respondWith({ ...payload, external_ids: { imdb_id: "" } })
    const show = await tmdbProvider.getShow(1399)
    assert.equal(show.imdbId, null)
  })

  it("converts vote_average to a string, because the column is text", async () => {
    respondWith(payload)
    const show = await tmdbProvider.getShow(1399)
    assert.equal(show.voteAverage, "8.456")
  })

  it("keeps the raw payload for fields the normalized shape drops", async () => {
    respondWith({ ...payload, tagline: "Winter came." })
    const show = await tmdbProvider.getShow(1399)
    assert.equal((show.raw as { tagline: string }).tagline, "Winter came.")
  })

  it("nulls absent optional fields rather than leaving them undefined", async () => {
    respondWith({ id: 42 })
    const show = await tmdbProvider.getShow(42)

    assert.equal(show.posterPath, null)
    assert.equal(show.firstAirDate, null)
    assert.equal(show.voteAverage, null)
    assert.equal(show.status, null)
    assert.deepEqual(show.genres, [])
  })

  it("throws with the status code when TMDB rejects the request", async () => {
    respondWith({}, 404)
    await assert.rejects(tmdbProvider.getShow(1), /404/)
  })
})

describe("tmdbProvider.getSeason", () => {
  it("maps episodes and fills the season number TMDB omits per episode", async () => {
    respondWith({
      season_number: 1,
      name: "Season 1",
      overview: "",
      poster_path: null,
      air_date: "2011-04-17",
      episodes: [
        {
          episode_number: 1,
          name: "Winter Is Coming",
          overview: "Ned is summoned.",
          still_path: "/still.jpg",
          air_date: "2011-04-17",
          runtime: 62,
        },
      ],
    })

    const season = await tmdbProvider.getSeason(1399, 1)

    assert.equal(season.seasonNumber, 1)
    assert.equal(season.episodeCount, 1)
    assert.deepEqual(season.episodes[0], {
      seasonNumber: 1,
      episodeNumber: 1,
      name: "Winter Is Coming",
      overview: "Ned is summoned.",
      stillPath: "/still.jpg",
      airDate: "2011-04-17",
      runtime: 62,
    })
  })

  it("treats a season with no episodes as empty, not undefined", async () => {
    respondWith({ season_number: 2 })
    const season = await tmdbProvider.getSeason(1399, 2)

    assert.deepEqual(season.episodes, [])
    assert.equal(season.episodeCount, 0)
    assert.equal(season.name, "Season 2")
  })
})

describe("tmdbProvider.searchShows", () => {
  it("normalizes every result and carries the pagination through", async () => {
    respondWith({
      results: [
        { id: 1, name: "A" },
        { id: 2, name: "B" },
      ],
      page: 2,
      total_pages: 7,
      total_results: 130,
    })

    const result = await tmdbProvider.searchShows("thrones", 2)

    assert.deepEqual(
      result.results.map((show) => show.providerId),
      [1, 2]
    )
    assert.deepEqual(pick(result, ["page", "totalPages", "totalResults"]), {
      page: 2,
      totalPages: 7,
      totalResults: 130,
    })
  })

  it("returns an empty result set rather than throwing on a bare response", async () => {
    respondWith({})
    const result = await tmdbProvider.searchShows("nothing")
    assert.deepEqual(result.results, [])
    assert.equal(result.totalPages, 0)
  })
})
