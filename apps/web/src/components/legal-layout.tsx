import { ReactNode, useEffect } from "react"
import { Link } from "wouter"

export const EFFECTIVE_DATE = "December 9, 2026"

const CONTACT_EMAIL = "franceschinimatt+showtracker@gmail.com"

export function ContactEmail() {
  return (
    <a href={`mailto:${CONTACT_EMAIL}`} className="break-all">
      {CONTACT_EMAIL}
    </a>
  )
}

export function LegalLinks({ className }: { className?: string }) {
  return (
    <span className={className}>
      <Link href="/privacy" className="hover:underline">
        Privacy
      </Link>
      {" · "}
      <Link href="/terms" className="hover:underline">
        Terms
      </Link>
    </span>
  )
}

// TheTVDB's licence requires this credit wherever its metadata is shown.
export function TvdbAttribution() {
  return (
    <a
      href="https://thetvdb.com"
      target="_blank"
      rel="noreferrer"
      className="hover:underline"
    >
      Metadata from TheTVDB
    </a>
  )
}

/**
 * Shell for the privacy policy and terms. These pages are linked from the app
 * store listings, so they render for signed-out visitors and stand alone
 * rather than inside the app's sidebar.
 */
export function LegalLayout({
  title,
  updated,
  children,
}: {
  title: string
  updated: string
  children: ReactNode
}) {
  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [title])

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-4 sm:px-6">
          <Link
            href="/"
            className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-primary"
          >
            Showtracker
          </Link>
          <LegalLinks className="font-mono text-[11px] text-muted-foreground" />
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-10 sm:px-6 sm:py-14">
        <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Last updated {updated}
        </div>
        <h1 className="mt-3 font-serif text-[40px] font-normal leading-[0.95] tracking-[-0.025em] text-foreground sm:text-[52px]">
          {title}
        </h1>

        <article
          className={[
            "prose mt-8 max-w-none font-sans text-[15px] leading-relaxed",
            "[--tw-prose-body:hsl(var(--foreground))] [--tw-prose-headings:hsl(var(--foreground))]",
            "[--tw-prose-links:hsl(var(--primary))] [--tw-prose-bold:hsl(var(--foreground))]",
            "[--tw-prose-bullets:hsl(var(--muted-foreground))] [--tw-prose-th-borders:hsl(var(--border))]",
            "[--tw-prose-td-borders:hsl(var(--border))] [--tw-prose-code:hsl(var(--foreground))]",
            "prose-headings:font-serif prose-headings:font-normal prose-headings:tracking-[-0.015em]",
            "prose-h2:mt-10 prose-h2:text-[26px] prose-h3:text-[19px]",
            "prose-a:underline-offset-2 prose-table:text-[14px]",
          ].join(" ")}
        >
          {children}
        </article>

        <footer className="mt-16 border-t border-border pt-6 font-mono text-[11px] text-muted-foreground">
          <TvdbAttribution />
        </footer>
      </main>
    </div>
  )
}
