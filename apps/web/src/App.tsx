import { Switch, Route, Redirect, useLocation } from "wouter"
import { useEffect, useRef } from "react"
import { queryClient } from "./lib/queryClient"
import { QueryClientProvider } from "@tanstack/react-query"
import { Toaster } from "@/components/ui/toaster"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SidebarProvider } from "@/components/ui/sidebar"
import { ThemeProvider } from "@/components/theme-provider"
import { AuthProvider, hadSession, useAuth } from "@/lib/auth"
import { AppSidebar } from "@/components/app-sidebar"
import { MobileTabBar } from "@/components/mobile-tab-bar"
import { StatusValidationTrigger } from "@/components/status-validation-trigger"
import AuthPage from "@/pages/auth"
import Landing, { LANDING_META } from "@/pages/landing"
import ResetPassword from "@/pages/reset-password"
import Privacy from "@/pages/privacy"
import Terms from "@/pages/terms"
import Dashboard from "@/pages/dashboard"
import Search from "@/pages/search"
import WantToWatch from "@/pages/want-to-watch"
import Watching from "@/pages/watching"
import CaughtUp from "@/pages/caught-up"
import Completed from "@/pages/completed"
import Stopped from "@/pages/stopped"
import ShowDetail from "@/pages/show-detail"
import Profile from "@/pages/profile"
import Import from "@/pages/import"
import NotFound from "@/pages/not-found"

function Router() {
  return (
    <Switch>
      <Route path="/" component={Dashboard} />
      <Route path="/search" component={Search} />
      <Route path="/want-to-watch" component={WantToWatch} />
      <Route path="/watching" component={Watching} />
      <Route path="/caught-up" component={CaughtUp} />
      <Route path="/completed" component={Completed} />
      <Route path="/stopped" component={Stopped} />
      <Route path="/show/:id" component={ShowDetail} />
      <Route path="/profile" component={Profile} />
      <Route path="/import" component={Import} />
      <Route component={NotFound} />
    </Switch>
  )
}

const PAGE_TITLES: Record<string, string> = {
  "/": "Home",
  "/search": "Search",
  "/want-to-watch": "Want to Watch",
  "/watching": "Watching",
  "/caught-up": "Caught Up",
  "/completed": "Completed",
  "/stopped": "Stopped",
  "/profile": "Profile",
  "/import": "Import",
  "/privacy": "Privacy Policy",
  "/terms": "Terms of Service",
  "/login": "Sign in",
  "/signup": "Create an account",
}

function AuthenticatedApp() {
  const { isAuthenticated, isLoading } = useAuth()
  const [location] = useLocation()
  const mainRef = useRef<HTMLElement>(null)

  // Scrolling is owned by <main>, not the window, so nothing resets it on a
  // route change and a new page would open wherever the last one was scrolled.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [location])

  // One static title meant every page shared a tab name and history entry.
  // Show detail sets its own from the show name once loaded.
  useEffect(() => {
    const title = PAGE_TITLES[location]
    if (location === "/" && !isAuthenticated)
      document.title = LANDING_META.title
    else if (title) document.title = `${title} · Showtracker`
    else if (!location.startsWith("/show/")) document.title = "Showtracker"
  }, [location, isAuthenticated])

  // The app stores link here, so these render for anyone, signed in or not,
  // without waiting on the session check.
  if (location === "/privacy") return <Privacy />
  if (location === "/terms") return <Terms />

  if (isLoading) {
    // Visitors get the landing page straight away (it is also what the
    // prerendered HTML shows); only someone who was signed in last time waits
    // on the check, so they don't see the landing page flash first.
    if (location === "/" && !hadSession()) return <Landing />
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    )
  }

  // Reset arrives by email, so it has to render for a signed-out visitor —
  // otherwise the link just shows the sign-in form it is meant to bypass.
  if (location === "/reset-password") {
    return <ResetPassword />
  }

  if (!isAuthenticated) {
    if (location === "/") return <Landing />
    // Any other app URL keeps the sign-in form in place, so a deep link still
    // lands where it pointed once you sign in. The key resets the form when
    // switching between /login and /signup.
    return <AuthPage key={location} signUp={location === "/signup"} />
  }

  if (location === "/login" || location === "/signup") {
    return <Redirect to="/" replace />
  }

  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  }

  return (
    <SidebarProvider style={style as React.CSSProperties}>
      <StatusValidationTrigger />
      <div className="flex h-screen w-full">
        <AppSidebar />
        <main
          ref={mainRef}
          className="flex-1 overflow-y-auto p-8 pb-24 md:pb-8"
        >
          <Router />
        </main>
      </div>
      <MobileTabBar />
    </SidebarProvider>
  )
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <AuthProvider>
            <AuthenticatedApp />
          </AuthProvider>
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

export default App
