import "../env-config"
import * as Sentry from "@sentry/node"
import { scrubEvent } from "../../packages/shared/sentry-scrub"

// api/index.ts imports this before express, because Sentry instruments express
// as it loads. Without SENTRY_DSN, init never runs and every Sentry call below
// and elsewhere is a no-op, so local dev and the test suite send nothing.
const dsn = process.env.SENTRY_DSN

export const sentryEnabled = !!dsn

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    sendDefaultPii: false,
    beforeSend: scrubEvent,
  })
}

export { Sentry }
