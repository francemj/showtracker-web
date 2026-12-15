import { afterEach, before, beforeEach, describe, it, mock } from "node:test"
import assert from "node:assert/strict"
import type { MetadataProvider } from "./types"

// Both the adapter and the Redis client refuse to load without credentials.
// None of these are used for real. `??=` leaves real values alone when CI
// provides them.
process.env.TVDB_API_KEY ??= "test-key"
process.env.UPSTASH_REDIS_REST_URL ??= "https://redis.invalid"
process.env.UPSTASH_REDIS_REST_TOKEN ??= "test-token"

let tvdbProvider: MetadataProvider

before(async () => {
  // Imported here, not at the top, so the environment above is set first.
  ;({ tvdbProvider } = await import("./tvdb"))
})

const TVDB = "https://api4.thetvdb.com/v4"

/** Responses by path and query, as the adapter requests them. */
let routes: Record<string, unknown> = {}
let requested: string[] = []
let rejectToken: string | null = null
// Never reset, so every token is unique and the newest is the one held.
let issued = 0

beforeEach(() => {
  routes = {}
  requested = []
  rejectToken = null
  // The Upstash client talks to Redis over fetch too, so the stub routes by
  // host. Redis gets a 503, which puts every test on the "cache unavailable"
  // path and means no test can be answered from a cache.
  mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      if (!url.startsWith(TVDB)) {
        return Response.json({ error: "unavailable" }, { status: 503 })
      }
      const path = url.slice(TVDB.length)
      requested.push(path)
      if (path === "/login") {
        return Response.json({ data: { token: `token-${++issued}` } })
      }
      const auth = new Headers(init?.headers).get("Authorization")
      if (rejectToken && auth === `Bearer ${rejectToken}`) {
        return Response.json({}, { status: 401 })
      }
      return path in routes
        ? Response.json(routes[path])
        : Response.json({}, { status: 404 })
    }
  )
  // The unavailable cache logs on every miss; expected, and only noise here.
  mock.method(console, "error", () => {})
})

afterEach(() => {
  mock.restoreAll()
})

const series = {
  id: 121361,
  name: "Game of Thrones",
  overview: "Original-language overview.",
  image: "https://artworks.thetvdb.com/banners/posters/121361-1.jpg",
  firstAired: "2011-04-17",
  status: { id: 2, name: "Ended" },
  genres: [{ name: "Drama" }, { name: "Fantasy" }],
  remoteIds: [
    { id: "tt0944947", sourceName: "IMDB" },
    { id: "1399", sourceName: "TheMovieDB.com" },
  ],
  defaultSeasonType: 1,
  seasons: [
    { number: 0, type: { id: 1, type: "official" } },
    {
      number: 1,
      type: { id: 1, type: "official" },
      image: "/banners/seasons/121361-1.jpg",
    },
    { number: 2, type: { id: 1, type: "official" }, name: "The North" },
    { number: 1, type: { id: 2, type: "dvd" }, name: "DVD order" },
  ],
  artworks: [
    { type: 2, image: "https://a/poster-fr.jpg", language: "fra", score: 900 },
    { type: 2, image: "https://a/poster-en.jpg", language: "eng", score: 10 },
    { type: 3, image: "https://a/bg-low.jpg", language: null, score: 1 },
    { type: 3, image: "https://a/bg-high.jpg", language: null, score: 50 },
    { type: 3, image: "https://a/bg-logo.jpg", language: "eng", score: 900 },
  ],
  translations: {
    nameTranslations: [
      { language: "deu", name: "Das Lied von Eis und Feuer" },
      { language: "eng", name: "Game of Thrones" },
    ],
    overviewTranslations: [
      { language: "eng", overview: "Nine noble families fight for control." },
    ],
  },
  characters: [{ name: "Ned Stark" }],
}

const episode = (seasonNumber: number, number: number, extra = {}) => ({
  seasonNumber,
  number,
  name: `Episode ${number}`,
  overview: "",
  aired: `2011-0${seasonNumber + 3}-${String(number).padStart(2, "0")}`,
  runtime: 60,
  image: null,
  ...extra,
})

