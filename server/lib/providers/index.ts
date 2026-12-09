import type { MetadataProvider } from "./types"
import { tvdbProvider } from "./tvdb"

/**
 * The active metadata provider. Swapping this is the whole point of the
 * interface — nothing above this module should name a provider.
 */
export const provider: MetadataProvider = tvdbProvider

export * from "./types"
