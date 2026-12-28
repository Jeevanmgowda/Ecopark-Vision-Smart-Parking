# Running the desktop application on Vercel

The repository root is the Vercel project root. Its Dockerfile builds the same Vite output as Start-EcoPark.cmd and starts one Uvicorn worker for backend.local:app. The backend serves the dashboard HTML, assets and /local routes, launches the Node 24 simulator and runs OpenCV. The separate frontend/vercel.json and Node parking handler are for the earlier standalone deployment. The legacy Supabase Docker Compose service uses deploy/legacy.Dockerfile.

## Inputs and storage

* The media stage checks the publisher's PKLot archive against deploy/pklot.sha256. It uses only matching files. Git LFS inputs resolve from the repository with SHA-256 verification when the checkout contains pointers. No local account database, admin password, dotenv file or user camera uploads are needed in the build context.
* Production connects directly to Neon using ECOPARK_DATABASE_URL or Vercel's DATABASE_URL or DATABASE_URL_UNPOOLED. The container verifies TLS against the Debian trust bundle. The environment and canonical HTTPS origin are configured by backend/container.py for the existing EcoPark project.
* On first production startup the app copies accounts, settings, booking history, active passes, samples and unexpired guest sessions from eco_web into ecopark in one transaction. The original schema remains independent. Registered users sign in again. A rollback to the standalone deployment does not import subsequent changes automatically. Keep a database backup before any rollback.
* Preview deployments are the staging environment. They are off by default to save image storage; docs/OPERATIONS.md says how to turn one on. Before anything connects they drop every database credential they were given and use a disposable SQLite database, so they cannot read or change production data.
* PostgreSQL advisory locking allows one running coordinator per database. This is a single-worker demo. It does not support horizontal scaling of live state. Idle shutdown can discard simulator motion, camera selection, uploaded files and edited layouts. Durable bookings, accounts and settings remain in Neon.
* "Webcam (this device)" sends pictures from the administrator's browser and works hosted. The other camera options refer to hardware attached to the server. For a remote camera use a reachable stream explicitly listed in ECOPARK_CAMERA_URLS. For local hardware use the desktop launcher. Vercel request limits apply to browser uploads.

## Checks

Verify that /admin returns HTML with data-local="true". After signing in, /local/state should include the original video list. Connect a recording in Camera, check /local/frame and switch to PKLot photos. Use a second browser profile to check the driver and entrance views with the same lot selected. For automated tests use a disposable local PostgreSQL server with ECOPARK_TEST_PG_URL set as described in tests/test_postgres.py.

## Platform limits (Vercel Container Runtime, Beta, Hobby plan, checked 2026-12-21)

- Request and response bodies are capped at 4.5 MB, so hosted video uploads are limited to 4 MB. The bundled recordings and PKLot replays are in the image and are unaffected. Use the desktop app for longer uploads.
- 2 GB / 1 vCPU per instance and 300 s per request. Measured inference on one thread: HOG-SVM about 95 ms and CNN about 19 ms per 100 bays (`python -m tools.evaluate_camera`).
- Instances stop after 5 idle minutes (SIGTERM, 30 s grace) and the next request cold-starts in about 4 s. All shared state lives in Neon. The first request after idle advances the simulator and expires overdue passes.
- Several instances may run at once. Bookings and simulator writes serialize on a transaction-scoped advisory lock. Camera inference uses its own connection and try-lock, so only one instance computes each frame and a stale result is never published after a source or layout change.
- Rate limits per visitor and minute: 120 scans, 30 reservations, 30 uploads, 15 for sign-in, passwords and backups. Sign-in, password and backup attempts are counted in PostgreSQL across all instances. The others are counted per instance. All are keyed on `x-vercel-forwarded-for`.
- Server-attached cameras (USB, Pi camera) work only in the desktop app. Hosted, use "Webcam (this device)", which sends pictures from the browser tab, or a network camera URL that is reachable from the public internet.
- Health checks, flags, backups and rollback are in [OPERATIONS.md](OPERATIONS.md).
