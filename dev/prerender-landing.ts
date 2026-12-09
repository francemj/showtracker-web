/**
 * Runs after `vite build` and bakes the landing page into dist/public/index.html,
 * so crawlers and link previews of `/` get real content and meta tags instead
 * of an empty <div id="root">.
 *
 * Only `/` is prerendered. Vercel serves that file for `/` before applying
 * rewrites; every other path is rewritten to app.html, the untouched shell,
 * so an app URL never shows landing markup while the bundle loads. The client
 * still mounts with createRoot rather than hydrating: a returning member is
 * shown the dashboard, not the landing page, and index.html hides the baked
 * markup from them before first paint.
 */
import fs from "fs"
import path from "path"
import react from "@vitejs/plugin-react"
import { createServer } from "vite"
import viteConfig from "../vite.config"

const outDir = path.resolve(import.meta.dirname, "..", "dist", "public")
const indexPath = path.join(outDir, "index.html")

const escape = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")

function replaceOnce(html: string, search: string, replacement: string) {
  if (html.split(search).length !== 2) {
    throw new Error(`Expected exactly one ${search} in ${indexPath}`)
  }
  return html.replace(search, () => replacement)
}

async function prerender() {
  const vite = await createServer({
    ...viteConfig,
    configFile: false,
    // Only what the module graph needs to render: Sentry's plugin uploads
    // source maps and Tailwind's emits CSS, neither of which applies here.
    plugins: [react()],
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
    // Client dependency pre-bundling is for the browser, and its scan would
    // still be running when the server closes.
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: "warn",
  })

  try {
    const { renderLanding, LANDING_META } =
      await vite.ssrLoadModule("/src/prerender.tsx")
    const shell = fs.readFileSync(indexPath, "utf-8")
    fs.writeFileSync(path.join(outDir, "app.html"), shell)

    const { title, description, url } = LANDING_META as Record<string, string>
    const head = [
      `<title>${escape(title)}</title>`,
      `<meta name="description" content="${escape(description)}" />`,
      `<link rel="canonical" href="${url}" />`,
      `<meta property="og:type" content="website" />`,
      `<meta property="og:site_name" content="Showtracker" />`,
      `<meta property="og:url" content="${url}" />`,
      `<meta property="og:title" content="${escape(title)}" />`,
      `<meta property="og:description" content="${escape(description)}" />`,
      `<meta name="twitter:card" content="summary" />`,
      `<meta name="twitter:title" content="${escape(title)}" />`,
      `<meta name="twitter:description" content="${escape(description)}" />`,
    ].join("\n    ")

    let page = shell.replace(/<meta name="description"[^>]*>\s*/, "")
    page = replaceOnce(page, "<title>Showtracker</title>", head)
    page = replaceOnce(
      page,
      '<div id="root"></div>',
      `<div id="root"><div data-prerendered>${renderLanding()}</div></div>`
    )
    fs.writeFileSync(indexPath, page)
    console.log("Prerendered the landing page into dist/public/index.html")
  } finally {
    await vite.close()
  }
}

prerender().catch((error) => {
  console.error(error)
  process.exit(1)
})
