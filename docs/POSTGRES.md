# EcoPark on Neon PostgreSQL

Use the same FastAPI server and React dashboards as the offline simulator. The server owns authentication, the camera and simulation. PostgreSQL stores accounts, hashed passwords, sessions, recovery records, settings, bookings, events and occupancy samples. Camera footage, calibration, models and raw observations remain on the laptop.

## Setup

1. Use a dedicated EcoPark database in Neon. In Connect, disable connection pooling and copy the direct PostgreSQL URL. The role needs permission to create the ecopark schema and its tables. Use one server per database. The server uses a session advisory lock and a persistent search path. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling) describes session limitations.
2. Put a single line `ECOPARK_DATABASE_URL=postgresql://...` with the complete URL in backend/.env. Keep that file private. Do not use frontend environment variables. Local PostgreSQL on localhost also works.
3. On first installation run `Start-Postgres.cmd -Build` from the project folder. On this configured laptop use `Start-Postgres.cmd`. The server initializes accounts and tables on first connection. A failed connection never redirects writes to SQLite.
4. Open [Admin](http://127.0.0.1:8078/admin), [Driver](http://127.0.0.1:8078/driver), [Staff](http://127.0.0.1:8078/staff) and [Entrance](http://127.0.0.1:8078/display). Use separate browser profiles for different roles. Sign in as admin with the initial password in data/postgres-admin.txt and change it. Remove the initial password file after changing it. Check Settings → Database for a live query and row counts.
5. Register drivers on the driver dashboard. An administrator can promote a registered account to staff. To reset a password, the administrator verifies the account holder, issues a single-use code with their own password and privately gives it to the user. Choose Forgot password and redeem within ten minutes. This signs out previous sessions. For administrator recovery stop the service and run Reset-Postgres-Admin.cmd on the host. Access to the database URL grants administrative capabilities.
6. Stop the host with Ctrl+C when finished. The running simulator polls PostgreSQL and may keep Neon compute awake. Use provider backups for hosted data. Restrict access to trusted devices. The laptop HTTP server is for demos. Use HTTPS before sharing credentials beyond localhost.

## Offline mode

Run Start-EcoPark.cmd on port 8077. It uses data/local.sqlite and data/local-admin.txt with a separate session cookie. No records are copied between modes. Stop one server before sharing physical cameras or changing calibration in another. The older Supabase application has independent accounts and migrations.

## Integration test

Set ECOPARK_TEST_PG_URL to a disposable loopback PostgreSQL server with database creation rights. Run `.venv\Scripts\python.exe -m pytest tests/test_postgres.py tests/test_local.py tests/test_settings.py`. The PostgreSQL test creates and removes a uniquely named test database. It does not use the configured Neon database.
