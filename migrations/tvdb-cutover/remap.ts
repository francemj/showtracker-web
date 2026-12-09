/**
 * Moves every show from TMDB to TVDB, renumbering watch progress where the two
 * catalogues disagree. Two steps, run from a machine with a direct database
 * connection (see migrations/tvdb-cutover/README.md):
 *
 *   plan  <dir> [overrides.json]   read-only; writes plan.json and report.md
 *   apply <dir>/plan.json          one transaction, no TVDB calls
 *
 * overrides.json maps our show id to a TVDB series id, for shows the plan
 * couldn't find or found wrongly.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { and, eq, inArray, sql } from "drizzle-orm"

import { db } from "../../server/lib/db"
import { columnsFrom } from "../../server/lib/catalog"
import {
  episodes,
  shows,
  userShows,
  watchProgress,
} from "../../packages/shared/schema"
import type {
  ProviderEpisode,
  ProviderShow,
} from "../../server/lib/providers/types"
import {
  findSeriesByImdbId,
  tvdbProvider,
} from "../../server/lib/providers/tvdb"
import { keyOf, matchEpisodes, renumber, type Episode, type How } from "./match"

interface PlannedShow {
  showId: string
  ourName: string
  tvdbId: number
  foundBy: "imdb" | "name-and-year" | "override"
  show: ProviderShow
  /** Regular seasons only, as the episodes table holds them. */
  episodes: ProviderEpisode[]
  /** Our "season:episode" to TVDB's; after the first, halves of a split episode. */
  mapping: Record<string, [number, number][]>
  unresolved: string[]
}

interface Plan {
  createdAt: string
  planned: PlannedShow[]
  unmatched: { showId: string; name: string; firstAirDate: string | null }[]
  /** Shows nobody tracks: search results, deleted rather than remapped. */
  unreferenced: string[]
}

const toEpisode = (e: ProviderEpisode): Episode => ({
  season: e.seasonNumber,
  episode: e.episodeNumber,
  name: e.name,
  airDate: e.airDate,
})

async function allEpisodes(tvdbId: number): Promise<ProviderEpisode[]> {
  const show = await tvdbProvider.getShow(tvdbId)
  const seasons = await Promise.all(
    Array.from({ length: (show.numberOfSeasons ?? 0) + 1 }, (_, n) =>
      tvdbProvider.getSeason(tvdbId, n)
    )
  )
  return seasons.flatMap((s) => s.episodes)
}

async function findTvdbId(row: {
  imdbId: string | null
  name: string
  firstAirDate: string | null
}): Promise<{ id: number; by: "imdb" | "name-and-year" } | null> {
  if (row.imdbId) {
    const id = await findSeriesByImdbId(row.imdbId)
    if (id) return { id, by: "imdb" }
  }
  const year = row.firstAirDate?.slice(0, 4)
  if (!year) return null
  const { results } = await tvdbProvider.searchShows(row.name)
  const sameYear = results.filter((r) => r.firstAirDate?.startsWith(year))
  return sameYear.length === 1
    ? { id: sameYear[0].providerId, by: "name-and-year" }
    : null
}

async function inBatches<T, R>(
  items: T[],
  size: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(work))))
    process.stderr.write(
      `  ${Math.min(i + size, items.length)}/${items.length}\r`
    )
  }
  process.stderr.write("\n")
  return out
}

async function referencedShowIds(): Promise<Set<string>> {
  const rows = await db.execute<{ show_id: string }>(sql`
    SELECT show_id FROM user_shows
    UNION SELECT show_id FROM watch_progress`)
  return new Set(Array.from(rows, (r) => r.show_id))
}

