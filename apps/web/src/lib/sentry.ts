import * as Sentry from "@sentry/react"
import { scrubEvent } from "@shared/sentry-scrub"

// Imported first by main.tsx. Without VITE_SENTRY_DSN, init never runs and
// every Sentry call is a no-op. The release is injected at build time by the
// Sentry Vite plugin when it uploads source maps.
const dsn = import.meta.env.VITE_SENTRY_DSN

if (dsn) {
  Sentry.init({
    dsn,
    environment: import.meta.env.VITE_VERCEL_ENV ?? import.meta.env.MODE,
    sendDefaultPii: false,
    beforeSend: scrubEvent,
  })
}
