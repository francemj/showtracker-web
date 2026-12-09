import { ReactNode } from "react"
import { Link } from "wouter"
import { Check, KeyRound, MonitorSmartphone, Trash2 } from "lucide-react"
import {
  UpcomingEpisode,
  airingThisWeek,
  describeShowDay,
  formatAirDate,
  planReminders,
  specialPlacement,
} from "@shared/schema"
import { statusPalette } from "@/lib/status"
import { CinematicBackdrop } from "@/components/auth-layout"
import { LegalLinks, TvdbAttribution } from "@/components/legal-layout"

export const LANDING_META = {
  title: "Showtracker · Track every show, episode and what airs next",
  description:
    "Showtracker remembers where you are in every TV show, tells you what's up next and what airs this week, and reminds you on the morning a new episode lands. On the web and Android.",
  url: "https://tracker.mfranceschini.dev",
}

/*
 * The illustrations are the app's own layouts filled with made-up shows, and
 * the dated ones run through the same shared helpers as the real screens. They
 * carry no posters: artwork may only come from TheTVDB through the app's
 * provider, which needs a signed-in request. Everything here is also
 * prerendered at build time, so nothing may touch `window` while rendering.
 */

const SHOWS = {
  halcyon: { id: "halcyon", name: "Halcyon Bay", hue: 200 },
  signal: { id: "signal", name: "Northern Signal", hue: 25 },
  quiet: { id: "quiet", name: "The Quiet Hours", hue: 290 },
  glass: { id: "glass", name: "Glasswork", hue: 160 },
  paper: { id: "paper", name: "Paper Moons", hue: 60 },
}
type Show = (typeof SHOWS)[keyof typeof SHOWS]

const watching = statusPalette("watching", "dark")

