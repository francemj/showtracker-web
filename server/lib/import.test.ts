import "../env-config"

import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  it,
  mock,
} from "node:test"
import assert from "node:assert/strict"
import { and, eq, inArray } from "drizzle-orm"

import { db } from "./db"
import {
  shows,
  users,
  userShows,
  watchProgress,
} from "../../packages/shared/schema"
import type { ProviderEpisode } from "./providers"
import type { ImportedEpisode } from "../../packages/shared/import/history"

/**
 * History import: episode planning is pure; matching and applying need a
 * Postgres with database-schema.sql applied, like the auth suite. TVDB is
 * stubbed at fetch, and Redis answers 503, so every lookup is a cache miss.
 */

process.env.TVDB_API_KEY ??= "test-key"
process.env.UPSTASH_REDIS_REST_URL ??= "https://redis.invalid"
process.env.UPSTASH_REDIS_REST_TOKEN ??= "test-token"

let importer: typeof import("./import")

before(async () => {
  importer = await import("./import")
})

const TVDB = "https://api4.thetvdb.com/v4"
// Series ids well clear of real TVDB ids, unique to this run.
const base = 900_000_000 + Math.floor(Math.random() * 1_000_000) * 10
let upstream: Record<string, unknown> = {}

beforeEach(() => {
  upstream = {}
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString()
    if (!url.startsWith(TVDB)) {
      return Response.json({ error: "unavailable" }, { status: 503 })
    }
    const path = url.slice(TVDB.length)
    if (path === "/login") return Response.json({ data: { token: "t" } })
    return path in upstream
      ? Response.json(upstream[path])
      : Response.json({}, { status: 404 })
  })
  mock.method(console, "error", () => {})
  mock.method(console, "log", () => {})
})

afterEach(() => {
  mock.restoreAll()
})

type Ep = [season: number, episode: number, aired: string | null, name?: string]

function serveSeries(
  id: number,
  name: string,
  status: "Ended" | "Continuing",
  eps: Ep[],
  imdbId?: string
) {
  upstream[`/series/${id}/extended?meta=translations`] = {
    data: {
      id,
      name,
      firstAired: "2020-01-05",
      status: { name: status },
      remoteIds: imdbId ? [{ id: imdbId, sourceName: "IMDB" }] : [],
      seasons: Array.from(new Set(eps.map(([s]) => s))).map((number) => ({
        number,
        type: { type: "official" },
      })),
    },
  }
  upstream[`/series/${id}/episodes/default/eng?page=0`] = {
    data: {
      episodes: eps.map(([seasonNumber, number, aired, epName]) => ({
        seasonNumber,
        number,
        aired,
        name: epName ?? `Episode ${number}`,
      })),
    },
    links: { next: null },
  }
}

const target = (
  season: number,
  episode: number,
  airDate: string | null,
  name: string | null = `Episode ${episode}`
): ProviderEpisode => ({
  seasonNumber: season,
  episodeNumber: episode,
  airDate,
  name,
  overview: null,
  stillPath: null,
  runtime: null,
  airsBeforeSeason: null,
  airsBeforeEpisode: null,
  airsAfterSeason: null,
})

const watch = (
  season: number,
  episode: number,
  watchedAt = "2024-01-01T20:00:00Z",
  title: string | null = null
): ImportedEpisode => ({ season, episode, title, watchedAt })

describe("planEpisodes", () => {
  const now = new Date("2025-01-01T00:00:00Z")
  const plan = (imported: ImportedEpisode[], targets: ProviderEpisode[]) => {
    const result = importer.planEpisodes(imported, targets, now)
    return {
      ...result,
      rows: result.rows.map(
        (r) => `${r.season}x${r.episode} ${r.watchedAt.toISOString()}`
      ),
    }
  }

  it("takes numbers as they are when the source has no titles", () => {
    assert.deepEqual(
      plan(
        [watch(1, 1), watch(1, 2)],
        [target(1, 1, "2020-01-01"), target(1, 2, "2020-01-08")]
      ),
      {
        rows: ["1x1 2024-01-01T20:00:00.000Z", "1x2 2024-01-01T20:00:00.000Z"],
        unplaced: 0,
        notAired: 0,
      }
    )
  })

  it("follows the title when the source numbers an episode differently", () => {
    // Trakt counts the pilot as 1x1; TVDB puts it in specials.
    assert.deepEqual(
      plan(
        [watch(1, 1, "2024-01-01T20:00:00Z", "Pilot")],
        [target(0, 1, "2020-01-01", "Pilot"), target(1, 1, "2020-01-08", "Two")]
      ).rows,
      ["0x1 2024-01-01T20:00:00.000Z"]
    )
  })

  it("counts episodes the catalogue doesn't have, and skips unaired ones", () => {
    const result = plan(
      [watch(1, 1), watch(1, 2), watch(9, 9)],
      [target(1, 1, "2020-01-01"), target(1, 2, "2025-06-01")]
    )
    assert.deepEqual(result, {
      rows: ["1x1 2024-01-01T20:00:00.000Z"],
      unplaced: 1,
      notAired: 1,
    })
  })

  it("takes an undated episode on the source's word", () => {
    assert.equal(plan([watch(0, 3)], [target(0, 3, null)]).rows.length, 1)
  })

  it("keeps a watch time in the future to now", () => {
    assert.deepEqual(
      plan([watch(1, 1, "2030-01-01T00:00:00Z")], [target(1, 1, "2020-01-01")])
        .rows,
      ["1x1 2025-01-01T00:00:00.000Z"]
    )
  })
})

