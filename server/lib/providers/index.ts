import type { MetadataProvider } from "./types"
import { tmdbProvider } from "./tmdb"

/**
 * The active metadata provider. Swapping this is the whole point of the
 * interface — nothing above this module should name a provider.
 */
export const provider: MetadataProvider = tmdbProvider

export * from "./types"
