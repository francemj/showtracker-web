import * as Sentry from "@sentry/react-native"
import * as Updates from "expo-updates"
import { scrubEvent } from "@showtracker/shared/sentry-scrub"

// Imported first by app/_layout.tsx. EXPO_PUBLIC_* values are inlined by Metro,
// so the DSN has to be set where the bundle is built: on Metro locally, and in
// the EAS environment for builds and updates. Without it, init never runs and
// every Sentry call is a no-op.
const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN

if (dsn) {
  Sentry.init({
    dsn,
    // The EAS Update channel: "preview" or "production"; none in development.
    environment: Updates.channel || "development",
    sendDefaultPii: false,
    beforeSend: scrubEvent,
  })
}

export { Sentry }
