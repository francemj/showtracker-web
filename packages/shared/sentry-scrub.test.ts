import { describe, it } from "node:test"
import assert from "node:assert/strict"

import type { Event } from "@sentry/node"
import { scrubEvent } from "./sentry-scrub"

// Typed as a real Sentry event, so these also check the two shapes agree.
const scrub = (event: Event) => scrubEvent(event)

describe("scrubEvent", () => {
  it("keeps only the user's id", () => {
    const event = scrub({
      user: { id: "u1", email: "a@example.invalid", ip_address: "1.2.3.4" },
    })
    assert.deepEqual(event.user, { id: "u1" })
  })

  it("drops request bodies, cookies, query strings and auth headers", () => {
    const event = scrub({
      request: {
        url: "https://example.invalid/api/auth/reset?token=secret#frag",
        method: "POST",
        data: { password: "hunter2" },
        cookies: { session: "secret" },
        query_string: "token=secret",
        env: { REMOTE_ADDR: "1.2.3.4" },
        headers: {
          Authorization: "Bearer secret",
          Cookie: "session=secret",
          "User-Agent": "test",
        },
      },
    })
    assert.deepEqual(event.request, {
      url: "https://example.invalid/api/auth/reset",
      method: "POST",
      headers: { "User-Agent": "test" },
    })
  })

  it("strips query strings from breadcrumb URLs", () => {
    const event = scrub({
      breadcrumbs: [
        {
          category: "navigation",
          data: { from: "/", to: "/reset-password?token=secret" },
        },
        {
          category: "fetch",
          data: { url: "/api/shows?q=x", status_code: 500 },
        },
        { category: "console", message: "hello" },
      ],
    })
    assert.deepEqual(event.breadcrumbs, [
      { category: "navigation", data: { from: "/", to: "/reset-password" } },
      { category: "fetch", data: { url: "/api/shows", status_code: 500 } },
      { category: "console", message: "hello" },
    ])
  })

  it("leaves the rest of the event alone", () => {
    const exception = { values: [{ type: "Error", value: "boom" }] }
    assert.deepEqual(scrub({ exception, level: "error" }), {
      exception,
      level: "error",
    })
  })
})