async function plan(dir: string, overridesPath?: string) {
  const overrides: Record<string, number> = overridesPath
    ? JSON.parse(readFileSync(overridesPath, "utf8"))
    : {}
  const rows = await db
    .select({
      id: shows.id,
      name: shows.name,
      imdbId: shows.imdbId,
      firstAirDate: shows.firstAirDate,
    })
    .from(shows)
    .where(eq(shows.provider, "tmdb"))
  const referenced = await referencedShowIds()
  const tracked = rows.filter((r) => referenced.has(r.id))

  const today = new Date().toISOString().slice(0, 10)
  const planned: PlannedShow[] = []
  const unmatched: Plan["unmatched"] = []
  const notes: string[] = []

  console.error(`Planning ${tracked.length} tracked shows`)
  await inBatches(tracked, 4, async (row) => {
    const found = overrides[row.id]
      ? { id: overrides[row.id], by: "override" as const }
      : await findTvdbId(row)
    if (!found) {
      unmatched.push({
        showId: row.id,
        name: row.name,
        firstAirDate: row.firstAirDate,
      })
      return
    }

    const [show, targets, stored, progress, status] = await Promise.all([
      tvdbProvider.getShow(found.id),
      allEpisodes(found.id),
      db
        .select({
          season: episodes.seasonNumber,
          episode: episodes.episodeNumber,
          name: episodes.name,
          airDate: episodes.airDate,
        })
        .from(episodes)
        .where(eq(episodes.showId, row.id)),
      db
        .select({
          season: watchProgress.seasonNumber,
          episode: watchProgress.episodeNumber,
          watched: watchProgress.watched,
        })
        .from(watchProgress)
        .where(eq(watchProgress.showId, row.id)),
      db
        .select({ status: userShows.status })
        .from(userShows)
        .where(eq(userShows.showId, row.id)),
    ])

    const matches = matchEpisodes(progress, stored, targets.map(toEpisode))
    const mapping: PlannedShow["mapping"] = {}
    const counts: Partial<Record<How, number>> = {}
    let splitHalves = 0
    matches.forEach((m, key) => {
      mapping[key] = [m, ...(m.also ?? [])].map((t) => [t.season, t.episode])
      counts[m.how] = (counts[m.how] ?? 0) + 1
      splitHalves += m.also?.length ?? 0
    })
    const unresolved = Array.from(
      new Set(progress.map((p) => keyOf(p.season, p.episode)))
    ).filter((key) => !matches.has(key))

    planned.push({
      showId: row.id,
      ourName: row.name,
      tvdbId: found.id,
      foundBy: found.by,
      show,
      episodes: targets.filter((e) => e.seasonNumber > 0),
      mapping,
      unresolved,
    })

    // What the user will see change: aired regular episodes not watched
    // before versus after, which is what moves a show between lists.
    const watchedAfter = new Set(
      progress
        .filter((p) => p.watched)
        .map((p) => {
          const m = matches.get(keyOf(p.season, p.episode))
          return m
            ? [m, ...(m.also ?? [])].map((t) => keyOf(t.season, t.episode))
            : [keyOf(p.season, p.episode)]
        })
        .flat()
    )
    const airedUnwatched = targets.filter(
      (e) =>
        e.seasonNumber > 0 &&
        e.airDate &&
        e.airDate <= today &&
        !watchedAfter.has(keyOf(e.seasonNumber, e.episodeNumber))
    )
    const moved = Object.entries(counts)
      .filter(([how]) => how !== "same")
      .map(([how, n]) => `${n} by ${how}`)
    if (splitHalves) moved.push(`${splitHalves} split halves marked watched`)
    const flags = [
      found.by !== "imdb" ? `found by ${found.by}` : null,
      show.name !== row.name ? `TVDB calls it "${show.name}"` : null,
      moved.length ? `progress moved: ${moved.join(", ")}` : null,
      unresolved.length
        ? `${unresolved.length} unplaced (kept as-is): ${unresolved.join(" ")}`
        : null,
      ["completed", "caught_up"].includes(status[0]?.status ?? "") &&
      airedUnwatched.length
        ? `${status[0]?.status}, but ${airedUnwatched.length} aired episodes now unwatched: ${airedUnwatched
            .slice(0, 6)
            .map((e) => `S${e.seasonNumber}E${e.episodeNumber}`)
            .join(" ")}${airedUnwatched.length > 6 ? " ..." : ""}`
        : null,
    ].filter(Boolean)
    if (flags.length) {
      notes.push(
        `- **${row.name}** (${row.id}, TVDB ${found.id})\n${flags
          .map((f) => `  - ${f}`)
          .join("\n")}`
      )
    }
  })

  // Two of our shows on one TVDB series can't both take its id.
  const byTvdb = new Map<number, PlannedShow[]>()
  for (const p of planned) {
    byTvdb.set(p.tvdbId, [...(byTvdb.get(p.tvdbId) ?? []), p])
  }
  const collisions = Array.from(byTvdb.values()).filter((g) => g.length > 1)

  const result: Plan = {
    createdAt: new Date().toISOString(),
    planned: planned.sort((a, b) => a.ourName.localeCompare(b.ourName)),
    unmatched,
    unreferenced: rows.filter((r) => !referenced.has(r.id)).map((r) => r.id),
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "plan.json"), JSON.stringify(result))

  const progressTotals: Record<string, number> = {}
  for (const p of planned) {
    for (const [key, [[s, e], ...halves]] of Object.entries(p.mapping)) {
      const how = keyOf(s, e) === key ? "kept" : "moved"
      progressTotals[how] = (progressTotals[how] ?? 0) + 1
      progressTotals.halves = (progressTotals.halves ?? 0) + halves.length
    }
    progressTotals.unplaced =
      (progressTotals.unplaced ?? 0) + p.unresolved.length
  }

  const report = [
    `# TVDB remap plan`,
    ``,
    `Planned ${result.createdAt}.`,
    ``,
    `| | Count |`,
    `|---|---|`,
    `| Tracked shows matched | ${planned.length} of ${tracked.length} |`,
    `| Found by IMDb id | ${planned.filter((p) => p.foundBy === "imdb").length} |`,
    `| Found by name and year | ${planned.filter((p) => p.foundBy === "name-and-year").length} |`,
    `| From overrides | ${planned.filter((p) => p.foundBy === "override").length} |`,
    `| Not found | ${unmatched.length} |`,
    `| Untracked search results (deleted) | ${result.unreferenced.length} |`,
    `| Episodes with progress, same numbers | ${progressTotals.kept ?? 0} |`,
    `| Episodes with progress, renumbered | ${progressTotals.moved ?? 0} |`,
    `| Episodes with progress, unplaced | ${progressTotals.unplaced ?? 0} |`,
    `| Split halves marked watched | ${progressTotals.halves ?? 0} |`,
    ``,
    unmatched.length
      ? `## Not found on TVDB\n\nAdd these to an overrides file as \`{ "<our id>": <tvdb id> }\` and plan again.\n\n${unmatched
          .map(
            (u) =>
              `- **${u.name}** (${u.firstAirDate ?? "no date"}): \`${u.showId}\``
          )
          .join("\n")}\n`
      : "",
    collisions.length
      ? `## Two shows on one TVDB series\n\n${collisions
          .map(
            (g) =>
              `- TVDB ${g[0].tvdbId}: ${g.map((p) => `${p.ourName} (\`${p.showId}\`)`).join(", ")}`
          )
          .join("\n")}\n`
      : "",
    `## Worth a look\n\n${notes.sort().join("\n") || "Nothing: every show matched by IMDb id with progress unchanged."}`,
  ].join("\n")
  writeFileSync(join(dir, "report.md"), report)
  console.error(`Wrote ${join(dir, "plan.json")} and report.md`)
}

