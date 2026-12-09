import type { Express, NextFunction, Request, Response } from "express"
import { createServer, type Server } from "http"
import rateLimit, { ipKeyGenerator } from "express-rate-limit"
import { z } from "zod"
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  lte,
  ne,
  sql,
} from "drizzle-orm"
import { db } from "./lib/db"
import { redis } from "./lib/redis"
import { checkHealth } from "./lib/health"
import { Sentry } from "./lib/sentry"
import {
  episodes,
  publicShowColumns,
  shows,
  users,
  userShows,
  userShowsWithLastWatch,
  userShowsWithNextAir,
  watchProgress,
} from "../packages/shared/schema"
import { provider } from "./lib/providers"
import { upcomingEpisodes } from "./lib/upcoming"
import { episodeKey, showProgress } from "./lib/progress"
import {
  metadataFor,
  recordShows,
  refreshShow,
  resolveShowId,
} from "./lib/catalog"
import type { ProviderSeason, ProviderShow } from "./lib/providers"
import { toSearchPayload, toSeasonPayload } from "./lib/providers/wire"
import {
  REMINDER_WINDOW_DAYS,
  type ShowSeason,
} from "../packages/shared/schema"
import {
  APP_URL,
  consumePasswordResetToken,
  createPasswordResetToken,
  createSession,
  deletePasskey,
  finishPasskeyAuthentication,
  finishPasskeyRegistration,
  listPasskeys,
  resolveSession,
  revokeAllSessions,
  revokeSession,
  setPassword,
  startPasskeyAuthentication,
  startPasskeyRegistration,
  verifyCredentials,
  type AuthUser,
} from "./lib/auth"
import { canSendEmail, sendPasswordResetEmail } from "./lib/email"
import { scheduleBackgroundTask } from "./lib/background-task"
import { isEpisodeAired, parseAirDate } from "../packages/shared/episode-utils"
import { inferShowStatus } from "../packages/shared/episode-progress"

interface AuthRequest extends Request {
  userId?: string
}

type WatchProgressRecord = typeof watchProgress.$inferInsert

/**
 * The composite key is not declared in the Drizzle schema, only in the
 * database, so every call site has to spell the conflict target out. Doing it
 * in one place keeps them from drifting apart.
 */
async function upsertWatchProgress(records: WatchProgressRecord[]) {
  if (records.length === 0) return
  await db
    .insert(watchProgress)
    .values(records)
    .onConflictDoUpdate({
      target: [
        watchProgress.userId,
        watchProgress.showId,
        watchProgress.seasonNumber,
        watchProgress.episodeNumber,
      ],
      set: {
        watched: sql`excluded.watched`,
        watchedAt: sql`excluded.watched_at`,
      },
    })
}

const SESSION_COOKIE = "st_session"

/**
 * Web holds its session in an httpOnly cookie, which script cannot read — that
 * is the point of it. Mobile has no cookie jar and carries a bearer token from
 * SecureStore instead.
 */
function readSessionToken(req: Request): {
  token: string | null
  fromCookie: boolean
} {
  const header = req.headers.authorization
  if (header?.startsWith("Bearer ")) {
    return { token: header.slice(7), fromCookie: false }
  }
  for (const part of req.headers.cookie?.split(";") ?? []) {
    const [name, ...value] = part.trim().split("=")
    if (name === SESSION_COOKIE) {
      try {
        return { token: decodeURIComponent(value.join("=")), fromCookie: true }
      } catch {
        // A malformed percent-escape is a broken cookie, not a session. Letting
        // decodeURIComponent throw here escapes the async handlers as an
        // unhandled rejection rather than a 401.
        return { token: null, fromCookie: false }
      }
    }
  }
  return { token: null, fromCookie: false }
}

function setSessionCookie(res: Response, token: string, expiresAt: Date) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    expires: expiresAt,
    path: "/",
  })
}

/** Only a client that asks gets the raw token; browsers are meant to use the cookie. */
const wantsRawToken = (req: Request) => req.get("X-Auth-Mode") === "token"

async function respondWithSession(req: Request, res: Response, user: AuthUser) {
  const { token, expiresAt } = await createSession(user.id)
  setSessionCookie(res, token, expiresAt)
  res.json({ user, ...(wantsRawToken(req) ? { token } : {}) })
}

const authMiddleware = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const { token, fromCookie } = readSessionToken(req)
  if (!token) {
    return res.status(401).json({ message: "Not authenticated" })
  }

  // SameSite=Lax already keeps the cookie off cross-site POSTs; this is the
  // belt to that pair of braces, and only applies to cookie auth because a
  // bearer token cannot be attached by a browser the user didn't ask.
  if (fromCookie && req.method !== "GET") {
    const origin = req.get("origin")
    if (origin && origin !== APP_URL) {
      return res.status(403).json({ message: "Cross-origin request refused" })
    }
  }

  const user = await resolveSession(token)
  if (!user) {
    return res.status(401).json({ message: "Session expired" })
  }

  req.userId = user.id
  Sentry.setUser({ id: user.id })
  next()
}

