import "./lib/sentry"
import { createRoot } from "react-dom/client"
import { ErrorBoundary } from "@sentry/react"
import App from "./App"
import { CrashScreen } from "./components/crash-screen"
import "./index.css"

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary fallback={<CrashScreen />}>
    <App />
  </ErrorBoundary>
)
