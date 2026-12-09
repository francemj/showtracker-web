import { describe, it } from "node:test"
import assert from "node:assert/strict"

import { checkHealth } from "./health"

/**
 * The verdict GET /api/health reports. Probes are stubbed, so this needs no
 * database or Redis.
 */

const up = async () => undefined
const down = async () => {
  throw new Error("connection refused")
}
const hangs = () => new Promise<never>(() => {})
const quick = { database: 50, redis: 50 }

describe("checkHealth", () => {
  it("is ok when both dependencies answer", async () => {
    assert.deepEqual(await checkHealth({ database: up, redis: up }, quick), {
      status: "ok",
      database: "ok",
      redis: "ok",
    })
  })

  it("is degraded, not down, when only Redis fails", async () => {
    assert.deepEqual(await checkHealth({ database: up, redis: down }, quick), {
      status: "degraded",
      database: "ok",
      redis: "down",
    })
  })

  it("is down when the database fails", async () => {
    const report = await checkHealth({ database: down, redis: up }, quick)
    assert.equal(report.status, "down")
    assert.equal(report.database, "down")
  })

  it("gives up on a probe that hangs instead of waiting for it", async () => {
    const started = Date.now()
    const report = await checkHealth({ database: hangs, redis: hangs }, quick)
    assert.equal(report.status, "down")
    assert.equal(report.redis, "down")
    assert.ok(Date.now() - started < 1000)
  })
})
