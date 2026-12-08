# Prompt for Google Antigravity

Paste everything below the line into Antigravity, with this repository open as the workspace.
Run it phase by phase: approve each phase's plan artifact before the agent continues.

---

You are working on **EcoPark Vision**, an EVS engineering project (SDG 11 / SDG 13). A camera watches a car park, computer vision finds the free bays, an entry sign guides drivers, and a dashboard reports occupancy, revenue and the CO₂ avoided by cutting search-idling.

## Stack (already built; read before changing)
- `ecopark/`: the Python CV engine. Simulator, video/webcam/PKLot sources, Hough calibration, pixel threshold, HOG+SVM, CNN (ONNX via `cv2.dnn`), ensemble, debounce, occupancy forecaster, emissions model, engine thread (`engine.py`).
- `backend/`: FastAPI (`main.py`) on port 8010. It holds the REST API, `/ws/state` WebSocket (token sent as the first message), MJPEG `/api/video_feed`, public SSE `/api/sign`, `/api/register` and `/api/team`. `supa.py` is a batched PostgREST writer using the Supabase secret key; `auth.py` verifies Supabase JWTs and checks site membership.
- `frontend/`: React 19 + Vite + TypeScript. It uses supabase-js for auth and stored data, plus live state over WebSocket. The pages are Overview, Live, Analytics, Sustainability, Models, Reports, Settings (with Team), Login and Display. The charts are hand-written SVG in `components/Charts.tsx`.
- Supabase project tables: `sites`, `site_members` (owner/staff/pending), `profiles`, `camera_layouts`, `occupancy_snapshots`, `parking_events`, `parking_sessions`, `emission_savings`, `model_runs`. RLS is on everywhere: members read their own site, only owners update `sites.tariff`, and only the backend writes data.
- Training: `datasets/download.py` → `datasets/prepare.py` → `train.py`. Current held-out accuracy: CNN 93.9%, ensemble 93.9%, HOG-SVM 86.4%, threshold 84.7%. Weak spots: the UFPR05 lot (88%) and sunny scenes (90%).
- Legacy: `app.py` + `templates/` + `static/` is an older Flask console with local accounts.

Read `README.md` and `docs/IMPROVEMENT_PLAN.md` first. The plan lists 22 findings and 5 phases.

## Ground rules (must follow)
1. **Never** commit or print secrets. `backend/.env`, `frontend/.env.local`, `config/users.json`, `config/secret.key`, and every `*password*.txt` stay gitignored. Use `.env.example` files for new variables.
2. Do not rewrite git history, force-push, delete branches, or delete Supabase data or tables. Ask me first.
3. Every database change is a new SQL file in `supabase/migrations/` (timestamped). Keep RLS enabled on every table and never grant write access to `anon` or `authenticated` on data tables. Run the Supabase security and performance advisors after each migration.
4. Keep `python -m pytest -q`, `npx tsc -b`, `npx oxlint src` and `npm run build` passing after each phase. Add tests for every new endpoint and behaviour.
5. Keep the current UI style: a light theme, a navy sidebar and a concise, professional owner console, without explanatory marketing text in the UI. Charts stay dependency-free SVG with a hover tooltip, one y-axis per chart, and a legend whenever there are 2 or more series.
6. Use small, focused commits with conventional-commit messages. Show me a plan artifact per phase and wait for approval before implementing it.
7. Leave port 8000 alone; another project uses it. EcoPark's API is on 8010 and Vite is on 5173.

## Phase 0: Hygiene and security
- Add an MIT `LICENSE` and a README section crediting the datasets (PKLot CC BY 4.0, CNRPark+EXT).
- Add `.github/workflows/ci.yml` with a Python 3.13 job (`pip install -r requirements.txt -r backend/requirements.txt`, pytest) and a Node 24 job (`npm ci`, tsc, oxlint, build) in `frontend/`.
- Set up Git LFS for `*.mp4 *.onnx *.joblib` for future commits, and add `tools/fetch_assets.py` to download the sample videos from a GitHub Release. Do not migrate history.
- Rebuild the current schema as `supabase/migrations/*_core.sql` and `*_pending_members.sql`. Use the existing tables, policies, `private.is_site_member` / `private.is_site_owner` (which exclude `pending`), the `handle_new_user` trigger, the column grant on `sites.tariff` and the realtime publication on `parking_events` and `parking_sessions`.
- Replace every `body: dict` in `backend/main.py` with Pydantic models.
- Make `/api/register` race-safe: claim ownership atomically with a `security definer` RPC or a partial unique index. Stop listing all users; handle the "already registered" response from the admin create call instead. Take the client IP from `X-Forwarded-For` only when a `TRUSTED_PROXY` setting is on.
- In the WebSocket loop, re-check membership every 30 s (bypassing the cache) and close with code 4403 if it was revoked. Add `member_cache_invalidate(user_id)`, called from the team endpoints.
- Replace `?token=` on `/api/video_feed` with `POST /api/stream_ticket`, which returns a 60-second single-use ticket bound to the user.
- Give uploads unique names (`<stem>_<yyyymmddhhmmss>.<ext>`), never overwrite, and reject files OpenCV cannot decode.
- Make the branding consistent (ask me: "EcoPark Vision" or "ParkSense AI"). Apply it to the README, the login, the sidebar, the API title, the HTML titles and the Flask templates.
- Document the manual Supabase steps in the README: turn on leaked-password protection and turn off public sign-ups.

