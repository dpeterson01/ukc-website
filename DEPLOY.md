# Deploy and the schedule bot

## Deploy

GitHub Pages serves `site/` through `.github/workflows/deploy-pages.yml`. It runs on every push to
`main` and when started by hand or by the schedule bot. After each deploy its `verify-live` job
fetches the live Home and Mass pages (English and Spanish) and checks that their generated schedule
regions match the deployed commit. It retries for about 12 minutes, because the Pages CDN caches.
A mismatch opens the issue "Live schedule blocks do not match the deploy".

Deploys and the bot share the concurrency group `pages` and never cancel each other, so they run
one at a time, in order.

## The schedule bot

`.github/workflows/schedule-pages.yml` re-renders the generated regions of the pages from
`site/bulletins/services.json` (see "Mass schedule changes and holy days" in `README.md`). Approved
by Derek on 2026-12-01 with the guardrails in `ukc-data/projects/website-dynamic-content/decisions.md`.

When it runs:

| Tier | Trigger | Pushes without a per-push yes |
|---|---|---|
| A | Daily at 08:15 UTC (00:15 PST, 01:15 PDT): rows enter and leave the 7, 14 and 30-day windows | Yes |
| B | The Saturday bulletin job pushes `site/bulletins/services.json` | Yes |
| C | Derek commits a midweek edit to `services.json` (in a session or on GitHub) | The bot renders it; the data commit is Derek's |

What it does, in order. Any failure stops it with nothing pushed.

1. Checks `services.json` against the contract (`scripts/verify-services.mjs`).
2. Runs `scripts/build-schedule.mjs`, then `scripts/build-bulletins.mjs` so the dated summary pages
   keep the archive shell's top bar.
3. Stops quietly if no page changed.
4. Checks that every changed line is inside a `<!-- generated:... -->` region of an existing page
   under `site/` (`scripts/verify-generated-diff.mjs`). Data, scripts, workflows and new files are
   refused.
5. Runs the repo checks: `build-schedule --check`, `build-bulletins --check`, `verify-i18n`,
   `verify-seo`, `verify-dates`, `verify-schemas`, `verify-announcements`, `test-build-schedule`.
6. Commits with a plain-words summary of what changed on the pages and pushes to `main`. Never
   forces. If `main` moved meanwhile, it starts again from the new `main`, up to three times.
7. Starts the Pages deploy (`gh workflow run deploy-pages.yml`), because a push made with the
   workflow's token starts no other workflow.
8. Adds the summary as a comment on the open issue "Schedule bot: change log", assigned to the
   repository owner, so it reaches GitHub email.

On failure it comments on, or opens, the issue "Schedule bot failed", assigned to the repository
owner. The live site stays as it was. The standing schedule in the static pages is correct on its
own, so a stuck bot means the site shows no exceptions, never wrong times.

Permissions: `contents: write` (push), `actions: write` (start the deploy), `issues: write` (change
log and failure reports). No other secrets.

## Kill switches

- **Stop the bot.** Repository Settings, Secrets and variables, Actions, Variables: set
  `DYNAMIC_PAGES` to `off`. The workflow then skips. Delete the variable or set any other value to
  resume.
- **Remove every schedule block.** Empty `site/bulletins/services.json` (or delete it) and push.
  The bot rebuilds and every notice, list and link disappears; the standing schedule stays. By hand:
  `node scripts/build-schedule.mjs`.

## Roll back a bot commit

1. Set `DYNAMIC_PAGES` to `off`, so the next daily run does not redo the change.
2. Revert the commit and push:

   ```sh
   git revert <bot commit>
   git push origin main
   ```

   The push starts `deploy-pages.yml` on its own.
3. Fix the cause (usually a row in `services.json`), then delete `DYNAMIC_PAGES` or set it to
   anything but `off`.

If the problem is the data itself, fixing `services.json` and pushing is enough: the bot rebuilds
from the corrected file.

## Verify a deploy by hand

`gh run list --limit 3` for status, then curl the live URL and a `.woff2` font (expect 200) plus an
old `.ttf` (expect 404) to confirm the optimized fonts shipped. For the schedule blocks:
`node scripts/verify-live-schedule.mjs https://ukccatholic.org --tries 1`.
