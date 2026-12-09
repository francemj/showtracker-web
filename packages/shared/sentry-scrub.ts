/**
 * The one privacy filter for every Sentry SDK in the repo (server, web and
 * mobile), run as their `beforeSend`. `sendDefaultPii: false` already keeps
 * cookies, IP addresses and request bodies out by default; this is the second
 * lock, written as an allowlist so a field a future SDK starts sending is
 * dropped rather than forwarded.
 *
 * What survives: the user's id, the request method, and URLs without their
 * query string or fragment (a password-reset link carries its token there).
 */

const KEPT_HEADERS = new Set(["user-agent", "content-type"])

interface ScrubbableEvent {
  user?: { id?: string | number }
  request?: {
    url?: string
    method?: string
    headers?: Record<string, string>
  }
  breadcrumbs?: { data?: Record<string, unknown> }[]
}

function stripQuery(url: string): string {
  return url.split(/[?#]/, 1)[0]
}

function scrubBreadcrumbData(data: Record<string, unknown>) {
  const scrubbed: Record<string, unknown> = { ...data }
  for (const key of ["url", "from", "to"]) {
    const value = scrubbed[key]
    if (typeof value === "string") scrubbed[key] = stripQuery(value)
  }
  return scrubbed
}

export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  const scrubbed: ScrubbableEvent = { ...event }

  if (event.user) {
    scrubbed.user = event.user.id === undefined ? {} : { id: event.user.id }
  }

  if (event.request) {
    const { url, method, headers } = event.request
    scrubbed.request = {
      ...(url && { url: stripQuery(url) }),
      ...(method && { method }),
      ...(headers && {
        headers: Object.fromEntries(
          Object.entries(headers).filter(([name]) =>
            KEPT_HEADERS.has(name.toLowerCase())
          )
        ),
      }),
    }
  }

  if (event.breadcrumbs) {
    scrubbed.breadcrumbs = event.breadcrumbs.map((crumb) =>
      crumb.data ? { ...crumb, data: scrubBreadcrumbData(crumb.data) } : crumb
    )
  }

  return scrubbed as E
}
