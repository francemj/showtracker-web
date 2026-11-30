const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p"

export type ImageWidth =
  "w185" | "w200" | "w300" | "w342" | "w500" | "w780" | "w1280"

/**
 * Build a displayable URL for a poster or backdrop.
 *
 * TMDB stores a path ("/abc.jpg") that needs a CDN base and a width; TVDB
 * returns a complete URL and has no width variants. Passing an absolute value
 * straight through means every call site works under either provider, and the
 * width becomes a hint rather than a requirement.
 */
export function imageUrl(
  path: string | null | undefined,
  width: ImageWidth
): string | null {
  if (!path) return null
  if (path.startsWith("http")) return path
  return `${TMDB_IMAGE_BASE}/${width}${path}`
}