async function apply(planPath: string) {
  const { planned, unmatched, unreferenced }: Plan = JSON.parse(
    readFileSync(planPath, "utf8")
  )
  if (unmatched.length) {
    throw new Error(
      `${unmatched.length} tracked shows have no TVDB match; resolve them with overrides first`
    )
  }
  const ids = new Set(planned.map((p) => p.tvdbId))
  if (ids.size !== planned.length) {
    throw new Error("Two shows map to one TVDB series; resolve that first")
  }

  await db.transaction(async (tx) => {
    for (const p of planned) {
      await tx
        .update(shows)
        .set({
          provider: tvdbProvider.name,
          providerId: p.tvdbId,
          ...columnsFrom(p.show),
        })
        .where(and(eq(shows.id, p.showId), eq(shows.provider, "tmdb")))

      await tx.delete(episodes).where(eq(episodes.showId, p.showId))
      for (let i = 0; i < p.episodes.length; i += 500) {
        await tx.insert(episodes).values(
          p.episodes.slice(i, i + 500).map((e) => ({
            showId: p.showId,
            seasonNumber: e.seasonNumber,
            episodeNumber: e.episodeNumber,
            name: e.name,
            overview: e.overview,
            stillPath: e.stillPath,
            airDate: e.airDate,
            runtime: e.runtime,
          }))
        )
      }

      // Read now, not at planning time: anything watched since is carried too.
      const rows = await tx
        .select()
        .from(watchProgress)
        .where(eq(watchProgress.showId, p.showId))
      const matches = new Map(
        Object.entries(p.mapping).map(([key, [[season, episode], ...also]]) => [
          key,
          {
            season,
            episode,
            how: "same" as How,
            also: also.map(([s, e]) => ({ season: s, episode: e })),
          },
        ])
      )
      const next = renumber(
        rows.map((r) => ({
          userId: r.userId,
          season: r.seasonNumber,
          episode: r.episodeNumber,
          watched: r.watched,
          watchedAt: r.watchedAt,
        })),
        matches
      )
      await tx.delete(watchProgress).where(eq(watchProgress.showId, p.showId))
      if (next.length) {
        await tx.insert(watchProgress).values(
          next.map((r) => ({
            userId: r.userId,
            showId: p.showId,
            seasonNumber: r.season,
            episodeNumber: r.episode,
            watched: r.watched,
            watchedAt: r.watchedAt,
          }))
        )
      }
    }

    if (unreferenced.length) {
      // Only if still untracked: someone may have added one since planning.
      await tx
        .delete(shows)
        .where(
          and(
            inArray(shows.id, unreferenced),
            eq(shows.provider, "tmdb"),
            sql`NOT EXISTS (SELECT 1 FROM user_shows u WHERE u.show_id = ${shows.id})`,
            sql`NOT EXISTS (SELECT 1 FROM watch_progress w WHERE w.show_id = ${shows.id})`
          )
        )
    }

    const [{ left }] = await tx
      .select({ left: sql<number>`count(*)::int` })
      .from(shows)
      .where(eq(shows.provider, "tmdb"))
    if (left > 0) {
      throw new Error(
        `${left} shows are still on TMDB (added since planning?); nothing was changed`
      )
    }
  })
  console.error(`Moved ${planned.length} shows to TVDB`)
}

const [command, ...args] = process.argv.slice(2)
const run =
  command === "plan"
    ? plan(args[0], args[1])
    : command === "apply"
      ? apply(args[0])
      : Promise.reject(
          new Error(
            "usage: remap.ts plan <dir> [overrides] | apply <plan.json>"
          )
        )
run.then(
  () => process.exit(0),
  (error) => {
    console.error(error)
    process.exit(1)
  }
)