function serve(episodePages: unknown[][] = [[]]) {
  routes[`/series/${series.id}/extended?meta=translations`] = { data: series }
  episodePages.forEach((episodes, page) => {
    routes[`/series/${series.id}/episodes/default/eng?page=${page}`] = {
      data: { episodes },
      links: {
        next:
          page < episodePages.length - 1
            ? `${TVDB}/series/${series.id}/episodes/default/eng?page=${page + 1}`
            : null,
      },
    }
  })
}

describe("tvdbProvider.getShow", () => {
  it("prefers English names and posters, and textless backgrounds", async () => {
    serve()
    const show = await tvdbProvider.getShow(series.id)

    assert.equal(show.name, "Game of Thrones")
    assert.equal(show.overview, "Nine noble families fight for control.")
    assert.equal(show.posterPath, "https://a/poster-en.jpg")
    assert.equal(show.backdropPath, "https://a/bg-high.jpg")
  })

  it("drops the year TVDB adds to tell shows apart, but not other qualifiers", async () => {
    for (const [stored, shown] of [
      ["Taboo (2017)", "Taboo"],
      ["House of Cards (US)", "House of Cards (US)"],
      ["1983", "1983"],
    ]) {
      routes[`/series/9/extended?meta=translations`] = {
        data: { id: 9, name: stored },
      }
      routes[`/series/9/episodes/default/eng?page=0`] = { data: {} }
      const show = await tvdbProvider.getShow(9, { forceRefresh: true })
      assert.equal(show.name, shown)
    }
  })

  it("maps identity, dates, genres and the IMDb id", async () => {
    serve()
    const show = await tvdbProvider.getShow(series.id)

    assert.equal(show.providerId, 121361)
    assert.equal(show.imdbId, "tt0944947")
    assert.equal(show.firstAirDate, "2011-04-17")
    assert.deepEqual(show.genres, ["Drama", "Fantasy"])
    assert.equal(show.voteAverage, null)
  })

  it("translates TVDB statuses into the words the clients compare against", async () => {
    for (const [tvdb, ours] of [
      ["Continuing", "Returning Series"],
      ["Ended", "Ended"],
      ["Upcoming", "In Production"],
    ]) {
      routes[`/series/7/extended?meta=translations`] = {
        data: { id: 7, status: { name: tvdb } },
      }
      routes[`/series/7/episodes/default/eng?page=0`] = {
        data: { episodes: [] },
      }
      // Each status is a different show to the cache, so give each its own id.
      const show = await tvdbProvider.getShow(7, { forceRefresh: true })
      assert.equal(show.status, ours, tvdb)
    }
  })

  it("counts regular seasons and episodes from every page, ignoring specials", async () => {
    serve([
      [episode(0, 1), episode(1, 1), episode(1, 2)],
      [episode(2, 1), episode(3, 1)],
    ])
    const show = await tvdbProvider.getShow(series.id)

    assert.equal(show.numberOfEpisodes, 4)
    assert.equal(show.numberOfSeasons, 3)
  })

  it("keeps the record but drops the bulky lists nothing reads", async () => {
    serve()
    const raw = (await tvdbProvider.getShow(series.id)).raw as Record<
      string,
      unknown
    >
    assert.equal(raw.id, 121361)
    assert.equal(raw.characters, undefined)
    assert.equal(raw.artworks, undefined)
  })

  it("keeps the specials season only when it has episodes", async () => {
    serve([[episode(1, 1)]])
    const empty = await tvdbProvider.getShow(series.id)
    assert.equal(tvdbProvider.hasSpecials(empty.raw), false)

    serve([[episode(0, 1), episode(1, 1)]])
    const listed = await tvdbProvider.getShow(series.id, { forceRefresh: true })
    assert.equal(tvdbProvider.hasSpecials(listed.raw), true)
  })

  it("falls back to the original name and the series image", async () => {
    routes[`/series/8/extended?meta=translations`] = {
      data: { id: 8, name: "Kingdom", image: "/banners/k.jpg" },
    }
    routes[`/series/8/episodes/default/eng?page=0`] = { data: {} }
    const show = await tvdbProvider.getShow(8)

    assert.equal(show.name, "Kingdom")
    assert.equal(show.posterPath, "https://artworks.thetvdb.com/banners/k.jpg")
    assert.equal(show.overview, null)
    assert.equal(show.status, null)
    assert.equal(show.numberOfSeasons, null)
  })

  it("throws with the status code when TVDB rejects the request", async () => {
    await assert.rejects(tvdbProvider.getShow(1), /404/)
  })
})