export async function registerRoutes(app: Express): Promise<Server> {
  // Key by Bearer token prefix (unique per user, available before authMiddleware runs)
  const userKeyGenerator = (req: AuthRequest) => {
    const auth = req.headers.authorization
    if (auth?.startsWith("Bearer ")) return auth.slice(7, 60)
    return ipKeyGenerator(req.ip ?? "anonymous")
  }

  // 120 req/min per user across all /api routes
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    keyGenerator: userKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => !req.path.startsWith("/api"),
  })

  // Tighter limit on search (provider calls are expensive)
  const searchLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    keyGenerator: userKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
  })

  // For uptime monitoring, so ahead of the rate limiter: a monitor polling from
  // a handful of IPs must never be told 429. Not cached, since a cached answer
  // would report on a database that may since have gone away.
  app.get("/api/health", async (_req: Request, res: Response) => {
    const report = await checkHealth({
      database: () => db.execute(sql`select 1`),
      redis: () => redis.ping(),
    })
    res
      .set("Cache-Control", "no-store")
      .status(report.database === "ok" ? 200 : 503)
      .json(report)
  })

  app.use(apiLimiter)

  // Domain association for passkeys. Generated from env rather than checked in
  // as static files, so an unconfigured deployment is visibly missing its team
  // id instead of serving a plausible-looking file that silently fails to
  // associate. vercel.json routes /.well-known here; without that rewrite the
  // SPA catch-all swallows both of these.
  app.get(
    "/.well-known/apple-app-site-association",
    (_req: Request, res: Response) => {
      const teamId = process.env.IOS_TEAM_ID
      const bundleId = process.env.IOS_BUNDLE_ID ?? "dev.matt.showtracker"
      if (!teamId) {
        return res
          .status(404)
          .json({ message: "iOS app association not configured" })
      }
      // Must be served as application/json, and without a .json extension.
      res.type("application/json").json({
        webcredentials: { apps: [`${teamId}.${bundleId}`] },
      })
    }
  )

  app.get("/.well-known/assetlinks.json", (_req: Request, res: Response) => {
    const fingerprint = process.env.ANDROID_SHA256_FINGERPRINT
    const packageName = process.env.ANDROID_PACKAGE ?? "dev.matt.showtracker"
    if (!fingerprint) {
      return res
        .status(404)
        .json({ message: "Android app association not configured" })
    }
    res.type("application/json").json([
      {
        relation: ["delegate_permission/common.get_login_creds"],
        target: {
          namespace: "android_app",
          package_name: packageName,
          sha256_cert_fingerprints: fingerprint.split(",").map((f) => f.trim()),
        },
      },
    ])
  })

  // Auth routes
  //
  // Tighter than the global limiter and keyed on IP+email: the global one keys
  // on a bearer prefix, which by definition does not exist yet at sign-in, so
  // without this the password endpoints are unthrottled.
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    keyGenerator: (req: Request) => {
      const email =
        typeof req.body?.email === "string" ? req.body.email.toLowerCase() : ""
      return `${ipKeyGenerator(req.ip ?? "anonymous")}:${email}`
    },
    standardHeaders: true,
    legacyHeaders: false,
  })

  const credentialsSchema = z.object({
    email: z.string().email().max(254),
    password: z.string().min(8).max(200),
    name: z.string().trim().min(1).max(100).optional(),
  })

  app.post(
    "/api/auth/register",
    authLimiter,
    async (req: Request, res: Response) => {
      const parsed = credentialsSchema.safeParse(req.body)
      if (!parsed.success) {
        return res.status(400).json({
          message:
            "Enter an email address and a password of at least 8 characters",
        })
      }

      const email = parsed.data.email.toLowerCase()
      try {
        const [existing] = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1)

        if (existing) {
          return res
            .status(409)
            .json({ message: "An account already exists for that email" })
        }

        const [user] = await db
          .insert(users)
          .values({ email, name: parsed.data.name ?? email.split("@")[0] })
          .returning()

        await setPassword(user.id, parsed.data.password)
        await respondWithSession(req, res, user)
      } catch (error) {
        console.error("Register error:", error)
        res.status(500).json({ message: "Could not create your account" })
      }
    }
  )

  app.post(
    "/api/auth/login",
    authLimiter,
    async (req: Request, res: Response) => {
      const parsed = credentialsSchema
        .pick({ email: true, password: true })
        .safeParse(req.body)
      if (!parsed.success) {
        return res
          .status(400)
          .json({ message: "Enter your email and password" })
      }

      try {
        const user = await verifyCredentials(
          parsed.data.email,
          parsed.data.password
        )
        if (!user) {
          return res
            .status(401)
            .json({ message: "That email and password don't match" })
        }
        await respondWithSession(req, res, user)
      } catch (error) {
        console.error("Login error:", error)
        res.status(500).json({ message: "Could not sign you in" })
      }
    }
  )

  app.post("/api/auth/logout", async (req: Request, res: Response) => {
    // Revoking server-side is the whole job. Clearing the cookie alone would
    // leave a token that still works anywhere it had been copied.
    const { token } = readSessionToken(req)
    if (token) await revokeSession(token)
    res.clearCookie(SESSION_COOKIE, { path: "/" })
    res.json({ message: "Logged out" })
  })

  app.get("/api/auth/me", async (req: Request, res: Response) => {
    const { token } = readSessionToken(req)
    if (!token) {
      return res.status(401).json({ message: "Not authenticated" })
    }

    try {
      const user = await resolveSession(token)
      if (!user) {
        return res.status(401).json({ message: "Session expired" })
      }
      res.json({ user })
    } catch (error) {
      console.error("Auth check error:", error)
      res.status(500).json({ message: "Internal server error" })
    }
  })

  app.post(
    "/api/auth/forgot-password",
    authLimiter,
    async (req: Request, res: Response) => {
      const parsed = z
        .object({ email: z.string().email().max(254) })
        .safeParse(req.body)

      // Always the same answer, whether or not the address has an account —
      // otherwise this endpoint is a free account-existence oracle.
      const acknowledge = () =>
        res.json({
          message: "If that account exists, a reset link is on its way",
        })

      // Checked before the lookup, so the answer is identical for every
      // address and leaks nothing. Anything after this point can only fail for
      // an account that exists, so those failures have to stay swallowed —
      // which is exactly why this one must not be.
      if (!canSendEmail()) {
        console.error(
          "[auth] password reset requested but email is not configured — refusing rather than reporting success"
        )
        return res.status(503).json({
          message: "Password reset is unavailable right now. Please try later.",
        })
      }

      if (!parsed.success) return acknowledge()

      try {
        const [user] = await db
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(eq(users.email, parsed.data.email.toLowerCase()))
          .limit(1)

        if (user) {
          const token = await createPasswordResetToken(user.id)
          await sendPasswordResetEmail(
            user.email,
            `${APP_URL}/reset-password?token=${encodeURIComponent(token)}`
          )
        }
        acknowledge()
      } catch (error) {
        // The account existed, so surfacing this would confirm that. It stays
        // swallowed and loud in the logs: the user was told a link was sent.
        console.error(
          "[auth] password reset FAILED after the account was found — a success message was returned but no mail was sent:",
          error
        )
        acknowledge()
      }
    }
  )

  app.post(
    "/api/auth/reset-password",
    authLimiter,
    async (req: Request, res: Response) => {
      const parsed = z
        .object({
          token: z.string().min(1),
          password: z.string().min(8).max(200),
        })
        .safeParse(req.body)

      if (!parsed.success) {
        return res
          .status(400)
          .json({ message: "Choose a password of at least 8 characters" })
      }

      try {
        const userId = await consumePasswordResetToken(parsed.data.token)
        if (!userId) {
          return res.status(400).json({
            message: "That reset link has expired or already been used",
          })
        }

        await setPassword(userId, parsed.data.password)
        // Resetting a password you believe is compromised has to evict whoever
        // else is holding a session, or it achieves nothing.
        await revokeAllSessions(userId)

        const [user] = await db
          .select()
          .from(users)
          .where(eq(users.id, userId))
          .limit(1)

        await respondWithSession(req, res, user)
      } catch (error) {
        console.error("Reset password error:", error)
        res.status(500).json({ message: "Could not reset your password" })
      }
    }
  )

  // Passkeys. Enrolment happens while signed in; sign-in is unauthenticated and
  // discovers the account from the credential the authenticator returns.
  app.post(
    "/api/auth/passkey/register/options",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const [user] = await db
          .select()
          .from(users)
          .where(eq(users.id, req.userId!))
          .limit(1)
        res.json(await startPasskeyRegistration(user))
      } catch (error) {
        console.error("Passkey register options error:", error)
        res.status(500).json({ message: "Could not start passkey setup" })
      }
    }
  )

  app.post(
    "/api/auth/passkey/register/verify",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      const { challengeId, response, name } = req.body ?? {}
      if (typeof challengeId !== "string" || !response) {
        return res.status(400).json({ message: "Invalid passkey response" })
      }

      try {
        const ok = await finishPasskeyRegistration(
          req.userId!,
          challengeId,
          response,
          typeof name === "string" ? name.slice(0, 100) : undefined
        )
        if (!ok) {
          return res
            .status(400)
            .json({ message: "Could not verify that passkey" })
        }
        res.json({ message: "Passkey added" })
      } catch (error) {
        console.error("Passkey register verify error:", error)
        res.status(500).json({ message: "Could not add that passkey" })
      }
    }
  )

  app.post(
    "/api/auth/passkey/login/options",
    authLimiter,
    async (_req: Request, res: Response) => {
      try {
        res.json(await startPasskeyAuthentication())
      } catch (error) {
        console.error("Passkey login options error:", error)
        res.status(500).json({ message: "Could not start passkey sign-in" })
      }
    }
  )

  app.post(
    "/api/auth/passkey/login/verify",
    authLimiter,
    async (req: Request, res: Response) => {
      const { challengeId, response } = req.body ?? {}
      if (typeof challengeId !== "string" || !response) {
        return res.status(400).json({ message: "Invalid passkey response" })
      }

      try {
        const user = await finishPasskeyAuthentication(challengeId, response)
        if (!user) {
          return res
            .status(401)
            .json({ message: "That passkey wasn't recognised" })
        }
        await respondWithSession(req, res, user)
      } catch (error) {
        console.error("Passkey login verify error:", error)
        res.status(500).json({ message: "Could not sign you in" })
      }
    }
  )

  app.get(
    "/api/auth/passkeys",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        res.json({ passkeys: await listPasskeys(req.userId!) })
      } catch (error) {
        console.error("List passkeys error:", error)
        res.status(500).json({ message: "Could not load your passkeys" })
      }
    }
  )

  app.delete(
    "/api/auth/passkeys/:id",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const removed = await deletePasskey(req.userId!, req.params.id)
        if (!removed) {
          return res.status(404).json({ message: "Passkey not found" })
        }
        res.json({ message: "Passkey removed" })
      } catch (error) {
        console.error("Delete passkey error:", error)
        res.status(500).json({ message: "Could not remove that passkey" })
      }
    }
  )

  // Update profile details (name, avatar)
  app.patch(
    "/api/user/profile",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const { name, picture } = req.body as {
          name?: string
          picture?: string
        }

        const updates: { name?: string; picture?: string } = {}
        if (name !== undefined) {
          if (typeof name !== "string" || !name.trim()) {
            return res.status(400).json({ message: "Invalid name" })
          }
          updates.name = name.trim()
        }
        // An empty picture is a request to clear the avatar, not a bad value.
        if (picture !== undefined) {
          if (typeof picture !== "string") {
            return res.status(400).json({ message: "Invalid picture" })
          }
          updates.picture = picture.trim()
        }

        if (Object.keys(updates).length === 0) {
          return res.status(400).json({ message: "No fields to update" })
        }

        const [user] = await db
          .update(users)
          .set(updates)
          .where(eq(users.id, req.userId!))
          .returning()

        if (!user) {
          return res.status(500).json({ message: "Failed to update profile" })
        }

        res.json({ user })
      } catch (error) {
        console.error("Update profile error:", error)
        res.status(500).json({ message: "Failed to update profile" })
      }
    }
  )

  // Delete account (cascades to user_shows, watch_progress, user_credentials)
  app.delete(
    "/api/user",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        await db.delete(users).where(eq(users.id, req.userId!))

        res.json({ message: "Account deleted" })
      } catch (error) {
        console.error("Delete account error:", error)
        res.status(500).json({ message: "Failed to delete account" })
      }
    }
  )

  // Episodes airing soon in shows the user follows, for the app to schedule
  // its own reminders. Air dates are calendar dates with no time zone, and
  // which one is "today" depends on where the phone is, so the window is padded
  // a day either side; the app keeps only reminders still ahead of it.
  app.get(
    "/api/user/upcoming-episodes",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const day = 24 * 60 * 60 * 1000
        const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
        const now = Date.now()
        res.json(
          await upcomingEpisodes(
            req.userId!,
            isoDate(now - day),
            isoDate(now + (REMINDER_WINDOW_DAYS + 1) * day)
          )
        )
      } catch (error) {
        console.error("Upcoming episodes error:", error)
        res.status(500).json({ message: "Failed to get upcoming episodes" })
      }
    }
  )

  // Search shows
  app.get(
    "/api/search/shows/:query",
    authMiddleware,
    searchLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        const { query } = req.params
        if (!query) {
          return res.status(400).json({ message: "Query parameter required" })
        }

        const page = parseInt(req.query.page as string) || 1
        const result = await provider.searchShows(query, page)
        const ids = await recordShows(result.results)
        res.json({
          results: result.results.map((show) =>
            toSearchPayload(show, ids.get(show.providerId)!)
          ),
          page: result.page,
          totalPages: result.totalPages,
          totalResults: result.totalResults,
        })
      } catch (error) {
        console.error("Search error:", error)
        res.status(500).json({ message: "Failed to search shows" })
      }
    }
  )

  // Get user stats (exclude stopped shows and their episodes)
  app.get(
    "/api/stats",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const rows = await db
          .select({ status: userShows.status, showId: userShows.showId })
          .from(userShows)
          .where(eq(userShows.userId, req.userId!))

        const activeShows = rows.filter((s) => s.status !== "stopped")
        const activeShowIds = activeShows.map((s) => s.showId)

        // Was an RPC to count_aired_watched_episodes(). That function existed
        // only to do the join server-side and dodge PostgREST's default row cap
        // on the underlying tables — a constraint that does not apply here.
        let episodesWatched = 0
        if (activeShowIds.length > 0) {
          const [row] = await db
            .select({ count: sql<number>`count(*)::int` })
            .from(watchProgress)
            .innerJoin(
              episodes,
              and(
                eq(episodes.showId, watchProgress.showId),
                eq(episodes.seasonNumber, watchProgress.seasonNumber),
                eq(episodes.episodeNumber, watchProgress.episodeNumber)
              )
            )
            .where(
              and(
                eq(watchProgress.userId, req.userId!),
                eq(watchProgress.watched, true),
                inArray(watchProgress.showId, activeShowIds),
                // Specials never count, here or in progress.
                ne(watchProgress.seasonNumber, 0),
                isNotNull(episodes.airDate),
                lte(episodes.airDate, new Date().toISOString())
              )
            )
          episodesWatched = row?.count ?? 0
        }

        const stats = {
          totalShows: activeShows.length,
          watchingShows: activeShows.filter((s) => s.status === "watching")
            .length,
          completedShows: activeShows.filter((s) => s.status === "completed")
            .length,
          wantToWatchShows: activeShows.filter(
            (s) => s.status === "want_to_watch"
          ).length,
          caughtUpShows: activeShows.filter((s) => s.status === "caught_up")
            .length,
          stoppedShows: rows.filter((s) => s.status === "stopped").length,
          episodesWatched,
        }

        res.json(stats)
      } catch (error) {
        console.error("Stats error:", error)
        res.status(500).json({ message: "Failed to get stats" })
      }
    }
  )

  // Get user shows
  app.get(
    "/api/user/shows",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        // Drizzle already returns camelCase, so the hand-written mapping
        // this replaced is no longer needed.
        const rows = await db
          .select({ showId: userShows.showId, status: userShows.status })
          .from(userShows)
          .where(eq(userShows.userId, req.userId!))

        res.json(rows)
      } catch (error) {
        console.error("Get user shows error:", error)
        res.status(500).json({ message: "Failed to get user shows" })
      }
    }
  )

  // Validate status for user's shows (refreshes provider data, caches episodes, re-runs inference)
  app.post(
    "/api/user/shows/validate-status",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      const scope = req.body?.scope ?? "all"
      const validScopes = new Set([
        "all",
        "caught_up_only",
        "completed_recheck",
      ])
      if (!validScopes.has(scope)) {
        return res.status(400).json({ message: "Invalid scope" })
      }

      let targetShowId: string | undefined
      if (req.body?.showId !== undefined) {
        try {
          targetShowId = (await resolveShowId(req.body.showId)) ?? undefined
        } catch (error) {
          console.error("Resolve show error:", error)
          return res.status(500).json({ message: "Validation failed" })
        }
        if (!targetShowId) {
          return res.status(404).json({ message: "Show not found" })
        }
      }

      const userId = req.userId!
      const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      console.log(`[validate-status:${runId}] request accepted`, {
        userId,
        scope,
        showId: targetShowId ?? null,
      })

      // A single show is cheap enough to finish inline, especially now that
      // provider responses are cached. Answering with the real result lets the
      // client refetch once, on a fact, instead of guessing with a timer.
      if (targetShowId !== undefined) {
        try {
          await runValidateStatusJob({ runId, userId, scope, targetShowId })
          return res.json({ message: "Validation complete", done: true })
        } catch (error) {
          console.error(`[validate-status:${runId}] inline run failed`, error)
          return res.status(500).json({ message: "Validation failed" })
        }
      }

      res.status(202).json({ message: "Validation started", done: false })

      const schedulerMode = scheduleBackgroundTask(
        async () =>
          runValidateStatusJob({
            runId,
            userId,
            scope,
            targetShowId,
          }),
        { taskName: `validate-status:${runId}` }
      )
      console.log(`[validate-status:${runId}] background scheduled`, {
        schedulerMode,
      })
    }
  )

  // Add show to user collection
  app.post(
    "/api/user/shows",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const { initialStatus } = req.body
        const showId = await resolveShowId(req.body.showId)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const providerShow = await refreshShow(showId)

        // Add to user's collection
        // Default to want_to_watch if no initialStatus provided
        // If initialStatus is 'completed', mark all episodes as watched
        const [userShow] = await db
          .insert(userShows)
          .values({
            userId: req.userId!,
            showId,
            status: initialStatus || "want_to_watch",
          })
          .returning()

        if (!userShow) {
          return res.status(500).json({ message: "Failed to add show" })
        }

        // A show can carry watch progress from before it was added — rows left
        // by an earlier soft-delete, or orphaned by an older client. Returning
        // the default status there means the client renders "Want to Watch"
        // next to a real completion percentage, which is a state inference can
        // never produce. Recompute before responding so the two agree.
        const [prior] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(watchProgress)
          .where(
            and(
              eq(watchProgress.userId, req.userId!),
              eq(watchProgress.showId, showId),
              eq(watchProgress.watched, true)
            )
          )
        const priorWatched = prior?.count ?? 0

        if (priorWatched > 0 && !initialStatus) {
          const inferred = await updateInferredStatus(req.userId!, showId)
          if (inferred) userShow.status = inferred
        }

        // Cache episodes in background to enable status inference
        // If initialStatus is 'completed', also mark all episodes as watched
        ;(async () => {
          try {
            // Fetch and cache all seasons/episodes for this show
            if (providerShow.numberOfSeasons) {
              const source = await metadataFor(showId)
              const seasons = await Promise.all(
                Array.from(
                  { length: providerShow.numberOfSeasons },
                  (_, i) => i + 1
                ).map((seasonNum) => source.getSeason(seasonNum))
              )

              await cacheEpisodesInDatabase(showId, seasons)

              // If marking as completed or caught_up, mark all aired episodes as watched
              if (
                initialStatus === "completed" ||
                initialStatus === "caught_up"
              ) {
                await markShowEpisodesWatched(req.userId!, showId, true)
              }

              // Now run status inference with cached data
              await updateInferredStatus(req.userId!, showId)
            }
          } catch (err: any) {
            console.error("Background episode caching/inference failed:", err)
          }
        })()

        res.json(userShow)
      } catch (error) {
        console.error("Add show error:", error)
        res.status(500).json({ message: "Failed to add show" })
      }
    }
  )

  // Explicitly set a show's status (e.g. mark as stopped, resume watching)
  app.patch(
    "/api/user/shows/:showId",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const showId = await resolveShowId(req.params.showId)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const validStatuses = [
          "want_to_watch",
          "watching",
          "caught_up",
          "completed",
          "stopped",
        ]
        const { status } = req.body
        if (!validStatuses.includes(status)) {
          return res.status(400).json({ message: "Invalid status" })
        }

        const [updated] = await db
          .update(userShows)
          .set({ status, updatedAt: new Date() })
          .where(
            and(eq(userShows.userId, req.userId!), eq(userShows.showId, showId))
          )
          .returning()

        if (!updated) {
          return res.status(404).json({ message: "Show not in collection" })
        }

        res.json(updated)
      } catch (error) {
        console.error("Update show status error:", error)
        res.status(500).json({ message: "Failed to update status" })
      }
    }
  )

  // Turn episode reminders on or off for one show in the user's library.
  app.patch(
    "/api/user/shows/:showId/reminders",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const { enabled } = req.body ?? {}
        if (typeof enabled !== "boolean") {
          return res
            .status(400)
            .json({ message: "enabled must be true or false" })
        }
        const showId = await resolveShowId(req.params.showId)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const [updated] = await db
          .update(userShows)
          .set({ reminders: enabled })
          .where(
            and(eq(userShows.userId, req.userId!), eq(userShows.showId, showId))
          )
          .returning()
        if (!updated) {
          return res.status(404).json({ message: "Show not in your library" })
        }

        res.json(updated)
      } catch (error) {
        console.error("Update reminders error:", error)
        res.status(500).json({ message: "Failed to update reminders" })
      }
    }
  )

  // Resume a stopped show. Stopping is the only manual status change in the
  // product; every other status is inferred, so resume recomputes rather than
  // letting the client name a destination.
  app.post(
    "/api/user/shows/:showId/resume",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const showId = await resolveShowId(req.params.showId)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const [userShow] = await db
          .select({ status: userShows.status })
          .from(userShows)
          .where(
            and(eq(userShows.userId, req.userId!), eq(userShows.showId, showId))
          )
          .limit(1)

        if (!userShow) {
          return res.status(404).json({ message: "Show not in your library" })
        }

        const status = await updateInferredStatus(req.userId!, showId)
        if (!status) {
          return res
            .status(503)
            .json({ message: "Couldn't work out where this show belongs yet." })
        }

        res.json({ status })
      } catch (error) {
        console.error("Resume show error:", error)
        res.status(500).json({ message: "Failed to resume show" })
      }
    }
  )

  // Take a show out of the collection. With watch progress there is something
  // to keep, so this soft-deletes to "stopped"; with nothing watched there is
  // nothing to resume, and "stopped" would be a lie — so the row goes.
  app.delete(
    "/api/user/shows/:showId",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const showId = await resolveShowId(req.params.showId)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const [watched] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(watchProgress)
          .where(
            and(
              eq(watchProgress.userId, req.userId!),
              eq(watchProgress.showId, showId),
              eq(watchProgress.watched, true)
            )
          )

        if ((watched?.count ?? 0) === 0) {
          await db
            .delete(watchProgress)
            .where(
              and(
                eq(watchProgress.userId, req.userId!),
                eq(watchProgress.showId, showId)
              )
            )
          await db
            .delete(userShows)
            .where(
              and(
                eq(userShows.userId, req.userId!),
                eq(userShows.showId, showId)
              )
            )

          return res.json({ removed: true })
        }

        await db
          .update(userShows)
          .set({ status: "stopped", updatedAt: new Date() })
          .where(
            and(eq(userShows.userId, req.userId!), eq(userShows.showId, showId))
          )

        res.json({ removed: false, status: "stopped" })
      } catch (error) {
        console.error("Remove show error:", error)
        res.status(500).json({ message: "Failed to remove show" })
      }
    }
  )

  // Get shows by status
  app.get(
    "/api/shows/watching",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const page = parseInt(req.query.page as string) || 1
        const limit = parseInt(req.query.limit as string) || 20
        const search = (req.query.search as string) || undefined
        const result = await getShowsWithProgress(req.userId!, "watching", {
          page,
          limit,
          sortBy: "recent_watch",
          search,
        })
        res.json(result)
      } catch (error) {
        console.error("Get watching shows error:", error)
        res.status(500).json({ message: "Failed to get shows" })
      }
    }
  )

  app.get(
    "/api/shows/completed",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const page = parseInt(req.query.page as string) || 1
        const limit = parseInt(req.query.limit as string) || 20
        const search = (req.query.search as string) || undefined
        const result = await getShowsWithProgress(req.userId!, "completed", {
          page,
          limit,
          search,
        })
        res.json(result)
      } catch (error) {
        console.error("Get completed shows error:", error)
        res.status(500).json({ message: "Failed to get shows" })
      }
    }
  )

  app.get(
    "/api/shows/want-to-watch",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const page = parseInt(req.query.page as string) || 1
        const limit = parseInt(req.query.limit as string) || 20
        const search = (req.query.search as string) || undefined
        const result = await getShowsWithProgress(
          req.userId!,
          "want_to_watch",
          { page, limit, search }
        )
        res.json(result)
      } catch (error) {
        console.error("Get want to watch shows error:", error)
        res.status(500).json({ message: "Failed to get shows" })
      }
    }
  )

  app.get(
    "/api/shows/stopped",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const page = parseInt(req.query.page as string) || 1
        const limit = parseInt(req.query.limit as string) || 20
        const search = (req.query.search as string) || undefined
        const result = await getShowsWithProgress(req.userId!, "stopped", {
          page,
          limit,
          search,
        })
        res.json(result)
      } catch (error) {
        console.error("Get stopped shows error:", error)
        res.status(500).json({ message: "Failed to get shows" })
      }
    }
  )

  app.get(
    "/api/shows/caught-up",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const page = parseInt(req.query.page as string) || 1
        const limit = parseInt(req.query.limit as string) || 20
        const search = (req.query.search as string) || undefined
        const result = await getShowsWithProgress(req.userId!, "caught_up", {
          page,
          limit,
          sortBy: "next_air_date",
          search,
        })
        res.json(result)
      } catch (error) {
        console.error("Get caught up shows error:", error)
        res.status(500).json({ message: "Failed to get shows" })
      }
    }
  )

  // Get show details
  app.get(
    "/api/shows/:id",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const showId = await resolveShowId(req.params.id)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const selectShow = async () =>
          (
            await db
              .select({
                ...publicShowColumns,
                providerData: shows.providerData,
              })
              .from(shows)
              .where(eq(shows.id, showId))
              .limit(1)
          )[0]

        let show = await selectShow()
        // A show recorded from search results holds only what search returns
        // until its details are first fetched. Refresh, then read the row back
        // so the response carries everything rather than just the status.
        if (show && show.status == null) {
          await refreshShow(showId)
          show = await selectShow()
        }
        if (!show) {
          return res.status(404).json({ message: "Show not found" })
        }

        const [userShow] = await db
          .select()
          .from(userShows)
          .where(
            and(eq(userShows.userId, req.userId!), eq(userShows.showId, showId))
          )
          .limit(1)

        const progress = await calculateShowProgress(req.userId!, showId)

        // Drizzle already returns camelCase, so the row goes out as-is
        // rather than being copied field by field.
        const { providerData, ...publicShow } = show
        res.json({
          ...publicShow,
          hasSpecials: provider.hasSpecials(providerData),
          userShow: userShow ?? null,
          ...progress,
        })
      } catch (error) {
        console.error("Get show error:", error)
        res.status(500).json({ message: "Failed to get show" })
      }
    }
  )

  // Get show seasons with episodes
  app.get(
    "/api/shows/:id/seasons",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const showId = await resolveShowId(req.params.id)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const [show] = await db
          .select({ numberOfSeasons: shows.numberOfSeasons })
          .from(shows)
          .where(eq(shows.id, showId))
          .limit(1)

        let numberOfSeasons = show?.numberOfSeasons
        if (!numberOfSeasons) {
          // A show recorded from search results has no season count until
          // its details are fetched.
          numberOfSeasons = (await refreshShow(showId)).numberOfSeasons
        }

        if (!numberOfSeasons) {
          return res.json([])
        }

        const seasonNums = Array.from(
          { length: numberOfSeasons },
          (_, i) => i + 1
        )

        // The episodes table already holds everything this endpoint returns,
        // and every write path keeps it current. Serving from it turns one
        // request per season into a single query — for a 38-season show that
        // is 38 provider round trips replaced by one.
        const cachedSeasons = await readSeasonsFromCache(showId, seasonNums)
        if (cachedSeasons) {
          return res.json(cachedSeasons)
        }

        const source = await metadataFor(showId)
        const seasonResults = await Promise.allSettled(
          seasonNums.map((seasonNum) => source.getSeason(seasonNum))
        )

        const seasons = seasonResults
          .filter(
            (r): r is PromiseFulfilledResult<ProviderSeason> =>
              r.status === "fulfilled"
          )
          .map((r) => r.value)

        // If everything failed, surface it as an error so the client can react.
        if (seasons.length === 0) {
          throw new Error("Failed to get seasons from the metadata provider")
        }

        // Cache episodes in database for faster status inference
        // This runs in background and doesn't block the response
        cacheEpisodesInDatabase(showId, seasons).catch((err) =>
          console.error("Failed to cache episodes:", err)
        )

        res.json(seasons.map((s) => toSeasonPayload(showId, s)))
      } catch (error) {
        console.error("Get seasons error:", error)
        res.status(500).json({ message: "Failed to get seasons" })
      }
    }
  )

  // Specials (season 0), apart from the regular seasons. A long-running show
  // can list hundreds of extras, so the clients ask for these only when the
  // Specials season is opened.
  app.get(
    "/api/shows/:id/specials",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const showId = await resolveShowId(req.params.id)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        const specials = await (await metadataFor(showId)).getSeason(0)

        // Watch writes check air dates against the episodes table.
        cacheEpisodesInDatabase(showId, [specials]).catch((err) =>
          console.error("Failed to cache specials:", err)
        )

        res.json(toSeasonPayload(showId, specials))
      } catch (error) {
        console.error("Get specials error:", error)
        res.status(500).json({ message: "Failed to get specials" })
      }
    }
  )

  // Get watch progress
  app.get(
    "/api/shows/:id/progress",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const showId = await resolveShowId(req.params.id)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        // season/episode rather than seasonNumber/episodeNumber: this is a
        // reshape the client expects, not just a case conversion.
        const progress = await db
          .select({
            season: watchProgress.seasonNumber,
            episode: watchProgress.episodeNumber,
            watched: watchProgress.watched,
          })
          .from(watchProgress)
          .where(
            and(
              eq(watchProgress.userId, req.userId!),
              eq(watchProgress.showId, showId)
            )
          )

        res.json(progress)
      } catch (error) {
        console.error("Get progress error:", error)
        res.status(500).json({ message: "Failed to get progress" })
      }
    }
  )

  // Toggle episode watched status
  app.post(
    "/api/shows/:id/progress",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const { season, episode, watched } = req.body
        const showId = await resolveShowId(req.params.id)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        if (watched) {
          const airDate = await getEpisodeAirDate(showId, season, episode)
          if (!isEpisodeAired(airDate)) {
            return res
              .status(400)
              .json({ message: "This episode hasn't aired yet." })
          }
        }

        await upsertWatchProgress([
          {
            userId: req.userId!,
            showId,
            seasonNumber: season,
            episodeNumber: episode,
            watched,
            watchedAt: watched ? new Date() : null,
          },
        ])

        if (watched) {
          await ensureUserShow(req.userId!, showId)
        }

        // Await the status recompute so the response the client invalidates
        // against already reflects the new status. Fire-and-forget here meant
        // the refetch raced the write and showed a stale status.
        try {
          await updateInferredStatus(req.userId!, showId)
        } catch (err) {
          console.error("Status update failed:", err)
        }

        res.json({ success: true })
      } catch (error) {
        console.error("Update progress error:", error)
        res.status(500).json({ message: "Failed to update progress" })
      }
    }
  )

  // Mark all episodes in season as watched/unwatched
  app.post(
    "/api/shows/:id/season/:seasonNumber/mark-all",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        const { seasonNumber } = req.params
        const { watched } = req.body
        const showId = await resolveShowId(req.params.id)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        // Get season details to know episode count
        const season = await (
          await metadataFor(showId)
        ).getSeason(parseInt(seasonNumber))

        if (!season.episodes.length) {
          return res.status(404).json({ message: "Season not found" })
        }

        // Only mark aired episodes
        const airedEpisodes = season.episodes.filter((ep) =>
          isEpisodeAired(ep.airDate)
        )

        // Upsert aired episodes only
        const progressRecords = airedEpisodes.map((ep) => ({
          userId: req.userId!,
          showId,
          seasonNumber: parseInt(seasonNumber),
          episodeNumber: ep.episodeNumber,
          watched,
          watchedAt: watched ? new Date() : null,
        }))

        await upsertWatchProgress(progressRecords)

        if (watched && progressRecords.length > 0) {
          await ensureUserShow(req.userId!, showId)
        }

        // Await the status recompute so the response the client invalidates
        // against already reflects the new status. Fire-and-forget here meant
        // the refetch raced the write and showed a stale status.
        try {
          await updateInferredStatus(req.userId!, showId)
        } catch (err) {
          console.error("Status update failed:", err)
        }

        res.json({ success: true })
      } catch (error) {
        console.error("Mark season error:", error)
        res.status(500).json({ message: "Failed to mark season" })
      }
    }
  )

  // Bulk update episode progress
  app.post(
    "/api/shows/:id/progress/bulk",
    authMiddleware,
    async (req: AuthRequest, res: Response) => {
      try {
        // Named episodeInputs, not episodes: the request body would otherwise
        // shadow the imported episodes table for the rest of this handler.
        const { episodes: episodeInputs } = req.body
        const showId = await resolveShowId(req.params.id)
        if (!showId) {
          return res.status(404).json({ message: "Show not found" })
        }

        if (!Array.isArray(episodeInputs) || episodeInputs.length === 0) {
          return res.status(400).json({ message: "Episodes array is required" })
        }

        // Drop watched=true entries for episodes that haven't aired; unwatching
        // is always allowed. Only fetch air dates for the entries that need one.
        const validEpisodes = await Promise.all(
          episodeInputs.map(async (ep: any) => {
            if (!ep.watched) return ep
            const airDate = await getEpisodeAirDate(
              showId,
              ep.season,
              ep.episode
            )
            return isEpisodeAired(airDate) ? ep : null
          })
        ).then((results) => results.filter((ep): ep is any => ep !== null))

        // Create progress records for the valid episodes
        const progressRecords = validEpisodes.map((ep: any) => ({
          userId: req.userId!,
          showId,
          seasonNumber: ep.season,
          episodeNumber: ep.episode,
          watched: ep.watched,
          watchedAt: ep.watched ? new Date() : null,
        }))

        if (progressRecords.length > 0) {
          await upsertWatchProgress(progressRecords)

          if (progressRecords.some((record) => record.watched)) {
            await ensureUserShow(req.userId!, showId)
          }
        }

        // Await the status recompute so the response the client invalidates
        // against already reflects the new status. Fire-and-forget here meant
        // the refetch raced the write and showed a stale status.
        try {
          await updateInferredStatus(req.userId!, showId)
        } catch (err) {
          console.error("Status update failed:", err)
        }

        res.json({
          success: true,
          count: progressRecords.length,
          skipped: episodeInputs.length - progressRecords.length,
        })
      } catch (error) {
        console.error("Bulk update progress error:", error)
        res.status(500).json({ message: "Failed to update progress" })
      }
    }
  )

  const httpServer = createServer(app)
  return httpServer
}

