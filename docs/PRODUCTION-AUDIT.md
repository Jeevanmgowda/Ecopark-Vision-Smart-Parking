# Production audit, December 2026

This covers the application Vercel runs: FastAPI in `backend/local.py`, the React dashboards, the Node simulator and Neon PostgreSQL. It was a source review with local tests. Nobody has run an independent penetration test, so this is not a statement that the application is completely secure.

## Security findings

| Severity | Finding | Status |
| --- | --- | --- |
| High | Preview deployments received the production database address and connected with it | The container now drops it at startup. Removing it from Vercel's Preview environment is still to do |
| High | The Supabase `notify-alert` function sent email for any unsigned request | Fixed in source: HMAC signature, 5-minute window, replay check. Not deployed from here |
| Medium | A stolen administrator password was enough to sign in | Fixed: optional two-step sign-in (RFC 6238). It is off until each person turns it on |
| Medium | Sign-in limits were counted per instance, so more instances allowed more guesses | Fixed: counted in PostgreSQL across instances |
| Low | Other database roles were held back by grants alone | Fixed: row security on every `ecopark` table |
| Low | An administrator could crash the simulator with a speed of `inf` or `nan` | Fixed |
| Low | No cross-origin isolation headers | Fixed: COOP and CORP |
| Low | Pillow CVE-2026-137940, in ImageMath | Open. No fixed version exists, and nothing here calls ImageMath. CI ignores this one entry |

Already in place: hashed session tokens, strict HTTP-only cookies, origin and header checks on writes, bound SQL values, a content security policy without inline scripts, exact camera addresses against SSRF, and checked uploads. `npm audit` reports no advisories.

Replay protection in `notify-alert` is remembered per function instance. A captured request could be accepted once more by another instance within five minutes.

## Performance

Measured on one 4-core machine with local PostgreSQL 16 and 200,000 occupancy samples. Old and new code ran side by side in three alternating rounds. These are local figures, not live response times.

| Request | Before | After |
| --- | --- | --- |
| Visitor state, 1 connection | 337 requests/s, p95 3.8 ms | 1,591 requests/s, p95 0.7 ms |
| Visitor state, 50 connections | 360 requests/s, p95 346 ms | 1,739 requests/s, p95 27 ms |
| Page HTML, 20 connections | 1,396 requests/s, p95 19 ms | 1,903 requests/s, p95 13 ms |

- Signed-out visitors share one response for a quarter of a second. Any change clears it at once on that instance. Another instance can lag by up to 250 ms. Signed-in users always get their own.
- Files with a content hash in their name are now cached for a year by browsers and by Vercel's CDN. Before, each visit checked all of them again, at 150 to 210 ms each on the live site.
- Emissions over 90 days still takes about 1.2 s the first time with 770,000 samples. The same report is then reused for five minutes.
- The main queries already use indexes and run in under 0.2 ms, so no index was added.
- No connection pool was added. Each instance keeps two connections and runs requests one at a time behind a lock, so a pool would sit idle. Changing that is the next step if traffic ever needs it.

## What else changed

- **Reliability:** health and readiness checks, JSON logs, an error list for administrators, a recovery screen when a page fails, one automatic reload after a release, retries for reads only, feature flags, startup checks, and a backup tool with a tested restore.
- **Interface:** warnings look different from errors. Undo works for cancelled reservations, saved settings and camera layouts. Rejected forms name the field. Themes, skeletons and empty states already existed.
- **Delivery:** CI runs on every branch and adds browser tests, an accessibility scan and a vulnerability check. A workflow checks the live site after each deployment. Dependabot proposes updates monthly.

## Test results

| Suite | Result |
| --- | --- |
| Python, on SQLite and PostgreSQL | 96 passed, 1 skipped |
| Frontend unit tests | 21 passed |
| Signed alert check | 1 passed |
| Browser, desktop and phone sizes | 22 passed |
| axe, WCAG 2.1 A and AA, light and dark | No violations on the 18 dashboard views scanned |

`test_replay_pace_and_unchanged_frames` counts frames against the clock. It failed once while three suites shared the machine and passed three times out of three alone. An automated scan finds only part of all accessibility problems. No screen reader test was done.

## Still open

1. Production database variables should be removed from Vercel's Preview environment, along with the unused `ECOPARK_BACKEND_URL`, `ECOPARK_ADMIN_DIGEST` and the used `ECOPARK_ADMIN_ROTATION`.
2. Vercel deploys `main` even when CI fails, until branch protection requires the checks.
3. Neon's backup settings could not be checked: that project is not visible to the connected account.
4. Occupancy samples and events are kept forever. Deleting old ones needs a decision on how long to keep them.
5. Nothing sends a message when the site goes down.
6. Undo can fail if someone else takes the bay first. The driver is told so.
7. A real webcam on the live site and the signed `notify-alert` function on Supabase are untested.
8. The older Supabase application is still in the repository. It was reviewed only where noted.

## Order of work

Security came first, then error tracking, performance, reliability, interface and delivery. Next: items 1 and 2 above, two-step sign-in for each administrator, an uptime monitor, then a retention period.