function dayFromNow(offset: number) {
  const now = new Date()
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function upcoming(
  show: Show,
  offset: number,
  season: number,
  episode: number,
  name: string | null,
  reminders = true
): UpcomingEpisode {
  return {
    showId: show.id,
    showName: show.name,
    posterPath: null,
    season,
    episode,
    name,
    airDate: dayFromNow(offset),
    reminders,
  }
}

function TitleCard({ show, className }: { show: Show; className?: string }) {
  return (
    <div
      className={`relative overflow-hidden rounded-lg ${className ?? ""}`}
      style={{
        background: `linear-gradient(165deg, oklch(0.5 0.1 ${show.hue}) 0%, oklch(0.24 0.05 ${show.hue}) 70%)`,
      }}
    >
      <div className="absolute inset-0 bg-[linear-gradient(to_top,rgba(0,0,0,0.45),transparent_60%)]" />
      <span className="absolute bottom-2 left-2.5 right-2 font-serif italic text-[15px] leading-[1.05] text-white">
        {show.name}
      </span>
    </div>
  )
}

/** A dark "screen" the illustrations sit in, whatever the page's theme. */
function Screen({
  label,
  children,
  className,
}: {
  label: string
  children: ReactNode
  className?: string
}) {
  return (
    <div
      role="img"
      aria-label={label}
      className={`dark relative overflow-hidden rounded-2xl border border-white/10 bg-[hsl(228_14%_7%)] text-[hsl(60_10%_95%)] shadow-2xl ${className ?? ""}`}
    >
      {children}
    </div>
  )
}

function ContinueWatchingMock() {
  return (
    <Screen
      label="The Showtracker home screen, continuing Halcyon Bay at season 2, episode 6, with a Mark watched button"
      className="aspect-[4/3] sm:aspect-[16/10]"
    >
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(90% 80% at 80% 20%, oklch(0.5 0.1 ${SHOWS.halcyon.hue}) 0%, oklch(0.22 0.05 ${SHOWS.halcyon.hue}) 60%, hsl(228 14% 7%) 100%)`,
        }}
      />
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(0,0,0,0.2)_0%,transparent_35%,rgba(0,0,0,0.7)_100%)]" />
      <div className="absolute inset-x-5 bottom-5 sm:inset-x-7 sm:bottom-7">
        <div className="mb-2.5 flex items-center gap-2">
          <span
            className="inline-block h-[7px] w-[7px] shrink-0 rounded-full"
            style={{ background: watching.solid }}
          />
          <span className="font-sans text-[10px] font-semibold uppercase tracking-[0.18em] text-white/90 sm:text-[11px]">
            Continue watching · Halcyon Bay
          </span>
        </div>
        <p className="font-serif text-[30px] italic leading-[1.05] tracking-[-0.025em] text-white sm:text-[44px]">
          The Tide Tables
        </p>
        <p className="mt-2 font-mono text-[11px] font-medium text-white/85 sm:text-[12.5px]">
          S2 · E6 · 15/24 watched
        </p>
        <div className="mt-4 flex gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2.5 text-[12px] font-bold leading-none text-black">
            <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
            Mark watched
          </span>
          <span className="inline-flex items-center rounded-full border border-white/20 bg-white/15 px-4 py-2.5 text-[12px] font-semibold leading-none text-white">
            Open show
          </span>
        </div>
      </div>
    </Screen>
  )
}

function WatchingRowMock() {
  const rows: { show: Show; watched: number; total: number }[] = [
    { show: SHOWS.halcyon, watched: 15, total: 24 },
    { show: SHOWS.quiet, watched: 4, total: 8 },
    { show: SHOWS.signal, watched: 31, total: 40 },
  ]
  return (
    <Screen label="A Watching row with three shows and how far through each one you are">
      <div className="p-5 sm:p-7">
        <div className="flex items-baseline justify-between pb-4">
          <span className="font-serif text-[26px] leading-none tracking-[-0.02em]">
            Watching
          </span>
          <span
            className="text-[12px] font-semibold"
            style={{ color: watching.fg }}
          >
            See all →
          </span>
        </div>
        <div className="grid grid-cols-3 gap-3 sm:gap-4">
          {rows.map(({ show, watched, total }) => (
            <div key={show.id}>
              <div className="relative">
                <TitleCard show={show} className="aspect-[2/3]" />
                <div className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden rounded-b-lg bg-white/30">
                  <div
                    className="h-full"
                    style={{
                      width: `${(watched / total) * 100}%`,
                      background: watching.solid,
                    }}
                  />
                </div>
              </div>
              <p className="mt-2 truncate font-sans text-[12.5px] font-semibold">
                {show.name}
              </p>
              <p className="mt-0.5 font-mono text-[10.5px] text-white/60">
                {watched}/{total} eps
              </p>
            </div>
          ))}
        </div>
      </div>
    </Screen>
  )
}

function ThisWeekMock() {
  const days = airingThisWeek(
    [
      upcoming(SHOWS.halcyon, 0, 2, 7, "Slack Water"),
      upcoming(SHOWS.glass, 1, 1, 3, "Annealing"),
      upcoming(SHOWS.quiet, 3, 1, 5, null),
      upcoming(SHOWS.quiet, 3, 1, 6, null),
      upcoming(SHOWS.paper, 5, 3, 1, "New Moon"),
    ],
    new Date()
  )
  return (
    <Screen label="This week: what airs today, tomorrow and later in the week from the shows you follow">
      <div className="p-5 sm:p-7">
        <span className="font-serif text-[26px] leading-none tracking-[-0.02em]">
          This week
        </span>
        <div className="mt-5 grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {days.map((day) => (
            <div key={day.airDate}>
              <p className="mb-2.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-white/60">
                {day.relativeLabel ??
                  formatAirDate(day.airDate, {
                    weekday: "long",
                    month: "short",
                    day: "numeric",
                  })}
              </p>
              {day.shows.map((showDay) => {
                const show = Object.values(SHOWS).find(
                  (s) => s.id === showDay.showId
                )!
                return (
                  <div key={showDay.showId} className="flex items-center gap-3">
                    <TitleCard
                      show={show}
                      className="h-[54px] w-9 shrink-0 [&>span]:hidden"
                    />
                    <div className="min-w-0">
                      <p className="truncate font-sans text-[13.5px] font-semibold leading-snug">
                        {showDay.showName}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-white/60">
                        {describeShowDay(showDay)}
                      </p>
                    </div>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </Screen>
  )
}

function EpisodesMock() {
  const specials = [
    {
      n: 1,
      name: "Behind the Lighthouse",
      placement: { airs_before_season: 2 },
      watched: true,
    },
    {
      n: 2,
      name: "Winter Crossing",
      placement: { airs_before_season: 2, airs_before_episode: 5 },
      watched: false,
    },
  ]
  return (
    <Screen label="A show's episode list with season tabs and a separate Specials tab, whose episodes don't count toward progress">
      <div className="p-5 sm:p-7">
        <div className="flex flex-wrap gap-1.5">
          {["Season 1", "Season 2"].map((season) => (
            <span
              key={season}
              className="rounded-full border border-white/20 px-3 py-1 text-[11.5px] font-semibold text-white/60"
            >
              {season}
            </span>
          ))}
          <span className="rounded-full border border-dashed border-white/25 bg-white/10 px-3 py-1 text-[11.5px] font-semibold text-white">
            Specials
          </span>
        </div>
        <p className="mt-4 font-mono text-[11px] text-white/60">
          1/2 watched · not counted toward progress
        </p>
        <div className="mt-2">
          {specials.map((ep) => (
            <div
              key={ep.n}
              className="flex items-center gap-3 border-b border-white/10 py-3"
            >
              <span
                className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-full"
                style={
                  ep.watched
                    ? { background: watching.solid }
                    : { border: "1.5px solid rgba(255,255,255,0.18)" }
                }
              >
                {ep.watched ? (
                  <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />
                ) : (
                  <span className="font-mono text-[11px] font-semibold text-white/60">
                    {ep.n}
                  </span>
                )}
              </span>
              <div className="min-w-0">
                <p
                  className={`truncate text-[14px] font-medium leading-snug ${ep.watched ? "text-white/60" : ""}`}
                >
                  {ep.name}
                </p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-white/60">
                  Special {ep.n} · {specialPlacement(ep.placement)}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </Screen>
  )
}

function ReminderMock() {
  const [reminder] = planReminders(
    [upcoming(SHOWS.glass, 1, 1, 4, "Cullet")],
    new Date()
  )
  return (
    <Screen label="An Android notification at 9am announcing a new episode of Glasswork, and the switch that mutes reminders for one show">
      <div className="space-y-4 p-5 sm:p-7">
        <div className="rounded-2xl bg-white/[0.08] p-4">
          <div className="flex items-center gap-2 font-sans text-[11px] text-white/60">
            <span
              className="inline-block h-4 w-4 rounded-full"
              style={{ background: watching.solid }}
            />
            Showtracker · 9:00 AM
          </div>
          <p className="mt-2 font-sans text-[14px] font-semibold">
            {reminder?.title}
          </p>
          <p className="mt-0.5 font-sans text-[13px] text-white/75">
            {reminder?.body}
          </p>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-white/10 p-4">
          <div className="flex min-w-0 items-center gap-3">
            <TitleCard
              show={SHOWS.signal}
              className="h-[48px] w-8 shrink-0 [&>span]:hidden"
            />
            <div className="min-w-0">
              <p className="truncate text-[13.5px] font-semibold">
                Northern Signal
              </p>
              <p className="font-mono text-[11px] text-white/60">
                Episode reminders
              </p>
            </div>
          </div>
          <span className="relative inline-flex h-6 w-11 shrink-0 rounded-full bg-white/20">
            <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white" />
          </span>
        </div>
      </div>
    </Screen>
  )
}

function Feature({
  eyebrow,
  title,
  children,
  mock,
  flip,
}: {
  eyebrow: string
  title: string
  children: ReactNode
  mock: ReactNode
  flip?: boolean
}) {
  return (
    <section className="grid items-center gap-8 py-14 sm:py-20 lg:grid-cols-2 lg:gap-16">
      <div className={flip ? "lg:order-2" : undefined}>
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">
          {eyebrow}
        </p>
        <h2 className="mt-3 font-serif text-[36px] font-normal leading-[1] tracking-[-0.025em] sm:text-[48px]">
          {title}
        </h2>
        <div className="mt-5 max-w-md space-y-3 font-sans text-[15.5px] leading-relaxed text-muted-foreground">
          {children}
        </div>
      </div>
      <div className={flip ? "lg:order-1" : undefined}>{mock}</div>
    </section>
  )
}

function SmallFeature({
  icon,
  title,
  children,
}: {
  icon: ReactNode
  title: string
  children: ReactNode
}) {
  return (
    <div className="border-t border-border pt-6">
      <div className="text-primary">{icon}</div>
      <h3 className="mt-4 font-serif text-[26px] font-normal leading-none tracking-[-0.02em]">
        {title}
      </h3>
      <p className="mt-3 font-sans text-[15px] leading-relaxed text-muted-foreground">
        {children}
      </p>
    </div>
  )
}

function SignUpButton({ className }: { className?: string }) {
  return (
    <Link
      href="/signup"
      className={`inline-flex items-center rounded-full bg-white px-5 py-3 text-[14px] font-bold leading-none text-black hover:bg-white/90 ${className ?? ""}`}
    >
      Create an account
    </Link>
  )
}

export default function Landing() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="relative overflow-hidden bg-[hsl(228_14%_7%)] text-[hsl(60_10%_95%)]">
        <CinematicBackdrop />
        <header className="relative mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
          <Link
            href="/"
            className="font-mono text-[12px] font-semibold uppercase tracking-[0.14em] text-[hsl(158_35%_66%)]"
          >
            Showtracker
          </Link>
          <nav className="flex items-center gap-1 sm:gap-2">
            <Link
              href="/login"
              className="rounded-full px-3 py-2 text-[13.5px] font-semibold text-white/85 hover:text-white"
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              className="rounded-full border border-white/25 bg-white/10 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-white/20"
            >
              Sign up
            </Link>
          </nav>
        </header>

        <section className="relative mx-auto grid max-w-6xl items-center gap-12 px-5 pb-16 pt-8 sm:px-8 sm:pb-24 sm:pt-12 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
          <div>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[hsl(60_10%_95%_/_0.62)]">
              A TV show tracker for the web and Android
            </p>
            <h1 className="mt-4 font-serif text-[52px] font-normal italic leading-[0.92] tracking-[-0.03em] sm:text-[76px] lg:text-[88px]">
              Every episode, accounted for.
            </h1>
            <p className="mt-6 max-w-md font-sans text-[16px] leading-relaxed text-[hsl(60_10%_95%_/_0.72)] sm:text-[17px]">
              Showtracker remembers where you are in every show, puts the next
              episode front and centre, and tells you what airs this week.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <SignUpButton />
              <Link
                href="/login"
                className="inline-flex items-center rounded-full border border-white/25 px-5 py-3 text-[14px] font-semibold leading-none text-white hover:bg-white/10"
              >
                Sign in
              </Link>
            </div>
          </div>
          <ContinueWatchingMock />
        </section>
      </div>

      <main className="mx-auto max-w-6xl px-5 sm:px-8">
        <Feature
          eyebrow="Up next"
          title="Pick up exactly where you left off."
          mock={<WatchingRowMock />}
        >
          <p>
            Mark an episode watched and Showtracker moves you on to the next
            one. Home opens on the show you were last watching, with its next
            episode one tap away.
          </p>
          <p>
            Your library is sorted for you: watching, want to watch, caught up,
            completed and stopped, with your progress through each.
          </p>
        </Feature>

        <Feature
          eyebrow="This week"
          title="Know what airs before it does."
          mock={<ThisWeekMock />}
          flip
        >
          <p>
            New episodes from the shows you follow, day by day for the week
            ahead. A season dropped all at once shows up as one entry, not ten.
          </p>
        </Feature>

        <Feature
          eyebrow="Every season"
          title="Specials included, never in the way."
          mock={<EpisodesMock />}
        >
          <p>
            Tick off episodes one at a time or a season at once. Specials get
            their own tab, with where they fall in the story, and you can track
            them without them counting against your progress.
          </p>
        </Feature>

        <Feature
          eyebrow="On Android"
          title="A nudge on the morning it airs."
          mock={<ReminderMock />}
          flip
        >
          <p>
            The Android app reminds you at 9am on the day a new episode comes
            out. Not every show deserves a ping: mute reminders for any show and
            it stays in your week, quietly.
          </p>
        </Feature>

        <section aria-labelledby="more-heading" className="pb-20 pt-6 sm:pb-28">
          <h2 id="more-heading" className="sr-only">
            Also in Showtracker
          </h2>
          <div className="grid gap-10 sm:grid-cols-3 sm:gap-8">
            <SmallFeature
              icon={<MonitorSmartphone className="h-6 w-6" aria-hidden />}
              title="Web and Android"
            >
              One account on both. Mark an episode on your phone and it&apos;s
              marked on the web.
            </SmallFeature>
            <SmallFeature
              icon={<KeyRound className="h-6 w-6" aria-hidden />}
              title="Passkey sign-in"
            >
              Sign in with your fingerprint, face or device PIN instead of a
              password.
            </SmallFeature>
            <SmallFeature
              icon={<Trash2 className="h-6 w-6" aria-hidden />}
              title="Leave any time"
            >
              Delete your account from your profile and your data goes with it.
              No emails to send, no one to ask.
            </SmallFeature>
          </div>
        </section>
      </main>

      <section className="relative overflow-hidden bg-[hsl(228_14%_7%)] text-[hsl(60_10%_95%)]">
        <CinematicBackdrop />
        <div className="relative mx-auto max-w-6xl px-5 py-20 sm:px-8 sm:py-28">
          <h2 className="max-w-2xl font-serif text-[44px] font-normal italic leading-[0.95] tracking-[-0.03em] sm:text-[64px]">
            Never lose your place again.
          </h2>
          <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
            <SignUpButton />
            <span className="font-sans text-[14px] text-[hsl(60_10%_95%_/_0.72)]">
              Already tracking?{" "}
              <Link
                href="/login"
                className="font-semibold text-white underline-offset-2 hover:underline"
              >
                Sign in
              </Link>
            </span>
          </div>
        </div>
      </section>

      <footer className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-8 font-mono text-[11.5px] text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <span className="font-semibold uppercase tracking-[0.14em] text-foreground">
          Showtracker
        </span>
        <span>
          <TvdbAttribution />
          {" · "}
          <LegalLinks />
        </span>
      </footer>
    </div>
  )
}
