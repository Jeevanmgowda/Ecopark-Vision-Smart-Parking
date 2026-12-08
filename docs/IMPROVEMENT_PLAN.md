# EcoPark Vision: Improvement Plan

Snapshot reviewed on 2026-12-08: local `main` = `origin/main` @ `5d516b3` (11 commits), public repo
`Jeevanmgowda/Ecopark-Vision-Smart-Parking`.

## Current state (what is solid)

| Area | Status |
|---|---|
| CV pipeline | Threshold, HOG+SVM, CNN (ONNX) and an ensemble, with debounce, Hough calibration and a bay editor |
| Models (held-out lots) | CNN 93.9%, ensemble 93.9%, HOG-SVM 86.4%, threshold 84.7%. Weakest: UFPR05 at 88%, sunny at 90% |
| Backend | FastAPI, Supabase writer, WebSocket state, MJPEG, register/team endpoints, token log redaction, upload size limit |
| Database | Supabase with RLS on every table. Owner / staff / pending roles. Performance advisor is clean |
| Frontend | React 19 + Vite + TS, 9 pages, typecheck clean, 3 lint warnings |
| Tests | 12 pytest tests pass. No frontend tests |

## Findings

**Repository hygiene**
1. About 136 MB of MP4s in `uploads/` and model binaries are committed straight to git. Clones are slow, and GitHub warns above 50 MB per file.
2. There is no LICENSE, no repo description and no topics. Dataset attribution (PKLot CC BY 4.0, CNRPark+EXT) is missing.
3. There is no CI: tests, typecheck and build never run on push.
4. The branding is mixed. The UI shell says "ParkSense AI", while the README, login, Flask templates and API title say "EcoPark Vision".
5. The UI is duplicated: the legacy Flask console (`app.py`, `templates/`, `static/`, `ecopark/auth.py`) sits beside the React app.
6. The database schema exists only in the remote Supabase project. There is no `supabase/migrations/` folder, so the DB cannot be rebuilt from the repo.

**Security**
7. Supabase Auth leaked-password protection is OFF (advisor WARN). Public sign-ups in Supabase Auth should be disabled, because the app registers users through the backend.
8. The WebSocket checks the token once, then streams forever. A removed member keeps live access until they disconnect. Member lookups are also cached for 60 s.
9. The MJPEG stream still takes `?token=` in the URL. Replace it with a short-lived, single-purpose stream ticket.
10. `/api/register` has a race: two first sign-ups can both become owner. It calls `admin_find_user`, which lists up to 1000 users on every sign-up. Its rate limit is keyed on `request.client.host`, which breaks behind a proxy.
11. Most endpoints take `body: dict`. Pydantic request and response models would add validation and better OpenAPI docs.
12. Uploads overwrite an existing file with the same name, and only the extension is checked.

**Data**
13. Demo-simulation data and real-camera data go into the same tables, so revenue and CO₂ totals mix them. Today: 47k events, 24k savings and 23k sessions after about one day, mostly simulation.
14. There is no retention or rollup policy, so the tables grow without limit. There are no daily aggregate tables for long-range analytics.
15. Tariff and site config are split between `config/lot.json` and `sites.tariff`.

**ML**
16. The ensemble weights were tuned on the test set, and after the retrain the ensemble adds nothing over the CNN. Re-tune on a separate validation split.
17. Sunny conditions and the UFPR05 lot are weak. They need stronger augmentation (hard shadows, over-exposure) or a small pretrained backbone (MobileNetV3-small, int8 ONNX for the Pi).
18. There is no model registry: models are files in git, and `model_runs` stores only metrics.

**Product / UX**
19. There are no alerts outside the dashboard (lot full, camera offline, accuracy drop).
20. There is no mobile layout check, dark mode or accessibility pass. The JS bundle is 533 kB because nothing is code-split.
21. There is one camera per site and one site per deployment (`SITE_CODE`).
22. There is no exportable PDF report for the SDG / emissions impact, which the EVS project report needs.

## Plan (phased, highest value first)

## Worktree progress update (2026-12-08)

The current worktree now includes the phase 0/1 migrations and security changes, phase 2 training/smoothing work, and phase 3 app features for alerts/audit, camera selection, bay types, analytics heatmaps, PDF printing, responsive styling, dark mode, and route splitting. Phase 4 now has an ordered SQLite write outbox and a Pi/systemd guide. The Flask console has been moved under `legacy/`.

