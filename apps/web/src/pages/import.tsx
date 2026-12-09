import { useState } from "react"
import { Link } from "wouter"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { apiRequest, queryClient } from "@/lib/queryClient"
import {
  ACCEPTED_FILES,
  EncryptedZipError,
  parseImport,
  type ImportSource,
  type ImportedEpisode,
  type ImportedListing,
  type ImportedShow,
} from "@shared/import"

/**
 * Import from Trakt or TV Time. The export is read here, in the browser; the
 * server only ever sees shows and episode numbers. Matching and writing go in
 * small batches, each answered within the server's time budget, with whatever
 * it didn't reach sent again. Re-running an import is safe: the server only
 * fills gaps.
 */

interface Matched {
  ref: string
  showId: string
  name: string
  year: number | null
}

interface MatchResponse {
  matched: Matched[]
  unmatched: string[]
  failed: string[]
  pending: string[]
}

interface Applied {
  showId: string
  added: number
  alreadyHad: number
  unplaced: number
  notAired: number
}

interface ApplyResponse {
  applied: Applied[]
  failed: string[]
  pending: string[]
}

interface ApplyItem {
  showId: string
  name: string
  listing: ImportedListing
  episodes: ImportedEpisode[]
}

type Step =
  | { name: "choose"; error?: string }
  | { name: "working"; label: string; done: number; total: number }
  | {
      name: "preview"
      items: ApplyItem[]
      unmatched: string[]
    }
  | {
      name: "done"
      totals: Omit<Applied, "showId">
      shows: number
      failed: string[]
    }

const SOURCES: Record<
  ImportSource,
  { label: string; how: string; select: string }
> = {
  trakt: {
    label: "Trakt",
    how: "On trakt.tv, open Settings, then Data, and choose Export now. Trakt emails you a link to a ZIP file.",
    select: "Choose that ZIP, or the JSON files inside it.",
  },
  tvtime: {
    label: "TV Time",
    how: "Use the data export TV Time sent you. Its ZIP is password-protected, so extract it first with the password from TV Time's email.",
    select: "Choose all the CSV files from the extracted folder.",
  },
}

const MATCH_BATCH = 25
const APPLY_SHOWS = 10
const APPLY_EPISODES = 2000
const RETRIES = 3

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Retries a batch that failed in transit, waiting out the rate limiter. */
async function post<T>(url: string, body: unknown): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await (await apiRequest("POST", url, body)).json()) as T
    } catch (error) {
      const status = (error as { status?: number }).status
      if (attempt >= RETRIES || (status && status < 500 && status !== 429)) {
        throw error
      }
      await sleep(status === 429 ? 20_000 : 2_000 * attempt)
    }
  }
}

/**
 * Sends `items` through `send` in batches until every one has an answer.
 * Items the server didn't reach go round again; items it failed on get a
 * couple more tries before being given up on.
 */
async function drain<T, R extends { failed: string[]; pending: string[] }>(
  items: T[],
  key: (item: T) => string,
  batchOf: (queue: T[]) => T[],
  send: (batch: T[]) => Promise<R>,
  onResult: (result: R, answered: number) => void
): Promise<T[]> {
  const byKey = new Map(items.map((item) => [key(item), item]))
  const tries = new Map<string, number>()
  const givenUp: T[] = []
  let queue = [...items]
  while (queue.length) {
    const batch = batchOf(queue)
    queue = queue.slice(batch.length)
    const result = await send(batch)
    const retry: T[] = result.pending.map((k) => byKey.get(k)!)
    for (const k of result.failed) {
      const n = (tries.get(k) ?? 0) + 1
      tries.set(k, n)
      if (n < RETRIES) retry.push(byKey.get(k)!)
      else givenUp.push(byKey.get(k)!)
    }
    queue = [...retry, ...queue]
    onResult(result, items.length - queue.length)
  }
  return givenUp
}

/** One entry per show, for when two source entries turned out to be the same. */
function mergeByShow(shows: ImportedShow[], matched: Matched[]): ApplyItem[] {
  const refs = new Map(matched.map((m) => [m.ref, m]))
  const items = new Map<string, ApplyItem>()
  for (const show of shows) {
    const match = refs.get(show.ref)
    if (!match) continue
    const item = items.get(match.showId) ?? {
      showId: match.showId,
      name: match.year ? `${match.name} (${match.year})` : match.name,
      listing: null,
      episodes: [],
    }
    if (item.listing !== "stopped") item.listing = show.listing ?? item.listing
    const seen = new Set(item.episodes.map((e) => `${e.season}:${e.episode}`))
    item.episodes.push(
      ...show.episodes.filter((e) => !seen.has(`${e.season}:${e.episode}`))
    )
    items.set(match.showId, item)
  }
  // A dropped show with nothing watched has nothing to resume, so the server
  // leaves it out; the preview shouldn't promise it.
  return Array.from(items.values())
    .filter((item) => item.episodes.length || item.listing !== "stopped")
    .sort((a, b) => a.name.localeCompare(b.name))
}

