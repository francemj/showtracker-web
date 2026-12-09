import { renderToString } from "react-dom/server"
import { Router } from "wouter"
import Landing, { LANDING_META } from "@/pages/landing"

export { LANDING_META }

/** The landing page as static markup, for dev/prerender-landing.ts. */
export function renderLanding(): string {
  return renderToString(
    <Router ssrPath="/">
      <Landing />
    </Router>
  )
}
