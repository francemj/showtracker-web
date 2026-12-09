import { Link } from "wouter"
import {
  ContactEmail,
  EFFECTIVE_DATE,
  LegalLayout,
} from "@/components/legal-layout"

export default function Terms() {
  return (
    <LegalLayout title="Terms of Service" updated={EFFECTIVE_DATE}>
      <p>
        These terms are an agreement between you and Matt Franceschini, an
        individual ("we", "us") for your use of Showtracker, on the web at
        tracker.mfranceschini.dev and in our mobile apps. By creating an account
        or using Showtracker, you agree to them. If you don't agree, please
        don't use the service.
      </p>

      <h2>The service</h2>
      <p>
        Showtracker lets you keep a library of TV shows, track the episodes you
        have watched, and see what airs next. It is free to use today. We may
        add paid features in the future; if we do, we'll explain the price and
        terms before you are charged anything, and nothing you use for free now
        will start costing money without your agreement.
      </p>
      <p>
        We may change, add or remove features. If we decide to shut Showtracker
        down, we'll give you reasonable notice first.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>
          You need to be at least 13, and old enough where you live to agree to
          these terms (or have a parent's permission).
        </li>
        <li>
          Give us a real email address you control. It is how you reset your
          password.
        </li>
        <li>
          Keep your password and devices secure. You are responsible for what
          happens under your account. Tell us at <ContactEmail /> if you think
          someone else has access to it.
        </li>
        <li>One person per account.</li>
      </ul>

      <h2>Your content</h2>
      <p>
        Your library, watch history, ratings and notes are yours. You give us
        permission to store and process them only to run Showtracker for you, as
        described in our <Link href="/privacy">Privacy Policy</Link>.
      </p>

      <h2>Acceptable use</h2>
      <p>Don't:</p>
      <ul>
        <li>break the law using Showtracker;</li>
        <li>
          try to access other people's accounts or data, or probe, scan or
          attack the service;
        </li>
        <li>
          overload the service, get around its rate limits, or scrape or bulk
          download its data, including show information;
        </li>
        <li>
          use an avatar link or other content that is unlawful, infringing or
          abusive;
        </li>
        <li>resell or redistribute the service.</li>
      </ul>

      <h2>Show information from TheTVDB</h2>
      <p>
        Metadata from TheTVDB. Show and episode information and artwork come
        from{" "}
        <a href="https://thetvdb.com" target="_blank" rel="noreferrer">
          TheTVDB
        </a>
        . That data belongs to TheTVDB and its contributors, and TheTVDB's own
        terms apply to it. We don't guarantee it is complete or accurate, and
        air dates can change. Show names, images and other trademarks belong to
        their owners. Showtracker isn't affiliated with or endorsed by TheTVDB
        or any network or studio.
      </p>

      <h2>Our software</h2>
      <p>
        We own Showtracker's software, design and name. We give you a personal,
        non-exclusive, non-transferable right to use the service and apps under
        these terms. If you download the app from the App Store or Google Play,
        that store's terms also apply, but we, not the store, are responsible
        for the app.
      </p>

      <h2>No warranty</h2>
      <p>
        Showtracker is provided "as is" and "as available". To the extent the
        law allows, we make no warranties, express or implied, including that
        the service will be uninterrupted, error-free or secure, that reminders
        will arrive, or that show information is correct. Some places don't
        allow these exclusions, so some of them may not apply to you.
      </p>

      <h2>Limitation of liability</h2>
      <p>
        To the extent the law allows, we aren't liable for any indirect,
        incidental, special, consequential or punitive damages, or for lost
        data, profits or goodwill, arising from your use of Showtracker. Our
        total liability for any claim is limited to the greater of the amount
        you paid us in the 12 months before the claim and US$50. Nothing in
        these terms limits liability that can't be limited by law, such as
        liability for fraud or for death or personal injury caused by
        negligence.
      </p>

      <h2>Ending your use</h2>
      <p>
        You can stop using Showtracker and delete your account at any time from
        Profile, on the web or in the app. We may suspend or close your account
        if you break these terms or use the service in a way that harms it or
        other people. Where reasonable, we'll warn you first. When an account is
        closed, its data is deleted as described in the Privacy Policy. The
        sections on TheTVDB's data, no warranty, limitation of liability and
        governing law survive termination.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        We may update these terms. We'll change the date at the top, and for
        material changes we'll tell you in the app or by email before they take
        effect. If you keep using Showtracker after that, you accept the new
        terms; if you don't agree, you can delete your account.
      </p>

      <h2>Governing law</h2>
      <p>
        These terms are governed by the laws of the Province of Ontario and the
        federal laws of Canada applicable there, without regard to
        conflict-of-law rules. Any dispute will be resolved in the courts of the
        Province of Ontario. This doesn't take away any mandatory consumer
        protections you have under the law where you live, including any right
        to bring a claim in your local courts. If any part of these terms can't
        be enforced, the rest still applies.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about these terms: <ContactEmail />.
      </p>
    </LegalLayout>
  )
}