## Phase 1: Data model and architecture
- Add `is_demo boolean not null default false` to `occupancy_snapshots`, `parking_events`, `parking_sessions` and `emission_savings`. The engine sets it when the source is the simulator. Analytics, Reports and KPIs show live data by default, with a "Include demo data" toggle.
- Add a `daily_stats` table (site, day, source, avg/peak occupancy, revenue, sessions, entries, CO₂ saved, fuel saved). Fill it nightly with `pg_cron` and use it for the 14/30/90-day charts.
- Add retention: delete raw demo rows after 7 days and raw live rows after 90 days, keeping `daily_stats`.
- Add indexes on `(site_id, recorded_at)` and `(site_id, source, id)` where the queries need them; check with the performance advisor.
- Add a `cameras` table (site, name, source spec, active). The engine manager runs one engine per active camera, and the dashboard gets a camera switcher. Keep a single camera working as today.
- Make the DB the source of truth for tariff and site details; `config/lot.json` becomes seed defaults only.
- Add `Dockerfile` (backend), `frontend/Dockerfile` (nginx serving `dist`, proxying `/api` and `/ws`) and `docker-compose.yml`, with health checks.
- Move the Flask console to `legacy/` with a short README note, or delete it if I approve.

## Phase 2: ML quality
- Split by lot into train/val/test. Tune the ensemble weights and the threshold on **val only**, then report the test results.
- Add augmentation: hard cast shadows, over-exposure and glare, colour jitter, small perspective warps and rain streaks. Retrain and compare per lot and per weather.
- Try MobileNetV3-small transfer learning exported to ONNX with int8 quantization. Report accuracy and ms per bay on a desktop CPU, and an estimate for a Raspberry Pi 4. Keep the model with the best accuracy/latency trade-off.
- Replace the fixed N-frame debounce with per-bay temporal smoothing (a 2-state HMM or hysteresis on probability) and measure the flicker rate.
- Model registry: upload the ONNX and joblib files to a Supabase Storage bucket (private, owner-read), link them from `model_runs`, add an owner-only "Activate" action on the Models page, and hot-reload the engine.

## Phase 3: Product features
- Alerts for lot full, camera offline over 60 s and detection accuracy below a threshold. Store them in an `alerts` table, show them in-app, and email owners through a Supabase Edge Function. Settings get per-alert toggles.
- Analytics: an hour × weekday occupancy heatmap (sequential single-hue scale), bay utilisation ranking, and average stay per bay.
- Bay types (standard / accessible / EV / reserved) set in the bay editor and respected by guidance and the entry sign.
- A PDF report for a date range: KPIs, a revenue chart, CO₂ and fuel avoided, and an SDG 11/13 impact summary. Generate it server-side or with a print stylesheet.
- An audit log table and an owner-only Settings card showing who changed tariff, layout, source, team or model, and when.
- Make the layout responsive at 375 / 768 / 1280 px, add dark mode (its own palette, checked for contrast), focus states, ARIA labels and an axe-core check.
- Lazy-load routes so the first-load JS is under 250 kB.

## Phase 4: Edge deployment
- A `deploy/pi/` guide with systemd units for the API and Chromium kiosk at `/display`, plus `picamera2` source notes.
- Offline resilience: when Supabase is unreachable, `SupabaseStore` buffers rows in SQLite and replays them in order later. Add a test that simulates an outage.

## Phase 5: Tests and docs
- Vitest + Testing Library for `Charts`, `BayEditor` and the auth flows. Playwright end-to-end: register first owner → sign in → overview loads → edit bays → save → export CSV. Second account → pending → owner approves → staff is read-only.
- Backend tests for register/team/RLS against the Supabase local stack (`supabase start`).
- README: an architecture diagram (Mermaid), a setup section per OS, an API reference link (`/api/docs`), screenshots and a short demo GIF.

## When you finish each phase
Report what changed (files and migrations), test and build output, advisor results, and any manual steps I must take in the Supabase dashboard or on GitHub.
