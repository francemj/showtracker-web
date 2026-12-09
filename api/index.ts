// First, so Sentry is initialised before express loads.
import { Sentry, sentryEnabled } from "../server/lib/sentry"
import express, { type Request, Response, NextFunction } from "express"
import cors from "cors"
import { waitUntil } from "@vercel/functions"
import { APP_URL } from "../server/lib/app-url"
import { registerRoutes } from "../server/routes"

// Detect if running on Vercel
const isVercel = !!process.env.VERCEL

// Simple log function that works everywhere
function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  })
  console.log(`${formattedTime} [${source}] ${message}`)
}

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown
  }
}

// Create and configure Express app
const app = express()

// A scope per request, so the user id authMiddleware records stays on that
// request's errors. Sentry's own http instrumentation would do this, but on
// Vercel the runtime creates its server before this module loads Sentry.
app.use((_req, _res, next) => Sentry.withIsolationScope(() => next()))

// CORS middleware.
//
// This used to reflect any origin, which was harmless while every request
// carried a bearer token. Now that web sessions ride in a cookie, reflecting
// arbitrary origins with credentials:true would leave SameSite=Lax as the only
// thing standing between a hostile page and an authenticated response — so the
// allowlist is the second lock.
//
// A request with no Origin is allowed through: that is the native mobile app,
// where CORS is not a control that exists. It carries a bearer token and is
// authorised on that basis, not on its origin.
const allowedOrigins = new Set([APP_URL])

app.use(
  cors({
    origin: (origin, callback) =>
      callback(null, !origin || allowedOrigins.has(origin)),
    credentials: true,
  })
)

// An import batch carries a show's whole history, which for a long-running
// show passes the default 100kb. Registered first, so the general parser below
// sees the body already read and leaves it be.
app.use("/api/import", express.json({ limit: "4mb" }))

// JSON body parser
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf
    },
  })
)
app.use(express.urlencoded({ extended: false }))

// Request logging. Deliberately logs no response body: these lines go to the
// hosting provider's log drain, and the bodies are user library data -- and
// now session and passkey responses too.
app.use((req, res, next) => {
  const start = Date.now()
  const path = req.path

  res.on("finish", () => {
    if (!path.startsWith("/api")) return
    const duration = Date.now() - start
    log(`${req.method} ${path} ${res.statusCode} in ${duration}ms`)
  })

  next()
})

// Error handler. Must be registered *after* the routes: Express matches
// middleware in registration order, so a handler installed before
// registerRoutes() never sees an error thrown by a route.
function errorHandler(
  err: any,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  const status = err.status || err.statusCode || 500

  // A 4xx message is written for the caller; a 5xx message is internal detail
  // (an upstream provider's response body, say), so it is logged instead.
  if (status >= 500) {
    console.error("Unhandled error:", err)
    return res.status(status).json({ message: "Internal Server Error" })
  }

  res.status(status).json({ message: err.message || "Request failed" })
}

// Without this, a path no route matches falls through to the Vercel handler's
// callback, which ends the invocation without a response: the request hangs
// until the platform times it out with a 504.
function notFound(_req: Request, res: Response) {
  res.status(404).json({ message: "Not found" })
}

// Sentry's handler goes first and sees every error; it reports only 5xx, so a
// 404 or a validation failure never reaches Sentry.
function useErrorHandlers() {
  Sentry.setupExpressErrorHandler(app)
  app.use(errorHandler)
}

// Vercel serverless: init state and handler (export must be top-level)
let appInitialized = false
let initPromise: Promise<void> | null = null

async function initializeApp() {
  if (appInitialized) return
  if (initPromise) return initPromise
  initPromise = (async () => {
    await registerRoutes(app)
    app.use(notFound)
    useErrorHandlers()
    appInitialized = true
  })()
  return initPromise
}

// @vercel/node uses this when deployed; converts between Vercel and Express req/res
export default async function handler(req: any, res: any) {
  await initializeApp()
  // The function can be frozen once the response is sent, which would strand
  // any event still queued for Sentry.
  if (sentryEnabled) res.on("finish", () => waitUntil(Sentry.flush(2000)))
  return new Promise<void>((resolve) => {
    app(req, res, () => resolve())
  })
}

if (!isVercel) {
  // Local development/production server mode
  ;(async () => {
    const server = await registerRoutes(app)
    // Unknown API paths get a 404 here rather than the SPA's index.html below.
    app.use("/api", notFound)

    // Dynamically import vite module only for local dev (uses import.meta which doesn't work in CommonJS)
    // vite.ts is in dev/ directory (not server/) because it needs ESM for @tailwindcss/vite
    const { setupVite, serveStatic } = await import("../dev/vite")

    // importantly only setup vite in development and after
    // setting up all the other routes so the catch-all route
    // doesn't interfere with the other routes
    if (app.get("env") === "development") {
      await setupVite(app, server)
    } else {
      serveStatic(app)
    }

    // Last, so it also catches errors from the Vite/static catch-all.
    useErrorHandlers()

    const port = parseInt(process.env.PORT || "3000", 10)
    server.listen(
      {
        port,
        host: "0.0.0.0",
      },
      () => {
        log(`serving on port ${port}`)
      }
    )
  })()
}