async function runValidateStatusJob({
  runId,
  userId,
  scope,
  targetShowId,
}: {
  runId: string
  userId: string
  scope: "all" | "caught_up_only" | "completed_recheck"
  targetShowId?: string
}) {
  const runStartMs = Date.now()
  try {
    console.log(`[validate-status:${runId}] run started`)

    const isTargetedShow = targetShowId !== undefined

    const filters = [
      eq(userShows.userId, userId),
      ne(userShows.status, "stopped"),
    ]

    if (scope === "caught_up_only") {
      filters.push(eq(userShows.status, "caught_up"))
    } else if (scope === "completed_recheck") {
      filters.push(eq(userShows.status, "completed"))
    } else if (!isTargetedShow) {
      // Bulk "all" sweeps skip completed shows (they rarely change); a
      // targeted single-show check (e.g. from the show detail page) still
      // re-validates a completed show in case it was renewed.
      filters.push(ne(userShows.status, "completed"))
    }
    if (isTargetedShow) {
      filters.push(eq(userShows.showId, targetShowId!))
    }

    const rows = await db
      .select({ showId: userShows.showId })
      .from(userShows)
      .where(and(...filters))

    if (!rows.length) {
      console.log(`[validate-status:${runId}] no matching shows`, {
        userId,
        scope,
        showId: targetShowId ?? null,
      })
      return
    }

    console.log(`[validate-status:${runId}] selected shows`, {
      count: rows.length,
    })

    let succeeded = 0
    let failed = 0
    let skipped = 0

    for (const row of rows) {
      const showId = row.showId
      const showStartMs = Date.now()
      try {
        console.log(`[validate-status:${runId}] show start`, { showId })
        // This job is what keeps our database current with the provider, so
        // it always goes to the source. Serving it a cached response would
        // mean "refreshing" our source of truth with data we already had. The
        // fresh results are written back to the cache, so read paths benefit
        // too.
        const refreshed = await refreshShow(showId, { forceRefresh: true })
        if (refreshed?.numberOfSeasons) {
          // Show details are one cheap call and tell us whether anything can
          // have changed. Refetching every season is the expensive part, so
          // skip it for a finished show whose episode count already matches —
          // nothing can move. Anything still running is always refetched,
          // since air dates shift without the count changing.
          if (await needsEpisodeRefresh(showId, refreshed)) {
            const source = await metadataFor(showId)
            const seasons = await Promise.all(
              Array.from(
                { length: refreshed.numberOfSeasons },
                (_, i) => i + 1
              ).map((n) => source.getSeason(n, { forceRefresh: true }))
            )
            await cacheEpisodesInDatabase(showId, seasons)
          } else {
            skipped += 1
            console.log(`[validate-status:${runId}] episodes unchanged`, {
              showId,
            })
          }
        }
        await updateInferredStatus(userId, showId)
        succeeded += 1
        console.log(`[validate-status:${runId}] show complete`, {
          showId,
          elapsedMs: Date.now() - showStartMs,
        })
      } catch (err: any) {
        failed += 1
        console.error(`[validate-status:${runId}] show failed`, {
          showId,
          error: err,
          elapsedMs: Date.now() - showStartMs,
        })
      }
    }

    console.log(`[validate-status:${runId}] run complete`, {
      processed: rows.length,
      succeeded,
      failed,
      seasonRefetchSkipped: skipped,
      elapsedMs: Date.now() - runStartMs,
    })
  } catch (err: any) {
    console.error(`[validate-status:${runId}] run failed`, {
      error: err,
      elapsedMs: Date.now() - runStartMs,
    })
  }
}

