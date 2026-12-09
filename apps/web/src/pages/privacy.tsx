import { Link } from "wouter"
import {
  ContactEmail,
  EFFECTIVE_DATE,
  LegalLayout,
} from "@/components/legal-layout"

export default function Privacy() {
  return (
    <LegalLayout title="Privacy Policy" updated={EFFECTIVE_DATE}>
      <p>
        Showtracker is a TV show tracker, available at tracker.mfranceschini.dev
        and as a mobile app. It is run by Matt Franceschini, an individual, not
        a company. In this policy "we" and "us" mean Matt Franceschini, who is
        the person accountable for your personal information. Showtracker is run
        from Ontario, Canada, so Canada's Personal Information Protection and
        Electronic Documents Act (PIPEDA) applies. Depending on where you live,
        the GDPR (where we are the controller of your data) or US state laws
        such as the CCPA may apply too. This policy explains what we collect,
        why, who helps us run the service, and what you can do about it. If
        anything here is unclear, email <ContactEmail />.
      </p>
      <p>
        The short version: we collect what we need to run your account and your
        show library. We don't sell your data, we don't show ads, and we don't
        use third-party analytics or tracking.
      </p>

      <h2>What we collect</h2>
      <h3>Information you give us</h3>
      <ul>
        <li>
          <strong>Account details:</strong> your email address, and a display
          name. If you don't give a name, we use the part of your email before
          the "@".
        </li>
        <li>
          <strong>Your password, stored only as a hash.</strong> We never store
          the password itself. It is hashed with scrypt and a random salt per
          password, so we can check it but can't read it back.
        </li>
        <li>
          <strong>Passkeys.</strong> If you sign in with a passkey (Face ID,
          Touch ID, Windows Hello, a password manager or a security key), we
          store the passkey's public key, its ID, a signature counter, the
          transports it supports, whether it is synced or device-bound, an
          optional name, and when it was created and last used. The private key
          and any biometric data stay on your device; we never receive them.
        </li>
        <li>
          <strong>Avatar URL,</strong> if you add one. We store the address, not
          the image. Your browser or phone loads the image directly from
          whatever site hosts it.
        </li>
        <li>
          <strong>Your library:</strong> the shows you add, their status (want
          to watch, watching, caught up, completed, stopped), the episodes you
          mark as watched and when, any rating or notes, and whether you want
          reminders for each show.
        </li>
        <li>
          <strong>Searches.</strong> When you search for a show, our server
          sends the search text to TheTVDB to find matches. The search is not
          linked to your account when it is sent or cached.
        </li>
        <li>
          <strong>Imports from Trakt or TV Time.</strong> If you import your
          history, your browser reads the export file on your device; the file
          itself is never uploaded. Your browser sends our server only the shows
          in it (their names, years and any TheTVDB or IMDb ids) and the
          episodes you watched, with when you watched them. We use that to find
          the shows on TheTVDB and add them to your library, and don't keep it:
          once a batch is processed, all that remains is the library entries it
          created, the same as if you had added them yourself. Import doesn't
          use a Trakt or TV Time sign-in, so we hold no password or access token
          for either service.
        </li>
      </ul>

      <h3>Information created when you use Showtracker</h3>
      <ul>
        <li>
          <strong>Sessions.</strong> When you sign in we create a session that
          lasts 60 days and is extended while you keep using the app. We store
          only a SHA-256 hash of the session token, with its creation, expiry
          and last-used times.
        </li>
        <li>
          <strong>Password reset requests.</strong> A reset link is valid once,
          for one hour. We store a hash of its token and when it was used.
        </li>
        <li>
          <strong>Passkey challenges,</strong> which are single-use and expire
          after five minutes.
        </li>
        <li>
          <strong>Server logs.</strong> Our application logs record the method,
          path, status and duration of API requests. They don't record request
          or response bodies. Our hosting provider also keeps standard request
          logs, which include your IP address.
        </li>
        <li>
          <strong>Rate limiting.</strong> To stop abuse, we briefly count
          requests per IP address (and, for sign-in, per email address) in
          memory. These counts are not stored.
        </li>
        <li>
          <strong>Error reports.</strong> When something breaks, we send an
          error report to Sentry. It contains technical details (the error,
          where it happened, app or browser version and device type, and the
          page or API address without its query string) and your account ID. We
          configure it not to send your email address, IP address, cookies or
          the content of your requests.
        </li>
      </ul>

      <h3>What we don't collect</h3>
      <p>
        We don't use analytics, advertising IDs, tracking pixels or cross-site
        cookies. We don't collect your location, contacts or payment details.
        Episode reminders in the mobile app are scheduled on your phone, so we
        don't hold a push token for your device.
      </p>

      <h2>Why we use it, and our legal basis</h2>
      <p>
        If you are in the European Economic Area or the UK, the GDPR requires a
        legal basis for each use of your data. Ours are:
      </p>
      <ul>
        <li>
          <strong>To provide the service</strong> (contract): creating your
          account, signing you in, storing your library and progress, sending
          password reset emails, and showing you what airs next.
        </li>
        <li>
          <strong>To keep it secure and working</strong> (legitimate interests):
          hashing credentials, rate limiting, server logs and error reports, so
          we can stop abuse and fix bugs.
        </li>
        <li>
          <strong>To meet legal obligations</strong> (legal obligation), if a
          law requires us to keep or disclose something.
        </li>
      </ul>
      <p>
        Under PIPEDA, we rely on the consent you give when you create an
        account, for the purposes described in this policy. You can withdraw it
        at any time by deleting your account.
      </p>
      <p>
        Episode reminders on your phone only run if you allow notifications. You
        can turn them off per show in the app, or for the whole app in your
        phone's settings.
      </p>

      <h2>Who we share it with</h2>
      <p>
        We don't sell or rent your personal information, and we don't share it
        for advertising. We use these service providers to run Showtracker. They
        process data on our behalf and only for that purpose:
      </p>
      <ul>
        <li>
          <strong>Vercel</strong> hosts the website and API, and keeps request
          logs.
        </li>
        <li>
          <strong>DigitalOcean</strong> hosts the server running our Postgres
          database, where your account and library live. The server is in New
          Jersey, USA, and we run the database ourselves.
        </li>
        <li>
          <strong>Cloudflare</strong> stores our nightly database backups (in
          its R2 object storage). Backups are encrypted on our server before
          they are sent, and Cloudflare doesn't have the key.
        </li>
        <li>
          <strong>Upstash</strong> provides a Redis cache for show information
          and search results from TheTVDB. It doesn't hold your account data.
        </li>
        <li>
          <strong>Resend</strong> delivers password reset emails, so it receives
          your email address and the reset link.
        </li>
        <li>
          <strong>Sentry</strong> receives the error reports described above.
        </li>
        <li>
          <strong>Expo (EAS)</strong> builds the mobile app and delivers its
          updates. When the app checks for an update, Expo receives your IP
          address, the app version and basic device information.
        </li>
      </ul>
      <p>
        Some content is loaded straight from other services, which then see your
        IP address and browser or device details:
      </p>
      <ul>
        <li>
          <strong>TheTVDB</strong> supplies show information. Our server calls
          its API, including to look up the shows in an import by name, year or
          id, without anything that identifies you, and your device loads
          posters and artwork from its image servers.
        </li>
        <li>
          <strong>Google Fonts</strong> serves the website's fonts.
        </li>
        <li>
          The site hosting your <strong>avatar image</strong>, if you set one.
        </li>
      </ul>
      <p>
        We may also disclose information if the law requires it, to protect
        someone's safety, or as part of a sale or transfer of the service. If
        that happens we'll tell you before your data falls under a different
        privacy policy.
      </p>

      <h3>Where your data is stored</h3>
      <p>
        Your personal information is stored and processed outside Canada, in the
        United States: on our database server with DigitalOcean in New Jersey,
        and by Upstash, Vercel and Sentry. Our encrypted backups are stored with
        Cloudflare. While it is there, your information may be accessible to
        courts, law enforcement and national security authorities under the laws
        of those places. If you are in the EEA or UK, we rely on our providers'
        standard contractual clauses or equivalent safeguards for these
        transfers.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          Your account, library and passkeys: until you delete your account.
        </li>
        <li>
          Sessions: until you sign out or they expire. Resetting your password
          ends all of them.
        </li>
        <li>Passkey challenges: five minutes at most.</li>
        <li>Cached show information and searches: between 1 and 12 hours.</li>
        <li>
          Database backups: we take an encrypted backup every night and keep
          daily backups for 14 days, weekly backups for 8 weeks and monthly
          backups for 12 months, after which they are deleted automatically.
          This means data deleted from the live database, including a deleted
          account, can remain in encrypted backups for up to 12 months before it
          ages out. Backups are only restored to recover from a failure.
        </li>
        <li>
          Logs and error reports: for as long as Vercel and Sentry keep them
          under our plan's retention settings.
        </li>
      </ul>

      <h2>Your rights and choices</h2>
      <ul>
        <li>
          <strong>Access and correct:</strong> your profile, library and history
          are all visible in the app, and you can edit your name and avatar in
          Profile. For a copy of everything we hold about you, email us.
        </li>
        <li>
          <strong>Delete:</strong> you can delete your account any time from
          Profile on the web or in the app. This immediately deletes your
          account, password hash, passkeys, sessions, library and watch history
          from the live database. Copies in our encrypted backups age out within
          12 months (see above). You can also ask us to do it by email.
        </li>
        <li>
          <strong>Portability, objection and restriction:</strong> email us and
          we'll help.
        </li>
        <li>
          <strong>Complain:</strong> please contact us first so we can try to
          fix it. If you are in Canada, you can complain to the{" "}
          <a href="https://www.priv.gc.ca" target="_blank" rel="noreferrer">
            Office of the Privacy Commissioner of Canada
          </a>
          . If you are in the EEA or UK, you can complain to your local data
          protection authority.
        </li>
      </ul>
      <p>
        We'll answer requests within 30 days. We may need to confirm the request
        comes from the account's email address.
      </p>

      <h3>California residents</h3>
      <p>
        In the last 12 months we have collected identifiers (email address,
        account ID, IP address), account credentials (stored as hashes or public
        keys), and your activity in the app (your library and watch history),
        for the purposes described above. We don't sell or share personal
        information as the CCPA defines those terms, and we don't use sensitive
        personal information to infer anything about you. You have the right to
        know, correct and delete your information, and we won't treat you
        differently for using those rights.
      </p>

      <h2>Cookies and local storage</h2>
      <p>
        We only use storage the site needs to work, so there is no cookie
        banner.
      </p>
      <ul>
        <li>
          <code>st_session</code>: an httpOnly cookie that keeps you signed in
          on the web. It lasts as long as your session.
        </li>
        <li>
          <code>sidebar_state</code>: remembers whether the sidebar is open, for
          seven days.
        </li>
        <li>
          Session storage: records when the app last checked your shows'
          statuses, so it doesn't repeat the check on every page. It is cleared
          when you close the tab.
        </li>
      </ul>
      <p>The mobile app stores on your phone:</p>
      <ul>
        <li>
          Your session token, and whether you set up a passkey on this device,
          in the system's secure storage (Keychain on iOS, Keystore on Android).
        </li>
        <li>
          A cache of your library for up to 24 hours, so the app opens quickly
          and works offline.
        </li>
        <li>Scheduled episode reminders, which your phone delivers itself.</li>
      </ul>
      <p>Signing out removes the session token from your phone.</p>

      <h2>Children</h2>
      <p>
        Showtracker is not directed at children under 13, and we don't knowingly
        collect data from them. If you are under the age at which you can
        consent to data processing where you live, you need a parent's
        permission. If you think a child has given us personal information,
        email us and we'll delete it.
      </p>

      <h2>Security</h2>
      <p>
        Passwords are hashed with scrypt. Session and reset tokens are stored
        only as hashes, so a copy of the database can't be used to sign in.
        Traffic to Showtracker and to our database is encrypted, the database
        isn't reachable directly from the internet, and backups are encrypted.
        No service is perfectly secure, though. If we learn of a breach
        affecting your data, we'll tell you and the relevant authorities as the
        law requires.
      </p>

      <h2>Changes to this policy</h2>
      <p>
        If we change this policy, we'll update the date at the top. If a change
        materially affects how we use your data, we'll tell you in the app or by
        email before it takes effect.
      </p>

      <h2>Contact</h2>
      <p>
        Matt Franceschini is accountable for the personal information
        Showtracker holds. Questions or requests: <ContactEmail />. See also our{" "}
        <Link href="/terms">Terms of Service</Link>.
      </p>
    </LegalLayout>
  )
}
