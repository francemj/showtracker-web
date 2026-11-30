import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { imageUrl } from "./images"

describe("imageUrl", () => {
  it("builds a TMDB URL from a stored path and a width", () => {
    assert.equal(
      imageUrl("/poster.jpg", "w500"),
      "https://image.tmdb.org/t/p/w500/poster.jpg"
    )
  })

  it("passes an absolute URL through untouched", () => {
    // TVDB stores complete artwork URLs and has no width variants, so the
    // width is ignored rather than being spliced into someone else's URL.
    const url = "https://artworks.thetvdb.com/banners/posters/1-1.jpg"
    assert.equal(imageUrl(url, "w500"), url)
  })

  it("returns null when there is no artwork", () => {
    assert.equal(imageUrl(null, "w500"), null)
    assert.equal(imageUrl(undefined, "w500"), null)
    assert.equal(imageUrl("", "w500"), null)
  })
})