type GetShowsWithProgressOptions = {
  page?: number
  limit?: number
  sortBy?: "updated_at" | "recent_watch" | "next_air_date"
  search?: string
}

type UserShowRow = {
  id: string
  userId: string
  showId: string
  status: string
  rating: number | null
  notes: string | null
  addedAt: Date
  updatedAt: Date
  show?: Record<string, unknown> | null
  lastWatchAt?: Date | null
  nextAirDate?: string | null
  nextSeasonNumber?: number | null
  nextEpisodeNumber?: number | null
}

async function batchShowProgress(
  userId: string,
  rows: UserShowRow[],
  showsById: Record<string, Record<string, unknown>>
) {
  const showIds = rows.map((us) => us.showId)

  const [watchProgressRows, episodeRows] = await Promise.all([
    db
      .select({
        showId: watchProgress.showId,
        seasonNumber: watchProgress.seasonNumber,
        episodeNumber: watchProgress.episodeNumber,
      })
      .from(watchProgress)
      .where(
        and(
          eq(watchProgress.userId, userId),
          inArray(watchProgress.showId, showIds),
          eq(watchProgress.watched, true)
        )
      ),
    db
      .select({
        showId: episodes.showId,
        seasonNumber: episodes.seasonNumber,
        episodeNumber: episodes.episodeNumber,
        airDate: episodes.airDate,
        name: episodes.name,
      })
      .from(episodes)
      .where(
        and(inArray(episodes.showId, showIds), ne(episodes.seasonNumber, 0))
      )
      .orderBy(
        asc(episodes.showId),
        asc(episodes.seasonNumber),
        asc(episodes.episodeNumber)
      ),
  ])

  // Group watch progress by show
  const watchedByShow: Record<string, Set<string>> = {}
  for (const row of watchProgressRows) {
    if (!watchedByShow[row.showId]) watchedByShow[row.showId] = new Set()
    watchedByShow[row.showId].add(
      episodeKey(row.seasonNumber, row.episodeNumber)
    )
  }

  // Group episodes by show (already ordered asc)
  type EpisodeRow = (typeof episodeRows)[number]
  const episodesByShow: Record<string, EpisodeRow[]> = {}
  for (const ep of episodeRows) {
    if (!episodesByShow[ep.showId]) episodesByShow[ep.showId] = []
    episodesByShow[ep.showId].push(ep)
  }

  return rows.map((us) => {
    const show = us.show ?? showsById[us.showId] ?? {}
    return showProgress(
      episodesByShow[us.showId],
      watchedByShow[us.showId] ?? new Set(),
      show.numberOfEpisodes as number | undefined
    )
  })
}

