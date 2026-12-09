type Probe = () => Promise<unknown>
type DependencyStatus = "ok" | "down"

export interface HealthReport {
  // "degraded" is Redis down with the database up: Redis only caches
  // provider responses and every caller falls back to a live fetch, so the
  // app still works, only slower.
  status: "ok" | "degraded" | "down"
  database: DependencyStatus
  redis: DependencyStatus
}

const HEALTH_TIMEOUTS_MS = { database: 3000, redis: 1000 }

async function probeWithin(
  name: string,
  probe: Probe,
  ms: number
): Promise<DependencyStatus> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)
  })
  try {
    await Promise.race([probe(), timeout])
    return "ok"
  } catch (error) {
    console.error(`[health] ${name} check failed`, error)
    return "down"
  } finally {
    clearTimeout(timer)
  }
}

export async function checkHealth(
  probes: { database: Probe; redis: Probe },
  timeouts = HEALTH_TIMEOUTS_MS
): Promise<HealthReport> {
  const [database, redis] = await Promise.all([
    probeWithin("database", probes.database, timeouts.database),
    probeWithin("redis", probes.redis, timeouts.redis),
  ])
  const status =
    database === "down" ? "down" : redis === "down" ? "degraded" : "ok"
  return { status, database, redis }
}
