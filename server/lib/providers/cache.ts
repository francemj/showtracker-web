import { redis } from "../redis"
import type { ProviderFetchOptions } from "./types"

/**
 * Read-through cache for provider responses. Redis is an optimisation, never a
 * dependency: if it is down or slow, callers still get live data.
 */
export async function cached<T>(
  cacheKey: string,
  ttlSeconds: number,
  fetcher: () => Promise<T>,
  options: ProviderFetchOptions = {}
): Promise<T> {
  if (!options.forceRefresh) {
    try {
      const hit = await redis.get<T>(cacheKey)
      if (hit) return hit
    } catch (err) {
      console.error(`Provider cache read failed for ${cacheKey}:`, err)
    }
  }

  const value = await fetcher()

  try {
    await redis.set(cacheKey, value, { ex: ttlSeconds })
  } catch (err) {
    console.error(`Provider cache write failed for ${cacheKey}:`, err)
  }

  return value
}
