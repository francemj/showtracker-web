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
import { eq, inArray } from "drizzle-orm"

import { db } from "./db"
import { shows } from "../../packages/shared/schema"
import type { ProviderShow } from "./providers"

/**
 * The boundary between our show ids and the provider's. Needs a Postgres with
 * database-schema.sql applied, like the auth suite. The provider is stubbed
 * at fetch, so nothing here reaches TVDB.
 */

process.env.TVDB_API_KEY ??= "test-key"
process.env.UPSTASH_REDIS_REST_URL ??= "https://redis.invalid"
process.env.UPSTASH_REDIS_REST_TOKEN ??= "test-token"

let catalog: typeof import("./catalog")

before(async () => {
  catalog = await import("./catalog")
})

// Provider ids well clear of real TVDB ids, unique to this run.
const base = 900_000_000 + Math.floor(Math.random() * 1_000_000) * 10
const created: string[] = []

after(async () => {
  if (created.length) await db.delete(shows).where(inArray(shows.id, created))
})

const TVDB = "https://api4.thetvdb.com/v4"
let upstream: Record<string, unknown> = {}
let upstreamUrls: string[] = []

beforeEach(() => {
  upstream = {}
  upstreamUrls = []
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString()
    if (!url.startsWith(TVDB)) {
      // Redis: answered, not thrown, so Upstash fails fast instead of retrying.
      return Response.json({ error: "unavailable" }, { status: 503 })
    }
    const path = url.slice(TVDB.length)
    if (path === "/login") return Response.json({ data: { token: "t" } })
    upstreamUrls.push(url)
    return path in upstream
      ? Response.json(upstream[path])
      : Response.json({}, { status: 404 })
  })
  mock.method(console, "error", () => {})
})

afterEach(() => {
  mock.restoreAll()
})

function searchResult(providerId: number, name: string): ProviderShow {
  return {
    providerId,
    imdbId: null,
    name,
    overview: null,
    posterPath: `/${providerId}.jpg`,
    backdropPath: null,
    firstAirDate: "2020-01-01",
    voteAverage: "7.5",
    numberOfSeasons: null,
    numberOfEpisodes: null,
    status: null,
    genres: [],
    raw: { id: providerId },
  }
}

async function record(...found: ProviderShow[]) {
  const ids = await catalog.recordShows(found)
  created.push(...Array.from(ids.values()))
  return ids
}

async function row(id: string) {
  const [found] = await db.select().from(shows).where(eq(shows.id, id))
  return found
}

describe("recordShows", () => {
  it("gives each new show one of our ids, and the same id every time", async () => {
    const first = await record(searchResult(base + 1, "A"))
    const again = await record(searchResult(base + 1, "A"))

    const id = first.get(base + 1)!
    assert.match(id, /^[0-9a-f-]{36}$/)
    assert.equal(again.get(base + 1), id)
    assert.equal((await row(id)).provider, "tvdb")
  })

  it("does not let a partial search result overwrite a refreshed row", async () => {
    const id = (await record(searchResult(base + 2, "B"))).get(base + 2)!
    await db
      .update(shows)
      .set({ status: "Ended", numberOfSeasons: 4 })
      .where(eq(shows.id, id))

    await record({ ...searchResult(base + 2, "B renamed in search") })

    const stored = await row(id)
    assert.equal(stored.status, "Ended")
    assert.equal(stored.numberOfSeasons, 4)
    assert.equal(stored.name, "B")
  })

  it("records a show once when a page lists it twice", async () => {
    const ids = await record(
      searchResult(base + 3, "C"),
      searchResult(base + 3, "C")
    )
    assert.equal(ids.size, 1)
  })
})

describe("resolveShowId", () => {
  it("accepts our own id", async () => {
    const id = (await record(searchResult(base + 4, "D"))).get(base + 4)!
    assert.equal(await catalog.resolveShowId(id), id)
  })

  it("returns null for an id we never issued", async () => {
    assert.equal(
      await catalog.resolveShowId("00000000-0000-4000-8000-000000000000"),
      null
    )
  })

  it("returns null for anything that is not an id", async () => {
    for (const raw of [
      "abc",
      "",
      "-5",
      "1.5",
      "12a",
      null,
      undefined,
      {},
      -5,
    ]) {
      assert.equal(await catalog.resolveShowId(raw), null, JSON.stringify(raw))
    }
  })

  it("does not treat the provider's id as a show id", async () => {
    // A show's provider id is data, never an address: even one we have
    // stored resolves to nothing, and nothing is fetched to find out.
    await record(searchResult(base + 5, "E"))
    upstream[`/series/${base + 6}/extended?meta=translations`] = {
      data: { id: base + 6, name: "F" },
    }

    for (const raw of [
      base + 5,
      String(base + 5),
      base + 6,
      String(base + 6),
    ]) {
      assert.equal(await catalog.resolveShowId(raw), null, String(raw))
    }
    assert.equal(upstreamUrls.length, 0)
  })
})

describe("metadataFor", () => {
  it("fetches with the provider's id, not ours", async () => {
    const id = (await record(searchResult(base + 8, "G"))).get(base + 8)!
    upstream[`/series/${base + 8}/extended?meta=translations`] = {
      data: { id: base + 8 },
    }
    upstream[`/series/${base + 8}/episodes/default/eng?page=0`] = {
      data: { episodes: [] },
    }

    await (await catalog.metadataFor(id)).getSeason(1)
    assert.ok(upstreamUrls.some((url) => url.includes(`/series/${base + 8}/`)))
    assert.ok(!upstreamUrls.some((url) => url.includes(id)))
  })

  it("refuses a show stored under another provider", async () => {
    const id = (await record(searchResult(base + 9, "H"))).get(base + 9)!
    await db.update(shows).set({ provider: "retired" }).where(eq(shows.id, id))

    await assert.rejects(catalog.metadataFor(id), /stored under retired/)
    assert.equal(upstreamUrls.length, 0)
  })
})

describe("refreshShow", () => {
  it("writes the provider's full details over a partial row", async () => {
    const id = (await record(searchResult(base + 10, "I"))).get(base + 10)!
    upstream[`/series/${base + 10}/extended?meta=translations`] = {
      data: {
        id: base + 10,
        name: "I",
        status: { name: "Continuing" },
        remoteIds: [{ id: "tt0000010", sourceName: "IMDB" }],
      },
    }
    upstream[`/series/${base + 10}/episodes/default/eng?page=0`] = {
      data: {
        episodes: [1, 2, 3].map((season) => ({
          seasonNumber: season,
          number: 1,
          aired: "2020-01-01",
        })),
      },
    }

    await catalog.refreshShow(id)

    const stored = await row(id)
    assert.equal(stored.status, "Returning Series")
    assert.equal(stored.numberOfSeasons, 3)
    assert.equal(stored.imdbId, "tt0000010")
  })
})
