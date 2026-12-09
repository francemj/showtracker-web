import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

import { parseCsv } from "./csv"
import { EncryptedZipError, parseImport, type ImportedShow } from "./index"

/**
 * The fixtures are synthetic: shaped like each service's export, with real
 * catalogue ids for well-known shows and made-up everything else.
 */
const FIXTURES = join(__dirname, "fixtures")

const upload = (path: string) => ({
  name: path.split("/").pop()!,
  size: statSync(path).size,
  data: async () => {
    const bytes = readFileSync(path)
    return bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer
  },
})

const folder = (name: string) =>
  readdirSync(join(FIXTURES, name)).map((file) =>
    upload(join(FIXTURES, name, file))
  )

const summary = (shows: ImportedShow[]) =>
  shows.map((s) => ({
    name: s.name,
    tvdbId: s.tvdbId,
    imdbId: s.imdbId,
    year: s.year,
    listing: s.listing,
    episodes: s.episodes.map(
      (e) =>
        `${e.season}x${e.episode} ${e.watchedAt}${e.title ? ` ${e.title}` : ""}`
    ),
  }))

describe("Trakt export", () => {
  const expected = [
    {
      name: "Breaking Bad",
      tvdbId: 81189,
      imdbId: "tt0903747",
      year: 2008,
      listing: null,
      // Watched twice: the later play. E03 is only in watched-shows.
      episodes: [
        "1x1 2024-03-01T21:10:00.000Z Pilot",
        "1x2 2024-01-06T20:00:00.000Z Cat's in the Bag...",
        "1x3 2024-01-07T20:00:00.000Z",
      ],
    },
    {
      name: "Harbour Lights",
      tvdbId: null,
      imdbId: "tt7654321",
      year: 2019,
      listing: null,
      episodes: ["1x1 2022-06-01T19:00:00.000Z First Light"],
    },
    {
      // Only a TMDB id, which is dropped: name and year are all that's left.
      name: "Northbound",
      tvdbId: null,
      imdbId: null,
      year: 2021,
      listing: null,
      episodes: ["2x3 2022-05-20T19:00:00.000Z The Quiet Part"],
    },
    {
      name: "Severance",
      tvdbId: 371980,
      imdbId: "tt11280740",
      year: 2022,
      listing: "want_to_watch",
      episodes: [],
    },
    {
      name: "The Office",
      tvdbId: 73244,
      imdbId: "tt0386676",
      year: 2005,
      listing: "stopped",
      episodes: ["2x1 2021-02-14T21:00:00.000Z The Dundies"],
    },
  ]

  it("reads history, progress, watchlist and dropped shows from the files", async () => {
    // Not read: the movie, the rating, the custom list and the collection.
    assert.deepEqual(
      summary(await parseImport("trakt", folder("trakt"))),
      expected
    )
  })

  it("reads the same from the ZIP Trakt sends", async () => {
    const shows = await parseImport("trakt", [
      upload(join(FIXTURES, "trakt-export.zip")),
    ])
    assert.deepEqual(summary(shows), expected)
  })

  it("never passes TMDB ids on", async () => {
    const shows = await parseImport("trakt", folder("trakt"))
    assert.ok(!JSON.stringify(shows).includes("tmdb"))
  })

  it("names a file that isn't JSON", async () => {
    await assert.rejects(
      parseImport("trakt", [
        { name: "notes.txt", size: 4, data: async () => new ArrayBuffer(4) },
      ]),
      /notes.txt isn't a .zip or .json file/
    )
  })

  it("refuses a file over the size limit before reading it", async () => {
    await assert.rejects(
      parseImport("trakt", [
        {
          name: "history.json",
          size: 200 * 1024 * 1024,
          data: () => assert.fail("read an oversized file"),
        },
      ]),
      /larger than 100 MB/
    )
  })
})

describe("TV Time export", () => {
  it("reads tracking records and the older per-table files together", async () => {
    assert.deepEqual(summary(await parseImport("tvtime", folder("tvtime"))), [
      {
        name: "Game of Thrones",
        tvdbId: 121361,
        imdbId: null,
        year: null,
        listing: "want_to_watch",
        // 1x1 was rewatched; 1x3 and the special come from seen_episode,
        // joined to the show by name.
        episodes: [
          "0x1 2025-06-05T20:00:00Z",
          "1x1 2025-06-10T20:00:00Z",
          "1x2 2025-06-02T20:00:00Z",
          "1x3 2025-06-04T20:00:00Z",
        ],
      },
      {
        // No id anywhere in the export, so only the name to go on.
        name: "Love, Death & Robots",
        tvdbId: null,
        imdbId: null,
        year: null,
        listing: null,
        episodes: ["1x1 2025-06-06T20:00:00Z"],
      },
      {
        name: "Severance",
        tvdbId: 371980,
        imdbId: null,
        year: null,
        listing: "want_to_watch",
        episodes: [],
      },
      {
        // Archived in TV Time; its watch row has only s_no and ep_no.
        name: "The Office",
        tvdbId: 73244,
        imdbId: null,
        year: null,
        listing: "stopped",
        episodes: ["2x1 2025-06-03T21:00:00Z"],
      },
    ])
  })

  it("says so when the ZIP is still password-protected", async () => {
    await assert.rejects(
      parseImport("tvtime", [upload(join(FIXTURES, "tvtime-locked.zip"))]),
      EncryptedZipError
    )
  })
})

describe("parseCsv", () => {
  it("keeps quoted commas, quotes and newlines inside a field", () => {
    assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi""\nthere"\r\n'), [
      { a: "x, y", b: 'say "hi"\nthere' },
    ])
  })
})