function applyBatch(queue: ApplyItem[]): ApplyItem[] {
  const batch: ApplyItem[] = []
  let episodes = 0
  for (const item of queue) {
    if (
      batch.length === APPLY_SHOWS ||
      (batch.length && episodes + item.episodes.length > APPLY_EPISODES)
    ) {
      break
    }
    batch.push(item)
    episodes += item.episodes.length
  }
  return batch
}

const plural = (n: number, word: string) =>
  `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`

export default function Import() {
  const [source, setSource] = useState<ImportSource>("trakt")
  const [step, setStep] = useState<Step>({ name: "choose" })

  async function read(fileList: FileList | null) {
    if (!fileList?.length) return
    try {
      setStep({
        name: "working",
        label: "Reading your export",
        done: 0,
        total: 0,
      })
      const shows = await parseImport(
        source,
        Array.from(fileList).map((file) => ({
          name: file.name,
          size: file.size,
          data: () => file.arrayBuffer(),
        }))
      )
      if (!shows.length) {
        setStep({
          name: "choose",
          error: `No shows found. Check these are the files from your ${SOURCES[source].label} export.`,
        })
        return
      }
      await match(shows)
    } catch (error) {
      setStep({
        name: "choose",
        error:
          error instanceof EncryptedZipError
            ? "That ZIP is password-protected. Extract it with the password TV Time emailed you, then choose the CSV files inside."
            : error instanceof Error
              ? error.message
              : "Couldn't read that file.",
      })
    }
  }

  async function match(shows: ImportedShow[]) {
    const label = "Finding your shows on TVDB"
    setStep({ name: "working", label, done: 0, total: shows.length })
    const matched: Matched[] = []
    const unmatchedRefs = new Set<string>()
    const givenUp = await drain(
      shows,
      (show) => show.ref,
      (queue) => queue.slice(0, MATCH_BATCH),
      (batch) =>
        post<MatchResponse>("/api/import/match", {
          shows: batch.map(({ ref, name, year, tvdbId, imdbId }) => ({
            ref,
            name: name.slice(0, 500),
            year,
            tvdbId,
            imdbId,
          })),
        }),
      (result, done) => {
        matched.push(...result.matched)
        result.unmatched.forEach((ref) => unmatchedRefs.add(ref))
        setStep({ name: "working", label, done, total: shows.length })
      }
    )
    givenUp.forEach((show) => unmatchedRefs.add(show.ref))
    setStep({
      name: "preview",
      items: mergeByShow(shows, matched),
      unmatched: shows
        .filter((show) => unmatchedRefs.has(show.ref))
        .map((show) => (show.year ? `${show.name} (${show.year})` : show.name))
        .sort((a, b) => a.localeCompare(b)),
    })
  }

  async function apply(items: ApplyItem[]) {
    const label = "Importing your history"
    setStep({ name: "working", label, done: 0, total: items.length })
    const totals = { added: 0, alreadyHad: 0, unplaced: 0, notAired: 0 }
    try {
      const givenUp = await drain(
        items,
        (item) => item.showId,
        applyBatch,
        (batch) =>
          post<ApplyResponse>("/api/import/apply", {
            shows: batch.map(({ showId, listing, episodes }) => ({
              showId,
              listing,
              episodes,
            })),
          }),
        (result, done) => {
          for (const applied of result.applied) {
            totals.added += applied.added
            totals.alreadyHad += applied.alreadyHad
            totals.unplaced += applied.unplaced
            totals.notAired += applied.notAired
          }
          setStep({ name: "working", label, done, total: items.length })
        }
      )
      setStep({
        name: "done",
        totals,
        shows: items.length - givenUp.length,
        failed: givenUp.map((item) => item.name),
      })
    } catch {
      setStep({
        name: "choose",
        error:
          "The import stopped partway. Anything already imported is kept; choose the file again to finish the rest.",
      })
    } finally {
      queryClient.invalidateQueries()
    }
  }

  return (
    <div className="max-w-xl">
      <div className="font-mono text-[11px] text-muted-foreground uppercase tracking-[0.14em] font-semibold mb-2">
        Account
      </div>
      <h1 className="font-serif font-normal text-[56px] leading-none tracking-[-0.025em] text-foreground mb-8">
        Import
      </h1>

      {step.name === "choose" && (
        <Card>
          <CardHeader>
            <CardTitle>Bring your watch history</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-2 gap-2" role="radiogroup">
              {(Object.keys(SOURCES) as ImportSource[]).map((key) => (
                <Button
                  key={key}
                  variant={source === key ? "default" : "outline"}
                  role="radio"
                  aria-checked={source === key}
                  onClick={() => setSource(key)}
                  data-testid={`button-source-${key}`}
                >
                  {SOURCES[key].label}
                </Button>
              ))}
            </div>
            <p className="text-sm text-muted-foreground">
              {SOURCES[source].how} {SOURCES[source].select}
            </p>
            <label className="block">
              <span className="sr-only">Export files</span>
              <input
                key={source}
                type="file"
                multiple
                accept={ACCEPTED_FILES[source]}
                onChange={(e) => read(e.target.files)}
                className="block w-full text-sm text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-2 file:text-sm file:font-medium file:text-primary-foreground"
                data-testid="input-import-file"
              />
            </label>
            {step.error && (
              <p className="text-sm text-destructive" role="alert">
                {step.error}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Your export is read in this browser. Showtracker receives only the
              shows and episodes you watched, and keeps nothing from the file
              itself. Importing again later is safe: it only adds what's
              missing, and never changes progress you already have.
            </p>
          </CardContent>
        </Card>
      )}

      {step.name === "working" && (
        <Card>
          <CardContent className="space-y-3 pt-6">
            <p className="text-sm text-foreground">{step.label}</p>
            <Progress
              className="h-1.5 bg-muted"
              value={step.total ? (step.done / step.total) * 100 : undefined}
            />
            {step.total > 0 && (
              <p className="font-mono text-[11px] text-muted-foreground">
                {step.done} of {plural(step.total, "show")}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {step.name === "preview" && (
        <Preview
          items={step.items}
          unmatched={step.unmatched}
          onConfirm={() => apply(step.items)}
          onCancel={() => setStep({ name: "choose" })}
        />
      )}

      {step.name === "done" && (
        <Card>
          <CardHeader>
            <CardTitle>Import finished</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <ul className="space-y-1 text-sm text-foreground">
              <li>{plural(step.shows, "show")} checked</li>
              <li>{plural(step.totals.added, "episode")} marked watched</li>
              {step.totals.alreadyHad > 0 && (
                <li className="text-muted-foreground">
                  {plural(step.totals.alreadyHad, "episode")} already in your
                  library, left as they were
                </li>
              )}
              {step.totals.unplaced > 0 && (
                <li className="text-muted-foreground">
                  {plural(step.totals.unplaced, "episode")} TVDB doesn't list
                </li>
              )}
              {step.totals.notAired > 0 && (
                <li className="text-muted-foreground">
                  {plural(step.totals.notAired, "episode")} TVDB dates in the
                  future, skipped
                </li>
              )}
            </ul>
            {step.failed.length > 0 && (
              <p className="text-sm text-destructive">
                Couldn't import {step.failed.join(", ")}. Import again to retry
                them.
              </p>
            )}
            <Button asChild>
              <Link href="/">Go to your library</Link>
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

function Preview({
  items,
  unmatched,
  onConfirm,
  onCancel,
}: {
  items: ApplyItem[]
  unmatched: string[]
  onConfirm: () => void
  onCancel: () => void
}) {
  const episodes = items.reduce((sum, item) => sum + item.episodes.length, 0)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Ready to import</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="grid grid-cols-3 gap-3 text-center">
          {[
            ["Shows matched", items.length],
            ["Not found", unmatched.length],
            ["Episodes", episodes],
          ].map(([label, value]) => (
            <div
              key={label}
              className="rounded-md border border-card-border px-2 py-3"
            >
              <dd className="font-serif text-3xl text-foreground">
                {value.toLocaleString()}
              </dd>
              <dt className="font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
                {label}
              </dt>
            </div>
          ))}
        </dl>

        {unmatched.length > 0 && (
          <div>
            <p className="text-sm text-foreground mb-2">
              Not found on TVDB, so they won't be imported:
            </p>
            <ul
              className="max-h-40 overflow-y-auto rounded-md border border-card-border px-3 py-2 text-sm text-muted-foreground"
              data-testid="list-unmatched"
            >
              {unmatched.map((name, i) => (
                <li key={`${name}-${i}`}>{name || "Untitled show"}</li>
              ))}
            </ul>
          </div>
        )}

        {items.length > 0 && (
          <div>
            <p className="text-sm text-foreground mb-2">Will be imported:</p>
            <ul
              className="max-h-64 overflow-y-auto rounded-md border border-card-border divide-y divide-card-border text-sm"
              data-testid="list-matched"
            >
              {items.map((item) => (
                <li
                  key={item.showId}
                  className="flex items-center justify-between gap-3 px-3 py-2"
                >
                  <span className="truncate text-foreground">{item.name}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    {item.episodes.length
                      ? plural(item.episodes.length, "episode")
                      : item.listing === "stopped"
                        ? "stopped"
                        : "want to watch"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex gap-2">
          <Button
            onClick={onConfirm}
            disabled={!items.length}
            data-testid="button-confirm-import"
          >
            Import {plural(items.length, "show")}
          </Button>
          <Button variant="outline" onClick={onCancel}>
            Start over
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
