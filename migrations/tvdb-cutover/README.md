# Cutover from TMDB to TVDB

Moves every show to TVDB ids and data, renumbering watch progress where the
two catalogues number episodes differently. Matching rules are in
`server/lib/episode-match.ts`, shared with history import; the runner is
`remap.ts`.

## Before

- `TVDB_API_KEY` set in Vercel (production and preview) and in the shell.
- A direct database connection over the SSH tunnel (PgBouncer's transaction
  pooling and a long transaction don't mix), and a fresh `pg_dump`.

## Steps

1. **Plan.** Read-only. Writes `plan.json` and `report.md`:

   ```
   DATABASE_URL=<direct> TVDB_API_KEY=... UPSTASH_REDIS_REST_URL=http://127.0.0.1:1 \
     UPSTASH_REDIS_REST_TOKEN=x npx tsx migrations/tvdb-cutover/remap.ts plan <dir>
   ```

   The dead Redis URL keeps the plan off the production cache; it costs a
   refused connection per lookup.

2. **Review `report.md`.** Shows TVDB couldn't find go in an overrides file,
   `{ "<our show id>": <tvdb series id> }`, and the plan is run again with it as
   a second argument. Look over renumbered and unplaced progress, and shows
   whose "completed" state would change.

3. **Deploy without the domain.** `vercel build --prod`, then
   `vercel deploy --prebuilt --prod --skip-domain`. The new code refuses rows
   still on TMDB, and the old code refuses rows on TVDB, so the gap between the
   next two steps should be seconds.

4. **Apply**, then **promote** the deployment:

   ```
   DATABASE_URL=<direct> ... npx tsx migrations/tvdb-cutover/remap.ts apply <dir>/plan.json
   vercel promote <deployment url>
   ```

   Apply is one transaction and makes no TVDB calls. It aborts, changing
   nothing, if any tracked show would be left on TMDB.

5. Remove `TMDB_API_KEY` from Vercel.

## Rollback

Restore the `pg_dump` taken before step 1 and promote the previous deployment.
There is no reverse remap: TVDB-only episodes have no TMDB numbers to go back
to.
