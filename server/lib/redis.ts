import { Redis } from "@upstash/redis"

const upstashRedisUrl = process.env.UPSTASH_REDIS_REST_URL
const upstashRedisToken = process.env.UPSTASH_REDIS_REST_TOKEN

if (!upstashRedisUrl || !upstashRedisToken) {
  throw new Error(
    "Upstash Redis is required. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN environment variables."
  )
}

// Redis only caches provider responses, and every caller falls back to a live
// fetch when it fails, so a failure should cost milliseconds. The client's
// defaults are five retries with exponential backoff, about 4.3s a command,
// and no timeout at all, so a host that hangs rather than refusing would hold
// each attempt open for the HTTP client's own limit. One quick retry covers a
// dropped connection; a signal that aborts is never retried.
export const redis = new Redis({
  url: upstashRedisUrl,
  token: upstashRedisToken,
  retry: { retries: 1, backoff: () => 50 },
  signal: () => AbortSignal.timeout(500),
})