async function getShowsWithProgress(
  userId: string,
  status: string,
  options: GetShowsWithProgressOptions = {}
) {
  const page = options.page ?? 1
  const limit = options.limit ?? 20
  const sortBy = options.sortBy ?? "updated_at"
  const search = options.search
  const offset = (page - 1) * limit

  // shows.id is a NOT NULL foreign key on user_shows, so an inner join matches
  // the same rows a left join would and lets the name filter act as a plain
  // WHERE. Under PostgREST this needed the !inner hint, and the two view paths
  // below needed an entirely separate round trip to resolve matching ids first,
  // because a view could not be joined to a table at all.
  const nameFilter = search ? ilike(shows.name, `%${search}%`) : undefined

  let rows: UserShowRow[]
  let count: number

  const countOf = async (
    from:
      | typeof userShows
      | typeof userShowsWithLastWatch
      | typeof userShowsWithNextAir,
    joinCol: any,
    where: any
  ) => {
    const [row] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(from as any)
      .innerJoin(shows, eq(shows.id, joinCol))
      .where(where)
    return row?.value ?? 0
  }

  if (sortBy === "updated_at") {
    const where = and(
      eq(userShows.userId, userId),
      eq(userShows.status, status),
      nameFilter
    )
    const [total, joined] = await Promise.all([
      countOf(userShows, userShows.showId, where),
      db
        .select({ us: userShows, show: publicShowColumns })
        .from(userShows)
        .innerJoin(shows, eq(shows.id, userShows.showId))
        .where(where)
        .orderBy(desc(userShows.updatedAt))
        .limit(limit)
        .offset(offset),
    ])
    rows = joined.map((r) => ({ ...r.us, show: r.show })) as UserShowRow[]
    count = total
  } else if (sortBy === "recent_watch") {
    const v = userShowsWithLastWatch
    const where = and(eq(v.userId, userId), eq(v.status, status), nameFilter)
    const [total, joined] = await Promise.all([
      countOf(v, v.showId, where),
      db
        // Views need their columns listed individually; Drizzle will not take a
        // whole pgView as a selection the way it takes a pgTable.
        .select({
          id: v.id,
          userId: v.userId,
          showId: v.showId,
          status: v.status,
          rating: v.rating,
          notes: v.notes,
          addedAt: v.addedAt,
          updatedAt: v.updatedAt,
          lastWatchAt: v.lastWatchAt,
          show: publicShowColumns,
        })
        .from(v)
        .innerJoin(shows, eq(shows.id, v.showId))
        .where(where)
        .orderBy(sql`${v.lastWatchAt} desc nulls last`)
        .limit(limit)
        .offset(offset),
    ])
    rows = joined as unknown as UserShowRow[]
    count = total
  } else {
    const v = userShowsWithNextAir
    const where = and(eq(v.userId, userId), eq(v.status, status), nameFilter)
    const [total, joined] = await Promise.all([
      countOf(v, v.showId, where),
      db
        .select({
          id: v.id,
          userId: v.userId,
          showId: v.showId,
          status: v.status,
          rating: v.rating,
          notes: v.notes,
          addedAt: v.addedAt,
          updatedAt: v.updatedAt,
          nextAirDate: v.nextAirDate,
          nextSeasonNumber: v.nextSeasonNumber,
          nextEpisodeNumber: v.nextEpisodeNumber,
          show: publicShowColumns,
        })
        .from(v)
        .innerJoin(shows, eq(shows.id, v.showId))
        .where(where)
        .orderBy(sql`${v.nextAirDate} asc nulls last`)
        .limit(limit)
        .offset(offset),
    ])
    rows = joined as unknown as UserShowRow[]
    count = total
  }

  if (rows.length === 0) {
    return { shows: [], total: 0, page, totalPages: 0 }
  }

  const totalPages = Math.ceil(count / limit)
  const progressResults = await batchShowProgress(userId, rows, {})

  const result = rows.map((us, i) => {
    const { watchedEpisodes, totalEpisodes, progress, nextEpisode } =
      progressResults[i]

    // Drizzle already returns camelCase, so the show row and the user_show row
    // both go out as-is rather than being copied field by field.
    return {
      ...(us.show as Record<string, unknown>),
      userShow: {
        id: us.id,
        userId: us.userId,
        showId: us.showId,
        status: us.status,
        rating: us.rating,
        notes: us.notes,
        addedAt: us.addedAt,
        updatedAt: us.updatedAt,
      },
      watchedEpisodes,
      totalEpisodes,
      progress,
      ...(nextEpisode ? { nextEpisode } : {}),
    }
  })

  return { shows: result, total: count, page, totalPages }
}

