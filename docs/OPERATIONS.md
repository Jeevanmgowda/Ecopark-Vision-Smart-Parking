# Running EcoPark in production

## Environments

| | Where | Database |
| --- | --- | --- |
| Development | `Start-EcoPark.cmd`, port 8077 | SQLite in the local application folder |
| Staging | Vercel preview, when turned on (see below) | Disposable SQLite. Production credentials are dropped at startup |
| Production | Vercel deployment of `main` | Neon PostgreSQL, schema `ecopark` |

Only `main` deploys. Each deployment stores a container image of its own, and branch previews filled the plan's image storage. For a preview of one branch, add `"branch-name": true` to `git.deploymentEnabled` in `vercel.json` on that branch, and take it out before merging.

A preview starts empty and forgets everything when it stops. It has a random administrator password that nobody can read, unless `ECOPARK_ADMIN_ROTATION` is set for the Preview environment. Use a value made for staging only, never the production one.

## Environment variables

The service checks these at startup and refuses to start on a bad value. The message names the variable and never prints the value.

| Variable | Needed | Meaning |
| --- | --- | --- |
| `ECOPARK_DATABASE_URL` | Production | `postgresql://` address. `DATABASE_URL` or `DATABASE_URL_UNPOOLED` also work. Secret |
| `ECOPARK_ADMIN_ROTATION` | Once | `salt.digest` that replaces the administrator password one time. Remove it after use. Secret |
| `ECOPARK_CAMERA_URLS` | No | Allowed network cameras, one exact address a line |
| `ECOPARK_FLAGS` | No | Feature switches, see below |
| `ECOPARK_CA_BUNDLE` | No | Certificate file for the database, if not the system one |
| `ECOPARK_STORAGE`, `ECOPARK_PUBLIC_URL`, `ECOPARK_BACKEND_URL`, `ECOPARK_CONTAINER` | Set by the container | Only set them yourself when hosting without the container |
| `ECOPARK_RUNTIME_DIR` | No | Folder for local databases and uploads |
| `ALERT_WEBHOOK_SECRET` | Only for the Supabase `notify-alert` function | Signs alert requests. Without it every request is refused |
| `ECOPARK_TEST_PG_URL` | Tests only | A disposable PostgreSQL server. Never production |

### Feature flags

`ECOPARK_FLAGS=webcam=off,registration=off`. Everything is on by default, and an unknown name stops the start.

| Flag | Off means |
| --- | --- |
| `webcam` | Nobody can stream a browser webcam |
| `registration` | No new driver accounts. Existing ones still sign in |
| `two_factor` | No new enrolments. Accounts that already use it still need their code |
| `error_reports` | Browsers cannot send errors |

## Release checklist

1. CI is green on the branch: Python, frontend, browser and vulnerability jobs.
2. Run the branch locally (or turn on its preview, see above). Check `/local/ready` and click through driver, admin, staff and entrance pages.
3. Take a backup (below).
4. Merge to `main`. Vercel builds and deploys it.
5. The "Check the live site" workflow starts with every push to `main`, waits up to 20 minutes for that commit to go live, then checks the site. It must be green.
6. Sign in as administrator and open Settings, System health. No new errors should appear.
7. After the first release with two-step sign-in: generate a recovery key and keep it somewhere private, then turn on two-step sign-in for each administrator.

Vercel deploys `main` even when CI fails. To block that, require the CI checks in a GitHub branch protection rule for `main`.

## Monitoring

- `GET /local/health`: the process answers. It does not touch the database.
- `GET /local/ready`: database, simulator and models. Returns 503 when one of them is down.
- Settings, System health: server, camera and browser errors grouped by cause for 30 days.
- Vercel runtime logs: one JSON line per event. Search for `"level": "error"`, `sign_in_refused`, `two_factor_off` or `password_changed`. Logs hold no names, emails, codes or passwords.

Nothing sends a notification yet. A free uptime monitor pointed at `/local/ready` would do it.

## Backup and recovery

Needs `pg_dump` and `pg_restore` of the same major version as the server or newer.

```
python -m tools.backup_postgres backups/
```

This reads `ECOPARK_DATABASE_URL`. The file contains accounts and password hashes, so keep it private and out of Git. Sessions, one-time codes and camera pictures are left out. Authenticator keys are included, so two-step sign-in keeps working after a restore.

To restore, create an empty database, point `ECOPARK_DATABASE_URL` at it and run:

```
python -m tools.backup_postgres --restore backups/ecopark-20261225-120000.dump
```

The tool refuses a database that already holds EcoPark data. Check the restored copy, then change the address in Vercel and redeploy. Everyone signs in again. A test does this round trip on every CI run.

Neon also keeps its own restore history. How far back it goes depends on the plan, so check it in the Neon console.

## Rollback

In Vercel, open Deployments, choose the last good production deployment and select Instant Rollback. Then run the "Check the live site" workflow by hand from GitHub Actions. It fails on releases from before `/local/ready` existed, so check those pages yourself.

The database needs no change. This release only adds tables (`second_factor`, `throttle`, `errors`) and switches on row security, which does not affect the owner role the service uses. **An older release does not know about two-step sign-in and will accept a password alone.**

## Lost access

- Lost phone, still have the recovery key: Forgot password on the sign-in page. It sets a new password and turns two-step sign-in off.
- Another administrator can issue a one-time code under Settings, Security. That does the same.
- Neither: run `Reset-Postgres-Admin.cmd` on a computer with the database address.