describe("tvdbProvider.hasSpecials", () => {
  it("reads a specials season from the default order only", () => {
    assert.equal(tvdbProvider.hasSpecials(series), true)
    assert.equal(
      tvdbProvider.hasSpecials({
        ...series,
        seasons: series.seasons.filter((s) => s.number !== 0),
      }),
      false
    )
    assert.equal(
      tvdbProvider.hasSpecials({
        defaultSeasonType: 1,
        seasons: [{ number: 0, type: { id: 2, type: "dvd" } }],
      }),
      false
    )
  })

  it("is false for a show with nothing stored yet", () => {
    assert.equal(tvdbProvider.hasSpecials(null), false)
    assert.equal(tvdbProvider.hasSpecials({}), false)
  })
})

describe("tvdbProvider.getSeason", () => {
  it("cuts one season out of the episode list, in episode order", async () => {
    serve([
      [
        episode(1, 2, { name: "The Kingsroad" }),
        episode(1, 1, {
          name: "Winter Is Coming",
          image: "/banners/episodes/1.jpg",
        }),
        episode(2, 1),
      ],
    ])
    const season = await tvdbProvider.getSeason(series.id, 1)

    assert.equal(season.name, "Season 1")
    assert.equal(
      season.posterPath,
      "https://artworks.thetvdb.com/banners/seasons/121361-1.jpg"
    )
    assert.equal(season.episodeCount, 2)
    assert.equal(season.airDate, "2011-04-01")
    assert.deepEqual(season.episodes[0], {
      seasonNumber: 1,
      episodeNumber: 1,
      name: "Winter Is Coming",
      overview: "",
      stillPath: "https://artworks.thetvdb.com/banners/episodes/1.jpg",
      airDate: "2011-04-01",
      runtime: 60,
      airsBeforeSeason: null,
      airsBeforeEpisode: null,
      airsAfterSeason: null,
    })
  })

  it("places specials among the regular episodes, and only specials", async () => {
    serve([
      [
        episode(0, 1, { airsBeforeSeason: 2, airsBeforeEpisode: 1 }),
        episode(0, 2, { airsAfterSeason: 1, airsBeforeSeason: 0 }),
        episode(0, 3),
        episode(1, 1, { airsBeforeSeason: 2 }),
      ],
    ])
    const [first, second, third] = (await tvdbProvider.getSeason(series.id, 0))
      .episodes
    assert.deepEqual(
      [first.airsBeforeSeason, first.airsBeforeEpisode, first.airsAfterSeason],
      [2, 1, null]
    )
    assert.deepEqual(
      [second.airsBeforeSeason, second.airsAfterSeason],
      [null, 1]
    )
    assert.equal(third.airsAfterSeason, null)
    const [regular] = (await tvdbProvider.getSeason(series.id, 1)).episodes
    assert.equal(regular.airsBeforeSeason, null)
  })

  it("names seasons from the default order, not the DVD order", async () => {
    serve([[episode(2, 1)]])
    assert.equal((await tvdbProvider.getSeason(series.id, 2)).name, "The North")
    assert.equal((await tvdbProvider.getSeason(series.id, 0)).name, "Specials")
  })

  it("fetches the episode list once for a whole show's seasons", async () => {
    serve([[episode(1, 1), episode(2, 1), episode(3, 1)]])
    await Promise.all(
      [1, 2, 3].map((n) =>
        tvdbProvider.getSeason(series.id, n, { forceRefresh: true })
      )
    )
    const episodeCalls = requested.filter((p) => p.includes("/episodes/"))
    assert.equal(episodeCalls.length, 1)
  })

  it("treats an aired date of an empty string as unknown", async () => {
    serve([[episode(1, 1, { aired: "" })]])
    const season = await tvdbProvider.getSeason(series.id, 1)
    assert.equal(season.episodes[0].airDate, null)
    assert.equal(season.airDate, null)
  })
})