Still requires external or dataset-backed work: apply the migrations to Supabase and run its advisors; set the GitHub repository metadata; configure/deploy the alert email function and Resend secrets; run the visual/accessibility checks on real 375/768/1280 px browsers; train and report the ML trade-off on the real held-out dataset and Raspberry Pi; and add the remaining frontend Vitest/Playwright and Supabase-local integration suites. The automated checks must be rerun after remaining code changes.

### Phase 0: Hygiene and security (½ day)
- Add LICENSE (MIT), repo description and topics, and a dataset attribution section in the README.
- Add GitHub Actions to run pytest, `tsc -b`, oxlint and `vite build` on push and on PRs.
- Track `*.mp4`, `*.onnx` and `*.joblib` with Git LFS from now on. Ship the sample videos as a GitHub Release asset and add `tools/fetch_assets.py`. Do not rewrite history unless the owner explicitly agrees.
- Export the current Supabase schema to `supabase/migrations/0001_core.sql` and `0002_pending_members.sql`.
- Enable leaked-password protection and disable public sign-ups. This is a manual dashboard step, so document it.
- Add Pydantic models for every request body.
- Fix the register race with a partial unique index (one owner per site at claim time) or a `security definer` RPC. Look users up by email instead of listing them.
- Re-check WebSocket membership every 30 s and close with code 4403 when revoked. Add a short-lived stream ticket for MJPEG.
- Give uploads unique names and validate them with OpenCV (the file must open and decode at least one frame).
- Pick one brand and apply it everywhere.

### Phase 1: Data model and architecture (1 to 2 days)
- Add an `is_demo boolean` column to the data tables, or a separate demo site. Hide or filter demo rows in Analytics and Reports.
- Add `daily_stats` rollups (occupancy avg/peak, revenue, sessions, CO₂) filled by `pg_cron`, plus a retention job that deletes raw demo rows after 7 days and raw live rows after 90 days.
- Support multiple cameras per site (`cameras` table: one engine source per camera). The dashboard gets a camera switcher.
- Move all tariff and site config to the DB; `lot.json` becomes seed defaults only.
- Add `docker-compose.yml` (api + web with nginx), a production `Dockerfile`, and a health check.
- Make the Flask console an optional offline kiosk sharing the engine, or remove it. Mark it clearly as legacy.

### Phase 2: ML quality (1 to 2 days)
- Use train/val/test splits by lot, and tune the ensemble weights and the threshold on val only.
- Add augmentation: hard shadows, over-exposure, colour jitter, perspective, rain streaks.
- Try MobileNetV3-small transfer learning, export to ONNX with int8 quantization, and report latency on CPU and on a Raspberry Pi.
- Add temporal smoothing: an HMM or exponential smoothing per bay, in place of the fixed N-frame debounce.
- Model registry: upload the ONNX to Supabase Storage, link it to `model_runs`, add an "Activate" button, and hot-reload in the engine.

### Phase 3: Product features (2 to 3 days)
- Alerts for lot full, camera offline over 60 s and accuracy drops, sent by email through a Supabase Edge Function or by browser push (PWA).
- An analytics heatmap (hour × weekday occupancy), bay utilisation ranking and average stay per bay.
- Bay types: accessible, EV charging, reserved. The guidance respects them.
- A one-click PDF report per date range: KPIs, CO₂ avoided, SDG 11/13 summary and charts.
- An audit log of owner actions (tariff, layout, source, team changes).
- A responsive layout check at 375 px and 768 px, dark mode, keyboard and focus states, and an axe accessibility pass.
- Code-split routes to bring the bundle under 250 kB on first load.

### Phase 4: Edge deployment (1 day)
- A Raspberry Pi guide with systemd units, plus an offline queue: buffer Supabase writes in SQLite and sync when back online.
- MAX7219 / HDMI sign kiosk mode that auto-starts in Chromium kiosk.

### Phase 5: Tests and docs (ongoing)
- Vitest for the components and Playwright for login → overview → bay editor → reports export. Also add pytest tests for register, team and RLS (using the Supabase local stack).
- An architecture diagram, an API reference (from OpenAPI) and report-ready screenshots in the README.