describe("import against the database", () => {
  let userId: string
  const createdShows: string[] = []

  before(async () => {
    const [user] = await db
      .insert(users)
      .values({ email: `import-test-${Date.now()}@example.invalid` })
      .returning({ id: users.id })
    userId = user.id
  })

  after(async () => {
    await db.delete(users).where(eq(users.id, userId))
    if (createdShows.length) {
      await db.delete(shows).where(inArray(shows.id, createdShows))
    }
  })

  const deadline = () => Date.now() + 10_000

  async function match(
    items: {
      ref: string
      name: string
      year?: number
      tvdbId?: number
      imdbId?: string
    }[]
  ) {
    const result = await importer.matchShows(
      items.map((i) => ({
        ref: i.ref,
        name: i.name,
        year: i.year ?? null,
        tvdbId: i.tvdbId ?? null,
        imdbId: i.imdbId ?? null,
      })),
      deadline()
    )
    createdShows.push(...result.matched.map((m) => m.showId))
    return result
  }

  async function progress(showId: string) {
    const rows = await db
      .select({
        season: watchProgress.seasonNumber,
        episode: watchProgress.episodeNumber,
        watched: watchProgress.watched,
        watchedAt: watchProgress.watchedAt,
      })
      .from(watchProgress)
      .where(
        and(eq(watchProgress.userId, userId), eq(watchProgress.showId, showId))
      )
    return rows
      .map(
        (r) => `${r.season}x${r.episode} ${r.watched ? "watched" : "unwatched"}`
      )
      .sort()
  }

  async function status(showId: string) {
    const [row] = await db
      .select({ status: userShows.status })
      .from(userShows)
      .where(and(eq(userShows.userId, userId), eq(userShows.showId, showId)))
    return row?.status ?? null
  }

  const apply = (
    showId: string,
    episodes: ImportedEpisode[],
    listing: "want_to_watch" | "stopped" | null = null
  ) => importer.applyShows(userId, [{ showId, listing, episodes }], deadline())

  it("matches by TVDB id, then IMDb id, then name and a single same-year result", async () => {
    serveSeries(base + 1, "By Id", "Ended", [[1, 1, "2020-01-05"]])
    serveSeries(base + 2, "By Imdb", "Ended", [[1, 1, "2020-01-05"]])
    serveSeries(base + 3, "By Name", "Ended", [[1, 1, "2020-01-05"]])
    upstream["/search/remoteid/tt9900001"] = {
      data: [{ series: { id: base + 2 } }],
    }
    upstream["/search?query=By+Name&type=series&limit=20&offset=0"] = {
      data: [
        {
          tvdb_id: String(base + 3),
          name: "By Name",
          first_air_time: "2020-01-05",
        },
        { tvdb_id: "1", name: "By Name (1998)", first_air_time: "1998-03-01" },
      ],
    }
    upstream["/search?query=Ambiguous&type=series&limit=20&offset=0"] = {
      data: [
        { tvdb_id: "2", name: "Ambiguous", first_air_time: "2020-01-01" },
        { tvdb_id: "3", name: "Ambiguous", first_air_time: "2020-09-01" },
      ],
    }

    const result = await match([
      { ref: "a", name: "By Id", tvdbId: base + 1 },
      // A dead TVDB id still has its IMDb id to fall back on.
      { ref: "b", name: "By Imdb", tvdbId: base + 9, imdbId: "tt9900001" },
      { ref: "c", name: "By Name", year: 2020 },
      { ref: "d", name: "Ambiguous", year: 2020 },
      { ref: "e", name: "No Year" },
    ])

    assert.deepEqual(
      result.matched.map((m) => `${m.ref} ${m.name} ${m.by}`).sort(),
      ["a By Id tvdb", "b By Imdb imdb", "c By Name name-and-year"]
    )
    assert.deepEqual(result.unmatched.sort(), ["d", "e"])
    assert.deepEqual(result.failed, [])
    assert.deepEqual(result.pending, [])
  })

  it("hands back what it didn't reach once the budget is spent", async () => {
    const result = await importer.matchShows(
      [
        {
          ref: "late",
          name: "Late",
          year: null,
          tvdbId: base + 1,
          imdbId: null,
        },
      ],
      Date.now() - 1
    )
    assert.deepEqual(result.pending, ["late"])
  })

  it("adds history, derives the status, and changes nothing when run again", async () => {
    serveSeries(base + 10, "Finished", "Ended", [
      [1, 1, "2020-01-05"],
      [1, 2, "2020-01-12"],
    ])
    const [{ showId }] = (
      await match([{ ref: "f", name: "Finished", tvdbId: base + 10 }])
    ).matched
    const history = [watch(1, 1), watch(1, 2)]

    const first = await apply(showId, history)
    assert.deepEqual(first.applied[0], {
      showId,
      added: 2,
      alreadyHad: 0,
      unplaced: 0,
      notAired: 0,
      status: "completed",
    })

    const again = await apply(showId, history)
    assert.equal(again.applied[0].added, 0)
    assert.equal(again.applied[0].alreadyHad, 2)
    assert.deepEqual(await progress(showId), ["1x1 watched", "1x2 watched"])
    assert.equal(await status(showId), "completed")
  })

  it("never overwrites progress the user already has, watched or not", async () => {
    serveSeries(base + 20, "Local Wins", "Continuing", [
      [1, 1, "2020-01-05"],
      [1, 2, "2020-01-12"],
      [1, 3, "2020-01-19"],
    ])
    const [{ showId }] = (
      await match([{ ref: "l", name: "Local Wins", tvdbId: base + 20 }])
    ).matched
    await db.insert(userShows).values({ userId, showId, status: "watching" })
    await db.insert(watchProgress).values([
      {
        userId,
        showId,
        seasonNumber: 1,
        episodeNumber: 1,
        watched: true,
        watchedAt: new Date(),
      },
      { userId, showId, seasonNumber: 1, episodeNumber: 2, watched: false },
    ])

    const firstWatch = () =>
      db
        .select({ watchedAt: watchProgress.watchedAt })
        .from(watchProgress)
        .where(
          and(
            eq(watchProgress.userId, userId),
            eq(watchProgress.showId, showId),
            eq(watchProgress.episodeNumber, 1)
          )
        )
    const before = await firstWatch()

    const result = await apply(showId, [watch(1, 1), watch(1, 2), watch(1, 3)])

    assert.equal(result.applied[0].added, 1)
    assert.deepEqual(await progress(showId), [
      "1x1 watched",
      "1x2 unwatched",
      "1x3 watched",
    ])
    assert.deepEqual(await firstWatch(), before)
    assert.equal(await status(showId), "watching")
  })

  it("lands shows in the statuses the app would give them", async () => {
    serveSeries(base + 30, "Running", "Continuing", [
      [1, 1, "2020-01-05"],
      [1, 2, "2020-01-12"],
    ])
    serveSeries(base + 31, "Partway", "Ended", [
      [1, 1, "2020-01-05"],
      [1, 2, "2020-01-12"],
    ])
    serveSeries(base + 32, "Dropped", "Ended", [
      [1, 1, "2020-01-05"],
      [1, 2, "2020-01-12"],
    ])
    serveSeries(base + 33, "Listed", "Continuing", [[1, 1, "2020-01-05"]])
    serveSeries(base + 34, "Dropped Unseen", "Ended", [[1, 1, "2020-01-05"]])
    serveSeries(base + 35, "Stopped Here", "Ended", [
      [1, 1, "2020-01-05"],
      [1, 2, "2020-01-12"],
    ])
    const { matched } = await match(
      [30, 31, 32, 33, 34, 35].map((n) => ({
        ref: String(n),
        name: String(n),
        tvdbId: base + n,
      }))
    )
    const id = (n: number) => matched.find((m) => m.ref === String(n))!.showId
    await db
      .insert(userShows)
      .values({ userId, showId: id(35), status: "stopped" })

    await importer.applyShows(
      userId,
      [
        { showId: id(30), listing: null, episodes: [watch(1, 1), watch(1, 2)] },
        { showId: id(31), listing: "want_to_watch", episodes: [watch(1, 1)] },
        { showId: id(32), listing: "stopped", episodes: [watch(1, 1)] },
        { showId: id(33), listing: "want_to_watch", episodes: [] },
        { showId: id(34), listing: "stopped", episodes: [] },
        { showId: id(35), listing: null, episodes: [watch(1, 1), watch(1, 2)] },
      ],
      deadline()
    )

    assert.equal(await status(id(30)), "caught_up")
    assert.equal(await status(id(31)), "watching")
    assert.equal(await status(id(32)), "stopped")
    assert.equal(await status(id(33)), "want_to_watch")
    assert.equal(await status(id(34)), null)
    // Stopped here first: the import adds history but doesn't resume it.
    assert.equal(await status(id(35)), "stopped")
    assert.deepEqual(await progress(id(35)), ["1x1 watched", "1x2 watched"])
  })
})
