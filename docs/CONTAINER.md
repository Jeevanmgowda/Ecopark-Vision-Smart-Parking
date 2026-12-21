# Running the desktop application on Vercel

The repository root is the Vercel project root. Its Dockerfile builds the same Vite output as Start-EcoPark.cmd and starts one Uvicorn worker for backend.local:app. The backend serves the dashboard HTML, assets and /local routes, launches the Node 24 simulator and runs OpenCV. The separate frontend/vercel.json and Node parking handler are for the earlier standalone deployment. The legacy Supabase Docker Compose service uses deploy/legacy.Dockerfile.

## Inputs and storage

* The media stage checks the publisher's PKLot archive against deploy/pklot.sha256. It uses only matching files. Git LFS inputs resolve from the repository with SHA-256 verification when the checkout contains pointers. No local account database, admin password, dotenv file or user camera uploads are needed in the build context.
* Production connects directly to Neon using ECOPARK_DATABASE_URL or Vercel's DATABASE_URL or DATABASE_URL_UNPOOLED. The container verifies TLS against the Debian trust bundle. The environment and canonical HTTPS origin are configured by backend/container.py for the existing EcoPark project.
* On first production startup the app copies accounts, settings, booking history, active passes, samples and unexpired guest sessions from eco_web into ecopark in one transaction. The original schema remains independent. Registered users sign in again. A rollback to the standalone deployment does not import subsequent changes automatically. Keep a database backup before any rollback.
* Preview deployments check PostgreSQL connectivity with SELECT 1 and use disposable SQLite for local tests. Their administrator password stays in the preview container. They never need production credentials for dashboard testing.
* PostgreSQL advisory locking allows one running coordinator per database. This is a single-worker demo. It does not support horizontal scaling of live state. Idle shutdown can discard simulator motion, camera selection, uploaded files and edited layouts. Durable bookings, accounts and settings remain in Neon.
* Webcam and Pi camera options refer to hardware attached to the server. For a remote camera use a reachable stream explicitly listed in ECOPARK_CAMERA_URLS. For local hardware use the desktop launcher. Vercel request limits apply to browser uploads.

## Checks

Verify that /admin returns HTML with data-local="true". After signing in, /local/state should include the original video list. Connect a recording in Camera, check /local/frame and switch to PKLot photos. Use a second browser profile to check the driver and entrance views with the same lot selected. For automated tests use a disposable local PostgreSQL server with ECOPARK_TEST_PG_URL set as described in tests/test_postgres.py.