async function findNextUnwatchedEpisode(userId: string, showId: string) {
  try {
    // Get show details to know how many seasons
    const [show] = await db
      .select({ numberOfSeasons: shows.numberOfSeasons })
      .from(shows)
      .where(eq(shows.id, showId))
      .limit(1)

    if (!show || !show.numberOfSeasons) {
      return null
    }

    // Get all watched episodes for this show
    const watchedProgress = await db
      .select({
        seasonNumber: watchProgress.seasonNumber,
        episodeNumber: watchProgress.episodeNumber,
      })
      .from(watchProgress)
      .where(
        and(
          eq(watchProgress.userId, userId),
          eq(watchProgress.showId, showId),
          eq(watchProgress.watched, true)
        )
      )

    const watchedSet = new Set(
      watchedProgress.map((w) => `${w.seasonNumber}-${w.episodeNumber}`)
    )

    // Iterate through seasons to find first unwatched episode
    const source = await metadataFor(showId)
    for (let seasonNum = 1; seasonNum <= show.numberOfSeasons; seasonNum++) {
      try {
        const seasonData = await source.getSeason(seasonNum)
        if (seasonData.episodes.length > 0) {
          for (const episode of seasonData.episodes) {
            const key = `${seasonNum}-${episode.episodeNumber}`
            if (!watchedSet.has(key)) {
              const airDate = episode.airDate
              const daysUntil = airDate
                ? Math.ceil(
                    (parseAirDate(airDate)!.getTime() - Date.now()) / 86400000
                  )
                : null
              return {
                season: seasonNum,
                episode: episode.episodeNumber,
                name: episode.name,
                airDate,
                daysUntil,
              }
            }
          }
        }
      } catch (error) {
        console.error(
          `Failed to fetch season ${seasonNum} for next episode search:`,
          error
        )
      }
    }

    return null
  } catch (error) {
    console.error("Error finding next unwatched episode:", error)
    return null
  }
}