describe("tvdbProvider.searchShows", () => {
  const params = (page: number) =>
    `/search?query=thrones&type=series&limit=20&offset=${(page - 1) * 20}`

  it("asks for series only, pages by offset, and normalizes results", async () => {
    routes[params(2)] = {
      data: [
        {
          tvdb_id: "121361",
          name: "Juego de tronos",
          translations: { eng: "Game of Thrones" },
          overviews: { eng: "Nine noble families." },
          image_url: "https://artworks.thetvdb.com/p.jpg",
          first_air_time: "2011-04-17",
          status: "Continuing",
          remote_ids: [{ id: "tt0944947", sourceName: "IMDB" }],
        },
      ],
      links: { total_items: 45 },
    }
    const result = await tvdbProvider.searchShows("thrones", 2)

    assert.deepEqual(
      { page: result.page, totalPages: result.totalPages },
      { page: 2, totalPages: 3 }
    )
    assert.equal(result.totalResults, 45)
    const [show] = result.results
    assert.equal(show.providerId, 121361)
    assert.equal(show.name, "Game of Thrones")
    assert.equal(show.overview, "Nine noble families.")
    assert.equal(show.status, "Returning Series")
    assert.equal(show.imdbId, "tt0944947")
  })

  it("returns an empty result set for a search that matched nothing", async () => {
    routes[params(1).replace("thrones", "nothing")] = { data: [] }
    const result = await tvdbProvider.searchShows("nothing")
    assert.deepEqual(result.results, [])
    assert.equal(result.totalPages, 0)
  })
})

describe("findByImdbId", () => {
  it("returns the series among the entities sharing the id", async () => {
    routes["/search/remoteid/tt0944947"] = {
      data: [{ episode: { id: 3 } }, { series: { id: 121361 } }],
    }
    assert.equal(await tvdbProvider.findByImdbId("tt0944947"), 121361)
  })

  it("returns null when TVDB doesn't know the id", async () => {
    routes["/search/remoteid/tt0000000"] = { data: [] }
    assert.equal(await tvdbProvider.findByImdbId("tt0000000"), null)
  })
})

describe("authentication", () => {
  it("logs in again once when a token is rejected", async () => {
    serve()
    await tvdbProvider.getShow(series.id, { forceRefresh: true })
    rejectToken = `token-${issued}`
    requested = []
    const show = await tvdbProvider.getShow(series.id, { forceRefresh: true })

    assert.equal(show.name, "Game of Thrones")
    assert.equal(requested.filter((p) => p === "/login").length, 1)
  })

  it("surfaces a rejected API key instead of looping", async () => {
    mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString()
      requested.push(url)
      return url.startsWith(TVDB)
        ? Response.json({}, { status: 401 })
        : Response.json({ error: "unavailable" }, { status: 503 })
    })
    await assert.rejects(
      tvdbProvider.getShow(series.id, { forceRefresh: true }),
      /TVDB login failed \(401\)/
    )
    assert.ok(requested.length < 20, `${requested.length} requests`)
  })
})

describe("when Redis is down", () => {
  // Redis is only a cache, so an outage must cost a lookup almost nothing.
  function redisFails(how: "refuses" | "hangs") {
    serve()
    mock.method(
      globalThis,
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url.startsWith(TVDB)) {
          const path = url.slice(TVDB.length)
          return path === "/login"
            ? Response.json({ data: { token: "fresh" } })
            : Response.json(routes[path] ?? {})
        }
        if (how === "refuses") throw new TypeError("fetch failed")
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason)
          )
        )
      }
    )
  }

  async function timed<T>(work: Promise<T>) {
    // AbortSignal.timeout's timer doesn't hold the process open. In production
    // the request in flight does; here nothing would, and Node 20's runner
    // calls the test abandoned before the timeout fires.
    const holdOpen = setInterval(() => {}, 1000)
    const start = Date.now()
    try {
      const result = await work
      return { result, ms: Date.now() - start }
    } finally {
      clearInterval(holdOpen)
    }
  }

  it("still answers quickly when Redis refuses connections", async () => {
    redisFails("refuses")
    const { result, ms } = await timed(tvdbProvider.getShow(series.id))
    assert.equal(result.name, "Game of Thrones")
    assert.ok(ms < 1000, `took ${ms}ms`)
  })

  it("gives up on a Redis that never answers", async () => {
    redisFails("hangs")
    const { result, ms } = await timed(tvdbProvider.getShow(series.id))
    assert.equal(result.name, "Game of Thrones")
    assert.ok(ms < 2500, `took ${ms}ms`)
  })
})
