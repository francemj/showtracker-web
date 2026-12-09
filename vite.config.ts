import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { sentryVitePlugin } from "@sentry/vite-plugin"
import path from "path"

// Source maps are built and uploaded to Sentry only when its auth token is set
// (on Vercel), then deleted so they are never served. Without the token, as in
// local and CI builds, the build is exactly as before.
const uploadSourceMaps = !!process.env.SENTRY_AUTH_TOKEN

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    uploadSourceMaps &&
      sentryVitePlugin({
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        sourcemaps: { filesToDeleteAfterUpload: ["dist/public/**/*.map"] },
        telemetry: false,
      }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "apps", "web", "src"),
      "@shared": path.resolve(import.meta.dirname, "packages", "shared"),
      "@showtracker/api-client": path.resolve(
        import.meta.dirname,
        "packages",
        "api-client",
        "src",
        "index.ts"
      ),
    },
  },
  root: path.resolve(import.meta.dirname, "apps", "web"),
  envDir: import.meta.dirname,
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    sourcemap: uploadSourceMaps ? "hidden" : false,
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
})