async function calculateShowProgress(userId: string, showId: string) {
  const now = new Date().toISOString()
  const fetchAiredEpisodes = () =>
    db
      .select({
        seasonNumber: episodes.seasonNumber,
        episodeNumber: episodes.episodeNumber,
      })
      .from(episodes)
      .where(
        and(
          eq(episodes.showId, showId),
          ne(episodes.seasonNumber, 0),
          isNotNull(episodes.airDate),
          lte(episodes.airDate, now)
        )
      )

  let airedEpisodes = await fetchAiredEpisodes()
  if (airedEpisodes.length === 0) {
    await ensureEpisodesCached(showId)
    airedEpisodes = await fetchAiredEpisodes()
  }

  const progress = await db
    .select({
      seasonNumber: watchProgress.seasonNumber,
      episodeNumber: watchProgress.episodeNumber,
    })
    .from(watchProgress)
    .where(
      and(
        eq(watchProgress.userId, userId),
        eq(watchProgress.showId, showId),
        eq(watchProgress.watched, true)
      )
    )

  const airedKeys = new Set(
    airedEpisodes.map((e) => `${e.seasonNumber}-${e.episodeNumber}`)
  )
  const watchedEpisodes = progress.filter((p) =>
    airedKeys.has(`${p.seasonNumber}-${p.episodeNumber}`)
  ).length
  const totalEpisodes = airedKeys.size || 1
  const progressPercent = (watchedEpisodes / totalEpisodes) * 100

  // Find next unwatched episode
  const nextEpisode = await findNextUnwatchedEpisode(userId, showId)

  return {
    watchedEpisodes,
    totalEpisodes,
    progress: progressPercent,
    nextEpisode,
  }
}

async function markShowEpisodesWatched(
  userId: string,
  showId: string,
  watched: boolean = true
) {
  try {
    // Get show details including number of seasons
    const [show] = await db
      .select({ numberOfSeasons: shows.numberOfSeasons })
      .from(shows)
      .where(eq(shows.id, showId))
      .limit(1)

    if (!show || !show.numberOfSeasons) {
      console.warn(`Show ${showId} has no season data`)
      return
    }

    // Fetch all episodes for all seasons from the provider
    const allEpisodes: Array<{ seasonNumber: number; episodeNumber: number }> =
      []

    const source = await metadataFor(showId)
    for (let seasonNum = 1; seasonNum <= show.numberOfSeasons; seasonNum++) {
      try {
        const seasonData = await source.getSeason(seasonNum)
        if (seasonData.episodes.length > 0) {
          // Only mark aired episodes
          seasonData.episodes
            .filter((episode) => isEpisodeAired(episode.airDate))
            .forEach((episode) => {
              allEpisodes.push({
                seasonNumber: seasonNum,
                episodeNumber: episode.episodeNumber,
              })
            })
        }
      } catch (error) {
        console.error(
          `Failed to fetch season ${seasonNum} for show ${showId}:`,
          error
        )
      }
    }

    if (allEpisodes.length === 0) {
      console.warn(`No episodes found for show ${showId}`)
      return
    }

    // Prepare watch_progress records for bulk upsert
    const watchProgressRecords = allEpisodes.map((ep) => ({
      userId,
      showId,
      seasonNumber: ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      watched,
      watchedAt: watched ? new Date() : null,
    }))

    // Chunked to keep any single statement from carrying thousands of rows
    const CHUNK_SIZE = 100
    for (let i = 0; i < watchProgressRecords.length; i += CHUNK_SIZE) {
      const chunk = watchProgressRecords.slice(i, i + CHUNK_SIZE)

      await upsertWatchProgress(chunk)
    }

    console.log(
      `Successfully marked ${allEpisodes.length} episodes as ${watched ? "watched" : "unwatched"} for show ${showId}`
    )
  } catch (error) {
    console.error(`Error in markShowEpisodesWatched:`, error)
    throw error
  }
}

// Returns a specific episode's air date, refreshing that season from the provider if
// it's missing from the cache (handles shows whose cache is stale/partial,
// which ensureEpisodesCached's whole-show check won't catch). Returns null if
// the episode can't be found even after a live check.
async function getEpisodeAirDate(
  showId: string,
  seasonNumber: number,
  episodeNumber: number
): Promise<string | null> {
  const [cached] = await db
    .select({ airDate: episodes.airDate })
    .from(episodes)
    .where(
      and(
        eq(episodes.showId, showId),
        eq(episodes.seasonNumber, seasonNumber),
        eq(episodes.episodeNumber, episodeNumber)
      )
    )
    .limit(1)

  if (cached) return cached.airDate

  try {
    const season = await (await metadataFor(showId)).getSeason(seasonNumber)
    await cacheEpisodesInDatabase(showId, [season])
    const ep = season.episodes.find((e) => e.episodeNumber === episodeNumber)
    return ep?.airDate ?? null
  } catch (err) {
    console.error(
      `Failed to refresh season ${seasonNumber} for show ${showId}:`,
      err
    )
    return null
  }
}

// True when a show's episodes could have changed since we last cached them.
// A finished show whose cached episode count already matches the provider
// cannot have moved, so its seasons don't need refetching — that's the bulk of
// a sweep's cost. Anything still running always refreshes: air dates shift for
// upcoming episodes without the episode count changing at all.
async function needsEpisodeRefresh(
  showId: string,
  show: Pick<ProviderShow, "status" | "numberOfEpisodes">
): Promise<boolean> {
  const isEnded = show.status === "Ended" || show.status === "Canceled"
  if (!isEnded) return true
  if (!show.numberOfEpisodes) return true

  try {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(episodes)
      .where(and(eq(episodes.showId, showId), ne(episodes.seasonNumber, 0)))
    // The provider's count leaves specials out, so this does too.
    return row.count !== show.numberOfEpisodes
  } catch {
    return true
  }
}

// Rebuild the seasons payload from the episodes table. Returns null when the
// cache can't stand in for the provider — no rows at all, or a season missing entirely
// (a newly announced season won't be there yet).
async function readSeasonsFromCache(
  showId: string,
  seasonNums: number[]
): Promise<ShowSeason[] | null> {
  // The rows come back camelCase; this builds the API's published season
  // shape directly, the same one toSeasonPayload produces from a provider.
  let rows: {
    seasonNumber: number
    episodeNumber: number
    name: string | null
    airDate: string | null
    runtime: number | null
    overview: string | null
    stillPath: string | null
  }[]
  try {
    rows = await db
      .select({
        seasonNumber: episodes.seasonNumber,
        episodeNumber: episodes.episodeNumber,
        name: episodes.name,
        airDate: episodes.airDate,
        runtime: episodes.runtime,
        overview: episodes.overview,
        stillPath: episodes.stillPath,
      })
      .from(episodes)
      .where(and(eq(episodes.showId, showId), ne(episodes.seasonNumber, 0)))
      .orderBy(asc(episodes.seasonNumber), asc(episodes.episodeNumber))
  } catch {
    return null
  }

  if (!rows.length) return null

  const bySeason = new Map<number, any[]>()
  for (const row of rows) {
    const list = bySeason.get(row.seasonNumber) ?? []
    list.push({
      id: `${showId}-${row.seasonNumber}-${row.episodeNumber}`,
      episode_number: row.episodeNumber,
      season_number: row.seasonNumber,
      name: row.name,
      overview: row.overview,
      still_path: row.stillPath,
      air_date: row.airDate,
      runtime: row.runtime,
    })
    bySeason.set(row.seasonNumber, list)
  }

  // A partially cached show would silently hide seasons, so fall back instead.
  if (seasonNums.some((n) => !bySeason.has(n))) return null

  return seasonNums.map((n) => ({
    id: `${showId}-${n}`,
    season_number: n,
    name: `Season ${n}`,
    overview: "",
    poster_path: null,
    air_date: bySeason.get(n)![0]?.air_date ?? null,
    episode_count: bySeason.get(n)!.length,
    episodes: bySeason.get(n)!,
  }))
}

// Ensure episodes are cached for a show (fetches from the provider if missing). No-op if already cached.
async function ensureEpisodesCached(showId: string): Promise<void> {
  const [cachedCount] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(episodes)
    .where(and(eq(episodes.showId, showId), ne(episodes.seasonNumber, 0)))
  if (cachedCount.value > 0) return

  const selectSeasonCount = async () => {
    const [row] = await db
      .select({ numberOfSeasons: shows.numberOfSeasons })
      .from(shows)
      .where(eq(shows.id, showId))
      .limit(1)
    return row
  }

  let show = await selectSeasonCount()

  if (!show?.numberOfSeasons) {
    await refreshShow(showId)
    show = await selectSeasonCount()
  }

  const n = show?.numberOfSeasons
  if (!n) return

  const source = await metadataFor(showId)
  const seasons = await Promise.all(
    Array.from({ length: n }, (_, i) => i + 1).map((s) => source.getSeason(s))
  )
  await cacheEpisodesInDatabase(showId, seasons)
}

// Cache episodes in the database for faster lookups
async function cacheEpisodesInDatabase(
  showId: string,
  seasons: ProviderSeason[]
) {
  try {
    const episodesToCache: (typeof episodes.$inferInsert)[] = []

    for (const season of seasons) {
      for (const episode of season.episodes) {
        episodesToCache.push({
          showId,
          seasonNumber: season.seasonNumber,
          episodeNumber: episode.episodeNumber,
          name: episode.name,
          airDate: episode.airDate,
          runtime: episode.runtime,
          overview: episode.overview,
          stillPath: episode.stillPath,
        })
      }
    }

    if (episodesToCache.length > 0) {
      // Upsert episodes in batches with error handling
      const CHUNK_SIZE = 100
      for (let i = 0; i < episodesToCache.length; i += CHUNK_SIZE) {
        const chunk = episodesToCache.slice(i, i + CHUNK_SIZE)

        await db
          .insert(episodes)
          .values(chunk)
          .onConflictDoUpdate({
            target: [
              episodes.showId,
              episodes.seasonNumber,
              episodes.episodeNumber,
            ],
            set: {
              name: sql`excluded.name`,
              overview: sql`excluded.overview`,
              stillPath: sql`excluded.still_path`,
              airDate: sql`excluded.air_date`,
              runtime: sql`excluded.runtime`,
            },
          })
      }
      console.log(
        `✓ Cached ${episodesToCache.length} episodes for show ${showId}`
      )
    }
  } catch (error) {
    console.error(`Error caching episodes for show ${showId}:`, error)
    throw error
  }
}

// Marking an episode watched is a statement that you are tracking the show, so
// every progress write makes sure a user_shows row exists first. Without this,
// `watch_progress` rows accumulate for shows that were never added — and
// updateInferredStatus, which UPDATEs user_shows by (user_id, show_id), matches
// zero rows and silently does nothing. Adding the show later then inherits that
// orphaned progress, arriving with a status that contradicts it.
async function ensureUserShow(userId: string, showId: string): Promise<void> {
  // Seeded, not decided: updateInferredStatus runs immediately after every
  // caller and replaces this with the status the progress actually implies.
  // onConflictDoNothing replaces a select-then-insert that could double-insert
  // when two episodes were ticked at once.
  try {
    await db
      .insert(userShows)
      .values({ userId, showId, status: "watching" })
      .onConflictDoNothing({ target: [userShows.userId, userShows.showId] })
  } catch (error) {
    console.error(`Error creating user_shows row for show ${showId}:`, error)
  }
}

// Update show status based on watch progress and show details
// This is called whenever progress changes to keep the stored status in sync
// Uses cached episodes from the database for accurate aired episode counting
async function updateInferredStatus(
  userId: string,
  showId: string
): Promise<string | null> {
  try {
    // Get show status
    const [show] = await db
      .select({ status: shows.status })
      .from(shows)
      .where(eq(shows.id, showId))
      .limit(1)

    if (!show) {
      console.log(`⚠ Show ${showId} not found, skipping status update`)
      return null
    }

    // Count watched episodes. Specials never count toward completion.
    const [watched] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(watchProgress)
      .where(
        and(
          eq(watchProgress.userId, userId),
          eq(watchProgress.showId, showId),
          eq(watchProgress.watched, true),
          ne(watchProgress.seasonNumber, 0)
        )
      )
    const watchedCount = watched?.value ?? 0

    // Count aired episodes from cached episodes table
    const now = new Date().toISOString()
    const countAired = async () => {
      const [row] = await db
        .select({ value: sql<number>`count(*)::int` })
        .from(episodes)
        .where(
          and(
            eq(episodes.showId, showId),
            ne(episodes.seasonNumber, 0),
            isNotNull(episodes.airDate),
            lte(episodes.airDate, now) // Only count aired episodes
          )
        )
      return row?.value ?? 0
    }

    let totalAiredEpisodes = await countAired()

    // If no episodes cached yet, try to fetch and cache from the provider, then re-query
    if (totalAiredEpisodes === 0) {
      await ensureEpisodesCached(showId)
      totalAiredEpisodes = await countAired()
      if (totalAiredEpisodes === 0) {
        console.log(
          `⚠ No cached episodes for show ${showId}, skipping status update`
        )
        return null
      }
    }

    // Determine new status based on aired episodes
    const newStatus = inferShowStatus({
      productionStatus: show.status,
      watchedEpisodes: watchedCount,
      totalAiredEpisodes,
    })

    // Update the status in the database
    try {
      await db
        .update(userShows)
        .set({ status: newStatus, updatedAt: new Date() })
        .where(and(eq(userShows.userId, userId), eq(userShows.showId, showId)))
    } catch (updateError) {
      console.error(
        `Error updating user_shows status for show ${showId}:`,
        updateError
      )
      return null
    }

    console.log(
      `✓ Auto-updated show ${showId} status to "${newStatus}" (${watchedCount}/${totalAiredEpisodes} aired episodes watched, show status: ${show.status})`
    )
    return newStatus
  } catch (error) {
    console.error(`Error updating inferred status:`, error)
    // Don't throw - we don't want status updates to fail progress tracking
    return null
  }
}
